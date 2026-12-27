/**
 * dsh-true-delete —— 宿主端（Node 半边）
 *
 * 职责：
 *  1. 只读地列出一次永久删除会波及的会话（主会话、子代理、侧边对话）及其本地文件；
 *  2. 用户确认后，调用 DSH 0.4.0 公开的 `workspaceRegistry.deleteSession(sessionId)`，
 *     由宿主负责停止工作、释放活动会话、获取写锁、删除日志、清理注册表；
 *  3. 删除成功后补清投影缓存记录与残留在磁盘上的缓存文件；
 *  4. 通过 webServer 暴露三个本机路由给页面半边用。
 *
 * 本机文件布局（0.4.0-rc.1 实测）：
 *   <DSH_HOME>/sessions/<编码后的 cwd>/<sessionId>/session[.vN].jsonl.zstd   —— 会话日志（如 session.v4）
 *   <DSH_HOME>/storages/session_projcache/sessions/<sessionId>.json[.bak.*]  —— 投影缓存（记录 version 7）
 *   <DSH_HOME>/storages/workspace.json                                        —— 归档集合与工作区归属（由宿主改，不手改）
 *   <DSH_HOME>/attachments/**                                                 —— 内容寻址的共享资源，默认不动
 *
 * 设计取舍：
 *  - 删除本身只走 0.4.0 的公开 API。`Workspace.path` 已移除，`sessions.liveEntryFor` 与
 *    `sessions.detachEntered` 是私有成员；插件不再自己删除日志、释放活会话或改注册表，
 *    避免绕过宿主的停止流程和删除预留。
 *  - 投影缓存服务仍没有公开的逐条删除接口。插件先尝试运行时的 `table.delete`（特性探测），
 *    再清掉磁盘上属于这些会话的缓存文件，二者缺一都不影响已经完成的会话删除。
 *  - 删除集合与宿主 `collectDeletionSet` 保持同一规则：只沿 `parentSession` 进入
 *    `origin` 为 `subagent` 或 `side` 的子会话，不包含普通分叉。
 *  - 所有本地路径都先经过 underHome() 校验，sessionId 走白名单正则。
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const PLUGIN = 'dsh-true-delete'
/** 本文件的能力版本；改动宿主半边时同步 +1，便于确认运行中的进程是哪一份代码。 */
const VERSION = '0.4.0'
const ROUTE_VERSION = '/dsh-true-delete/version'
const ROUTE_STATUS = '/dsh-true-delete/status'
const ROUTE_DELETE = '/dsh-true-delete/delete'

/** DSH 主目录：与宿主其它组件保持同一个口径。 */
const DSH_HOME = path.resolve(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'))

/** 会话 id 白名单：形如 `session-<uuid>`（主会话）或裸 `<uuid>`（子代理会话）。 */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/

/** 请求体上限，避免异常请求把内存吃满。 */
const MAX_BODY_BYTES = 64 * 1024

//#region 小工具

const statOrUndefined = async (target) => {
  try {
    return await fsp.stat(target)
  } catch {
    return undefined
  }
}

const listDir = async (target) => {
  try {
    return await fsp.readdir(target, { withFileTypes: true })
  } catch {
    return []
  }
}

/** 目标必须落在 DSH_HOME 之内（含自身）。 */
function underHome(target) {
  const resolved = path.resolve(target)
  return resolved === DSH_HOME || resolved.startsWith(DSH_HOME + path.sep)
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

const ok = (res, value) => sendJson(res, 200, { ok: true, value })
const fail = (res, status, code, message) => sendJson(res, status, { ok: false, error: { code, message } })

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

//#endregion

//#region 定位「一个会话在本机的文件」

/**
 * 会话日志目录：`<DSH_HOME>/sessions/<编码后的 cwd>/<sessionId>/`。
 * bucket 名按 cwd 编码，所以这里扫一层 bucket 再按 id 精确匹配，
 * 不做模糊匹配 —— 宁可不删，也不删错。
 */
async function sessionLogDirs(sessionId) {
  const root = path.join(DSH_HOME, 'sessions')
  const found = []
  for (const bucket of await listDir(root)) {
    if (!bucket.isDirectory()) continue
    const candidate = path.join(root, bucket.name, sessionId)
    if (!underHome(candidate)) continue
    const stat = await statOrUndefined(candidate)
    if (stat?.isDirectory()) found.push(candidate)
  }
  return found
}

/** 投影缓存：`.../session_projcache/sessions/<id>.json` 以及坏记录留下的 `.bak.*`。 */
async function projectionCacheFiles(sessionId) {
  const dir = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions')
  const prefix = `${sessionId}.json`
  const found = []
  for (const entry of await listDir(dir)) {
    if (!entry.isFile()) continue
    if (entry.name !== prefix && !entry.name.startsWith(`${prefix}.bak.`)) continue
    const candidate = path.join(dir, entry.name)
    if (underHome(candidate)) found.push(candidate)
  }
  return found
}

/** 展开一个待删目标，给出对话框要展示的清单与体积。 */
async function inventory(target) {
  const stat = await statOrUndefined(target)
  if (stat === undefined) return undefined
  if (stat.isFile()) {
    return { path: target, kind: 'file', bytes: stat.size, files: [{ path: target, bytes: stat.size }] }
  }
  const files = []
  const walk = async (dir) => {
    for (const entry of await listDir(dir)) {
      const child = path.join(dir, entry.name)
      if (!underHome(child)) continue
      if (entry.isDirectory()) await walk(child)
      else {
        const childStat = await statOrUndefined(child)
        if (childStat?.isFile()) files.push({ path: child, bytes: childStat.size })
      }
    }
  }
  await walk(target)
  return {
    path: target,
    kind: 'dir',
    bytes: files.reduce((total, file) => total + file.bytes, 0),
    files,
  }
}

/**
 * 与宿主 dsh-workspace 的 collectDeletionSet 保持同一规则：
 * 从 root 出发，只沿 parentSession 进入 origin 为 subagent 或 side 的子会话。
 * 普通分叉（即使历史记录里还留着 parentSession）与 rewind 子会话都不属于删除集合。
 * 宿主在真正删除时会重新计算一次，这里的结果只用于确认对话框与状态路由。
 */
function collectDeletionSet(rootId, headers) {
  const children = new Map()
  for (const header of headers) {
    if (typeof header?.id !== 'string' || !SESSION_ID.test(header.id)) continue
    if (typeof header.parentSession !== 'string') continue
    if (header.origin !== 'subagent' && header.origin !== 'side') continue
    const siblings = children.get(header.parentSession)
    if (siblings === undefined) children.set(header.parentSession, [header.id])
    else if (!siblings.includes(header.id)) siblings.push(header.id)
  }
  const collected = [rootId]
  const seen = new Set(collected)
  for (let index = 0; index < collected.length; index += 1) {
    for (const child of children.get(collected[index]) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      collected.push(child)
    }
  }
  return collected
}

/** 宿主删除时使用的两份 header 来源：活会话 store 与持久化存储。 */
async function knownHeaders(ctx) {
  const headers = []
  const sessions = ctx.get('sessions')
  if (typeof sessions?.list === 'function') {
    for (const session of sessions.list()) {
      if (session?.header !== undefined) headers.push(session.header)
    }
  }
  const persistence = ctx.get('sessionPersistence')
  if (typeof persistence?.list !== 'function') {
    throw new Error('sessionPersistence.list 不可用，无法计算完整的删除范围')
  }
  for (const snapshot of await persistence.list()) {
    if (snapshot?.header !== undefined) headers.push(snapshot.header)
  }
  return headers
}

/** 主会话 + 它名下所有子代理/侧边对话的 id（去重、广度优先）。 */
async function collectSessionIds(ctx, sessionId) {
  return collectDeletionSet(sessionId, await knownHeaders(ctx))
}

/** 一组会话 id 在本机的全部待删条目（含清单与体积）。 */
async function itemsForIds(ids) {
  const items = []
  const labeled = async (target, meta) => {
    const item = await inventory(target)
    if (item !== undefined) items.push({ ...item, ...meta })
  }
  for (const [index, id] of ids.entries()) {
    const role = index === 0 ? 'session' : 'child'
    for (const dir of await sessionLogDirs(id)) await labeled(dir, { role, sessionId: id })
    for (const file of await projectionCacheFiles(id)) await labeled(file, { role: 'cache', sessionId: id })
  }
  return items
}

/**
 * 一个会话（含子会话）的全部本地文件。
 * @returns `{ ids, items, children }`；每项带 `role`（session / child / cache）与 `sessionId`，供对话框如实展示。
 */
async function planFor(ctx, sessionId) {
  const ids = await collectSessionIds(ctx, sessionId)
  return { ids, children: ids.slice(1), items: await itemsForIds(ids) }
}

//#endregion

//#region 宿主状态查询与可选收尾

/** 该会话是否已归档（读 workspace 注册表的归档集合）。 */
function isArchived(ctx, sessionId) {
  try {
    const registry = ctx.get('workspaceRegistry')
    const ids = registry?.archivedSessionIds
    return Array.isArray(ids) ? ids.includes(sessionId) : undefined
  } catch {
    return undefined
  }
}

/** 该会话是否还有内存里的活对象（只作提示）。 */
function isLive(ctx, sessionId) {
  try {
    return ctx.get('sessions')?.get(sessionId) !== undefined
  } catch {
    return false
  }
}

/** 运行时实际可用的能力；修改会话的路径必须经过特性探测。 */
function runtimeCapabilities(ctx) {
  const capabilities = ['status', 'delete', 'projection-cache-cleanup']
  try {
    if (typeof ctx.get('workspaceRegistry')?.deleteSession === 'function') {
      capabilities.push('workspace-delete')
    }
  } catch {
    /* 服务不可用就不声明这项能力 */
  }
  try {
    if (typeof ctx.get('sessionProjectionCache')?.table?.delete === 'function') {
      capabilities.push('cache-drop')
    }
  } catch {
    /* 同上 */
  }
  return capabilities
}

/**
 * 该会话是否还有正在跑的工作。仅用于状态展示；删除交给宿主后，
 * 宿主会先派发 workspace/session-stop 停止这些工作，再执行删除。
 */
async function sessionActivity(ctx, sessionId) {
  if (typeof ctx.waterfall !== 'function') return []
  try {
    const entries = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
    return Array.isArray(entries) ? entries : []
  } catch {
    return []
  }
}

/**
 * 投影缓存服务里各会话那条记录。0.4.0-rc.1 仍没有公开的逐条删除方法，
 * 这里探测并复用服务运行时的 table；宿主删除已经释放了这些会话，因此此刻删除
 * 不会与它们自己的写链打架。缺 API 或单条失败都不抛出。
 */
async function dropProjectionCacheRecords(ctx, sessionIds) {
  const table = ctx.get('sessionProjectionCache')?.table
  if (table === undefined || typeof table.delete !== 'function') {
    return { attempted: false, complete: false }
  }
  let complete = true
  for (const sessionId of sessionIds) {
    try {
      await table.delete(sessionId)
    } catch {
      complete = false
    }
  }
  return { attempted: true, complete }
}

/** 清掉落在磁盘上的投影缓存与坏记录备份（含已不在注册表里的孤立文件）。 */
async function removeProjectionCacheFiles(sessionIds) {
  const removed = []
  const failed = []
  for (const sessionId of sessionIds) {
    for (const file of await projectionCacheFiles(sessionId)) {
      try {
        await fsp.rm(file, { force: true })
        removed.push(file)
      } catch (error) {
        failed.push({ path: file, message: String(error?.message ?? error) })
      }
    }
  }
  return { removed, failed }
}

/** 宿主 deleteSession 抛出的已知冲突用 4xx 报告，其余按服务器错误处理。 */
function deletionFailureStatus(error) {
  const name = String(error?.name ?? '')
  if (name === 'WorkspaceUnknownSessionError') return 404
  if (name === 'WorkspaceSessionDeleteUnsupportedError') return 501
  if (
    name === 'WorkspaceSessionDeleteOriginError' ||
    name === 'WorkspaceSessionReleaseTimeoutError' ||
    name === 'WorkspaceSessionDeleteFailedError' ||
    name === 'SessionAlreadyOwnedError'
  ) {
    return 409
  }
  return 500
}

//#endregion

//#region 信任栅栏

/**
 * 0.3.0 起 WebServer 自己负责凭据准入（三个路由显式声明 auth: 'required'），
 * 并对匿名路由也做来源检查。这里再兜一层：
 * 缺 Host / 畸形 → 拒；`Sec-Fetch-Site: cross-site` → 拒；Origin 与 Host 不同源 → 拒；
 * 非 GET 的写操作必须是回环来源。任何异常都按拒绝处理（fail-closed）。
 */
function makeFence() {
  const loopback = (hostname) => {
    const host = String(hostname ?? '').toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true
    const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
    return parts !== null && Number(parts[1]) === 127 && [parts[2], parts[3], parts[4]].every((x) => Number(x) <= 255)
  }
  return (req) => {
    try {
      const headers = req.headers ?? {}
      let hostUrl
      try {
        hostUrl = new URL('http://' + String(headers.host ?? ''))
      } catch {
        return 403
      }
      if (String(headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return 403
      const origin = headers.origin
      if (typeof origin === 'string' && origin !== '' && origin !== 'null') {
        let originUrl
        try {
          originUrl = new URL(origin)
        } catch {
          return 403
        }
        if (originUrl.host.toLowerCase() !== hostUrl.host.toLowerCase()) return 403
      }
      if (String(req.method ?? 'GET').toUpperCase() !== 'GET' && !loopback(hostUrl.hostname)) return 403
      return null
    } catch {
      return 403
    }
  }
}

//#endregion

/** 宿主端插件入口：不依赖任何服务就能先挂上路由。 */
export default {
  name: PLUGIN,
  apply(root) {
    root.inject(['webServer'], (ctx) => {
      const fence = makeFence()

      const guard = (handler) => async (req, res) => {
        const rejection = fence(req)
        if (rejection !== null) {
          sendJson(res, rejection, { ok: false, error: { code: 'forbidden', message: '请求被信任栅栏拒绝' } })
          return
        }
        try {
          await handler(req, res)
        } catch (error) {
          fail(res, 500, 'internal', String(error?.message ?? error))
        }
      }

      // GET /dsh-true-delete/version
      // 只读自检：用来确认「运行中的宿主进程」到底加载了哪一份代码
      // （凭据由 WebServer 在进入 handler 前检查，路由不存在则是 404 —— 靠这个判断有没有热重载）。
      ctx.effect(
        () =>
          ctx.webServer.register({
            kind: 'exact',
            path: ROUTE_VERSION,
            auth: 'required',
            handler: guard(async (req, res) => {
              ok(res, {
                plugin: PLUGIN,
                version: VERSION,
                home: DSH_HOME,
                capabilities: runtimeCapabilities(ctx),
              })
            }),
          }),
        'dsh-true-delete: version route',
      )

      // GET /dsh-true-delete/status?sessionId=...
      // 只查不改：把「这次会删除哪些会话与文件」原样交给对话框。
      ctx.effect(
        () =>
          ctx.webServer.register({
            kind: 'exact',
            path: ROUTE_STATUS,
            auth: 'required',
            handler: guard(async (req, res) => {
              const url = new URL(req.url ?? '/', 'http://localhost')
              const sessionId = url.searchParams.get('sessionId') ?? ''
              if (!SESSION_ID.test(sessionId)) {
                fail(res, 400, 'bad-session-id', '非法的会话 id')
                return
              }
              const plan = await planFor(ctx, sessionId)
              ok(res, {
                sessionId,
                archived: isArchived(ctx, sessionId),
                live: isLive(ctx, sessionId),
                activity: (await sessionActivity(ctx, sessionId)).map((entry) => String(entry?.kind ?? entry?.type ?? 'unknown')),
                items: plan.items,
                children: plan.children,
                totalBytes: plan.items.reduce((total, item) => total + item.bytes, 0),
                home: DSH_HOME,
              })
            }),
          }),
        'dsh-true-delete: status route',
      )

      // POST /dsh-true-delete/delete  { sessionId }
      ctx.effect(
        () =>
          ctx.webServer.register({
            kind: 'exact',
            path: ROUTE_DELETE,
            auth: 'required',
            handler: guard(async (req, res) => {
              if (String(req.method ?? '').toUpperCase() !== 'POST') {
                fail(res, 405, 'method-not-allowed', '请用 POST')
                return
              }
              let payload
              try {
                payload = JSON.parse((await readBody(req)) || '{}')
              } catch {
                fail(res, 400, 'bad-json', '请求体不是合法 JSON')
                return
              }
              const sessionId = String(payload?.sessionId ?? '')
              if (!SESSION_ID.test(sessionId)) {
                fail(res, 400, 'bad-session-id', '非法的会话 id')
                return
              }
              // 这个按钮本来就是给已归档内容用的：未归档、或已经不在归档集合里的会话一律拒绝。
              const archived = isArchived(ctx, sessionId)
              if (archived !== true) {
                if (archived === undefined) {
                  fail(res, 503, 'workspace-registry-unavailable', 'workspaceRegistry 服务不可用，无法确认归档状态')
                } else {
                  fail(res, 409, 'not-archived', '该会话未归档，已拒绝删除')
                }
                return
              }
              const registry = ctx.get('workspaceRegistry')
              if (typeof registry?.deleteSession !== 'function') {
                fail(res, 503, 'workspace-delete-unavailable', '当前 DSH 运行时没有公开的会话删除接口')
                return
              }

              // 先做只读清单，让删除后的提示能报告本次涉及的范围与体积。
              const plan = await planFor(ctx, sessionId)
              let deletedSessionIds
              try {
                // 宿主负责停止工作、释放活动会话、获取删除预留、删除日志并清理注册表。
                // 它还会按当前 header 重新计算一次删除集合，包含子代理与侧边对话。
                deletedSessionIds = await registry.deleteSession(sessionId)
              } catch (error) {
                fail(
                  res,
                  deletionFailureStatus(error),
                  'delete-failed',
                  String(error?.message ?? error),
                )
                return
              }

              const reportedIds = Array.isArray(deletedSessionIds)
                ? deletedSessionIds.filter((id) => typeof id === 'string' && SESSION_ID.test(id))
                : []
              const ids = reportedIds.includes(sessionId) ? reportedIds : plan.ids
              // 投影缓存没有公开的逐条删除接口；在宿主删除成功后再清，避免写链把记录写回来。
              const cacheRecords = await dropProjectionCacheRecords(ctx, ids)
              const cacheFiles = await removeProjectionCacheFiles(ids)

              ok(res, {
                sessionId,
                deletedSessionIds: ids,
                children: ids.filter((id) => id !== sessionId),
                removedCacheFiles: cacheFiles.removed,
                failedRemovals: cacheFiles.failed,
                cacheDropped: cacheRecords.attempted && cacheRecords.complete,
                bytes: plan.items.reduce((total, item) => total + item.bytes, 0),
              })
            }),
          }),
        'dsh-true-delete: delete route',
      )
    })
  },
}
