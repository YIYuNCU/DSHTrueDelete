/**
 * 宿主半边验收：把 lib/index.js 塞进假的 cordis ctx + 假的 DSH_HOME 里跑一遍，
 * 确认「只读清单 → 调用宿主 deleteSession → 清投影缓存 → 返回结果」这条链子是对的。
 *
 * 0.4.0-rc.1 起，永久删除由公开的 workspaceRegistry.deleteSession 完成：
 * 宿主自己派发 workspace/session-stop、释放活会话、取得删除预留、删除日志并更新
 * workspace 注册表。这里的假宿主按同一份契约实现该方法，同时把旧私有入口设成
 * 「一旦调用就失败」的陷阱，防止插件退回 0.3.0 的收尾方式。
 *
 * 全程只碰临时目录，不动真实的 ~/.dsh。
 *   node test/host.test.mjs        （KEEP=1 时保留临时目录便于排查）
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const ROOT = path.join(os.tmpdir(), 'dsh-true-delete-host-test')
const HOME = path.join(ROOT, 'fake-home')
const ROOT_ID = 'session-test-0001-0002-0003-000000000001'
const CHILD_ID = 'aaaaaaaa-1111-2222-3333-444444444444'
const CHILD2_ID = 'bbbbbbbb-1111-2222-3333-444444444444'
const SIDE_ID = 'cccccccc-1111-2222-3333-444444444444'
const FORK_ID = 'dddddddd-1111-2222-3333-444444444444'
const OTHER_ID = 'session-other-9999-0000-0000-000000000000'
const ROUTE = '/dsh-true-delete'

/** 宿主 deleteSession(root) 应删除的集合：子代理与侧边对话，不含普通分叉。 */
const DELETION_IDS = [ROOT_ID, CHILD_ID, SIDE_ID, CHILD2_ID]
const DELETION_CHILDREN = [CHILD_ID, SIDE_ID, CHILD2_ID]

const json = (value) => JSON.stringify(value)
const cachePath = (id, suffix = '.json') =>
  path.join(HOME, 'storages', 'session_projcache', 'sessions', `${id}${suffix}`)

/** 造一棵假的家目录：主会话 + 子代理两层 + 侧边对话 + 普通分叉 + 别人的会话 + 共享附件。 */
async function seed() {
  await fsp.rm(ROOT, { recursive: true, force: true })
  let expectedBytes = 0
  const bucket = path.join(HOME, 'sessions', '--G-Code-Fake--')
  const write = async (file, body, counted = true) => {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, body)
    if (counted) expectedBytes += Buffer.byteLength(body)
  }

  // 删除集合内的会话日志：各代日志、崩溃残留都计入体积。
  await write(path.join(bucket, ROOT_ID, 'session.v4.jsonl.zstd'), Buffer.alloc(4096, 1))
  await write(path.join(bucket, ROOT_ID, 'session.v3.jsonl.zstd'), Buffer.alloc(1024, 2))
  await write(path.join(bucket, ROOT_ID, 'session.v4.jsonl.zstd.deadbeef1234.tmp'), Buffer.alloc(10, 3))
  await write(path.join(bucket, CHILD_ID, 'session.v4.jsonl.zstd'), Buffer.alloc(2048, 4))
  await write(path.join(bucket, CHILD2_ID, 'session.v4.jsonl.zstd'), Buffer.alloc(512, 5))
  await write(path.join(bucket, SIDE_ID, 'session.v4.jsonl.zstd'), Buffer.alloc(300, 8))

  // 普通分叉不在宿主删除集合里；它的日志、缓存与体积都不应出现在清单里。
  await write(path.join(bucket, FORK_ID, 'session.v4.jsonl.zstd'), Buffer.alloc(999, 9), false)
  // 别人的会话与共享资源必须原样保留。
  await write(path.join(bucket, OTHER_ID, 'session.v4.jsonl.zstd'), Buffer.alloc(777, 6), false)
  await write(path.join(HOME, 'attachments', 'v1', 'objects', 'aa', 'deadbeef'), Buffer.alloc(99, 7), false)

  // 投影缓存：主会话、子会话、孙会话、侧边对话都要清；普通分叉与别人的不动。
  await write(cachePath(ROOT_ID), json({ version: 7, pad: 'root-cache' }))
  await write(cachePath(CHILD_ID), json({ version: 7, pad: 'child-cache' }))
  await write(cachePath(CHILD2_ID), json({ version: 7, pad: 'grandchild-cache' }))
  await write(cachePath(SIDE_ID, '.json.bak.20260101'), '{}')
  await write(cachePath(FORK_ID), json({ version: 7, pad: 'fork-cache' }), false)
  await write(cachePath(OTHER_ID), json({ version: 7, pad: 'other-cache' }), false)

  // 共享的存储元数据与旧布局文件也不能被碰。
  await write(path.join(HOME, 'storages', 'session_projcache.json'), json({ unit: { name: 'session_projcache', version: 3 } }), false)
  await write(
    path.join(HOME, 'storages', 'workspace.json'),
    json({
      unit: { name: 'workspace', version: 3 },
      global: { archivedSessionIds: [ROOT_ID], pinnedSessionIds: [ROOT_ID] },
      tables: { workspaces: { w1: { title: 'Fake', sessionIds: [ROOT_ID, FORK_ID, OTHER_ID] } } },
    }),
    false,
  )
  return { bucket, expectedBytes }
}

const makeHeader = (id, extra = {}) => ({ id, createdAt: 1, isSeeded: false, ...extra })

/** 假的 cordis ctx：实现 0.4.0 的公开删除契约，并把旧私有成员设成陷阱。 */
function makeCtx({ degradeCache = false, missingDelete = false, failDelete = false } = {}) {
  const routes = new Map()
  const calls = {
    hostDelete: [],
    cacheDelete: [],
    order: [],
    legacy: [],
    connectionProbes: 0,
    waterfallCalls: 0,
  }

  // 与宿主一致的两份 header 来源：活会话 store + 持久化存储。
  const storedHeaders = [
    makeHeader(ROOT_ID, { cwd: 'G:\\Code\\Fake' }),
    makeHeader(CHILD_ID, { parentSession: ROOT_ID, origin: 'subagent' }),
    makeHeader(CHILD2_ID, { parentSession: CHILD_ID, origin: 'subagent' }),
    makeHeader(SIDE_ID, { parentSession: ROOT_ID, origin: 'side' }),
    makeHeader(FORK_ID, { parentSession: ROOT_ID }),
    makeHeader(OTHER_ID),
  ]
  const liveIds = new Set([ROOT_ID])
  const headerOf = (id) => storedHeaders.find((header) => header.id === id)

  const registry = {
    archivedSessionIds: [ROOT_ID],
    pinnedSessionIds: [ROOT_ID],
    // 0.3.0 的插件曾经走这些成员；0.4.0 不应再碰。
    list: () => {
      calls.legacy.push('workspaceRegistry.list')
      return []
    },
    unarchiveSession: async () => {
      calls.legacy.push('workspaceRegistry.unarchiveSession')
      throw new Error('legacy unarchiveSession must not be called')
    },
    unpinSession: async () => {
      calls.legacy.push('workspaceRegistry.unpinSession')
      throw new Error('legacy unpinSession must not be called')
    },
  }

  if (!missingDelete) {
    registry.deleteSession = async (id) => {
      calls.hostDelete.push(id)
      if (id === ROOT_ID) {
        calls.logsPresentAtDelete = await exists(path.join(seedBucket, id))
        calls.cachePresentAtDelete = await exists(cachePath(id))
      }
      if (failDelete) {
        const error = new Error('等待会话释放超时')
        error.name = 'WorkspaceSessionReleaseTimeoutError'
        throw error
      }
      calls.order.push('host-delete')
      // 宿主契约：返回 root 在前的删除集合，并在此过程中删除日志、清理注册表。
      for (const deleted of DELETION_IDS) {
        await fsp.rm(path.join(seedBucket, deleted), { recursive: true, force: true })
        liveIds.delete(deleted)
        const index = storedHeaders.findIndex((header) => header.id === deleted)
        if (index !== -1) storedHeaders.splice(index, 1)
      }
      registry.archivedSessionIds = registry.archivedSessionIds.filter((candidate) => !DELETION_IDS.includes(candidate))
      registry.pinnedSessionIds = registry.pinnedSessionIds.filter((candidate) => !DELETION_IDS.includes(candidate))
      calls.hostDeleted = [...DELETION_IDS]
      return [...DELETION_IDS]
    }
  }

  const sessions = {
    get: (id) => (liveIds.has(id) ? { header: headerOf(id) } : undefined),
    list: () => [...liveIds].map((id) => ({ header: headerOf(id) })).filter((session) => session.header !== undefined),
    // 0.3.0 的私有释放入口：一旦插件还调用，它们会留下记录或抛错。
    liveEntryFor: () => {
      calls.legacy.push('sessions.liveEntryFor')
      throw new Error('legacy liveEntryFor must not be called')
    },
    detachEntered: () => {
      calls.legacy.push('sessions.detachEntered')
      throw new Error('legacy detachEntered must not be called')
    },
  }

  const sessionPersistence = {
    list: async () => storedHeaders
      .filter((header) => !liveIds.has(header.id))
      .map((header) => ({ header })),
  }

  const sessionProjectionCache = degradeCache
    ? {}
    : {
        table: {
          delete: async (id) => {
            calls.cacheDelete.push(id)
            calls.order.push(`cache-delete:${id}`)
            // 模拟投影缓存的 write-behind：清完记录后，磁盘文件还在或又被写回来。
            if (id === ROOT_ID) {
              await fsp.mkdir(path.dirname(cachePath(id)), { recursive: true })
              await fsp.writeFile(cachePath(id), '{"version":7,"record":{"rows":{}}}')
              calls.recreated = (calls.recreated ?? 0) + 1
            }
          },
        },
      }

  const services = {
    webServer: { register: (route) => routes.set(route.path, route) },
    workspaceRegistry: registry,
    sessions,
    sessionPersistence,
    sessionProjectionCache,
    // 0.2.x 曾依赖这个钩子；保留一个会拒绝的诱饵，确认插件不再探测或依赖已移除的 API。
    connection: {
      requestRejection: () => {
        calls.connectionProbes += 1
        return 401
      },
    },
  }
  const ctx = {
    ...services,
    get: (name) => services[name],
    waterfall: async (_name, _args, fallback) => {
      calls.waterfallCalls += 1
      return ctx.activityEntries ?? fallback()
    },
    // 模拟 cordis 的 ctx.effect(fn) → 立刻执行，返回的 disposer 由 fiber 持有
    effect: (fn) => {
      const disposer = fn()
      return () => disposer?.()
    },
  }
  return { ctx, routes, calls, registry }
}

let seedBucket = ''

const makeRes = () => ({
  statusCode: 0,
  body: '',
  setHeader() {},
  end(text) {
    this.body = text
  },
})

/** 假请求：body 通过微任务喂进去（handler 里是流式读的）。 */
function makeReq(method, url, body) {
  const listeners = {}
  const req = {
    method,
    url,
    headers: { host: '127.0.0.1:19387', 'sec-fetch-site': 'same-origin' },
    on(event, fn) {
      listeners[event] = fn
      return req
    },
    destroy() {},
  }
  queueMicrotask(() => {
    if (body !== undefined) listeners.data?.(Buffer.from(body))
    listeners.end?.()
  })
  return req
}

const jsonBody = (res) => JSON.parse(res.body)
const call = (routes, routePath, req) => {
  const res = makeRes()
  return routes.get(routePath).handler(req, res).then(() => res)
}
const exists = async (target) => {
  try {
    await fsp.stat(target)
    return true
  } catch {
    return false
  }
}

async function main() {
  const seeded = await seed()
  seedBucket = seeded.bucket
  process.env.DSH_HOME = HOME

  const mod = await import(new URL('../lib/index.js', import.meta.url).href)
  const { ctx, routes, calls, registry } = makeCtx()
  // 模拟 root.inject(['webServer'], cb)
  mod.default.apply({ inject: (_deps, cb) => cb(ctx) })

  assert.ok(routes.has(`${ROUTE}/version`), 'version 路由已注册')
  assert.ok(routes.has(`${ROUTE}/status`), 'status 路由已注册')
  assert.ok(routes.has(`${ROUTE}/delete`), 'delete 路由已注册')
  for (const route of routes.values()) {
    assert.equal(route.auth, 'required', `${route.path} 显式要求 WebServer 凭据准入`)
  }

  // --- 1. 信任栅栏 ---
  {
    const res = await call(routes, `${ROUTE}/status`, {
      method: 'GET',
      url: `${ROUTE}/status?sessionId=${ROOT_ID}`,
      headers: { host: '127.0.0.1:19387', 'sec-fetch-site': 'cross-site' },
      on() {},
    })
    assert.equal(res.statusCode, 403, 'cross-site 被拒')

    const res2 = await call(routes, `${ROUTE}/delete`, {
      method: 'POST',
      url: `${ROUTE}/delete`,
      headers: { host: 'evil.example.com', origin: 'http://evil.example.com' },
      on() {},
    })
    assert.equal(res2.statusCode, 403, '非回环 Host 的写请求被拒')

    const res3 = await call(routes, `${ROUTE}/status`, makeReq('GET', `${ROUTE}/status?sessionId=..%2F..%2Fetc`))
    assert.equal(res3.statusCode, 400, '非法 id 被拒')
  }

  // --- 2. 只读清单 ---
  let plan
  {
    ctx.activityEntries = [{ kind: 'turn' }]
    const res = await call(routes, `${ROUTE}/status`, makeReq('GET', `${ROUTE}/status?sessionId=${ROOT_ID}`))
    assert.equal(res.statusCode, 200)
    plan = jsonBody(res).value
    assert.equal(plan.archived, true)
    assert.equal(plan.live, true, '内存里挂着的对象只作提示')
    assert.deepEqual(plan.children, DELETION_CHILDREN, '包含子代理、侧边对话和孙会话，不含普通分叉')
    assert.deepEqual(plan.activity, ['turn'], '状态中如实展示正在运行的工作类型')
    assert.equal(plan.totalBytes, seeded.expectedBytes, '清单体积只包含删除集合内的文件')

    const paths = plan.items.map((item) => item.path)
    assert.ok(paths.includes(path.join(seedBucket, ROOT_ID)), '主会话目录在清单里')
    assert.ok(paths.includes(path.join(seedBucket, CHILD_ID)), '子会话目录在清单里')
    assert.ok(paths.includes(path.join(seedBucket, SIDE_ID)), '侧边对话目录在清单里')
    assert.ok(paths.includes(path.join(seedBucket, CHILD2_ID)), '孙会话目录在清单里')
    assert.ok(paths.includes(cachePath(ROOT_ID)), '主会话缓存在清单里')
    assert.ok(paths.includes(cachePath(CHILD_ID)), '子会话缓存在清单里')
    assert.ok(paths.includes(cachePath(CHILD2_ID)), '孙会话缓存在清单里')
    assert.ok(paths.includes(cachePath(SIDE_ID, '.json.bak.20260101')), '侧边对话的缓存备份也在清单里')
    assert.ok(!paths.includes(path.join(seedBucket, FORK_ID)), '普通分叉不在清单里')
    assert.ok(!paths.includes(cachePath(FORK_ID)), '普通分叉的缓存不在清单里')
    assert.ok(!paths.includes(path.join(seedBucket, OTHER_ID)), '不含别人的会话')
    assert.ok(!paths.some((candidate) => candidate.includes('attachments')), '不含共享附件')
    assert.ok(!paths.some((candidate) => candidate.endsWith('session_projcache.json')), '不含 legacy 投影缓存文件')
    assert.equal(calls.hostDelete.length, 0, '只读清单不调用删除')
    console.log('清单：\n      ' + plan.items.map((item) => `${item.role} ${item.path} (${item.bytes}B)`).join('\n      '))
    ctx.activityEntries = undefined
  }

  // --- 3. 未归档与非法请求 ---
  {
    const res = await call(routes, `${ROUTE}/delete`, makeReq('POST', `${ROUTE}/delete`, JSON.stringify({ sessionId: OTHER_ID })))
    assert.equal(res.statusCode, 409, '未归档的会话拒绝删除')
    assert.equal(calls.hostDelete.length, 0, '拒绝时没有调用宿主删除')

    const wrongMethod = await call(routes, `${ROUTE}/delete`, makeReq('GET', `${ROUTE}/delete`))
    assert.equal(wrongMethod.statusCode, 405, 'delete 路由只接受 POST')

    const badJson = await call(routes, `${ROUTE}/delete`, makeReq('POST', `${ROUTE}/delete`, '{oops'))
    assert.equal(badJson.statusCode, 400, '非法 JSON 被拒')
  }

  // --- 4. 真删：有活动也不拦截，由宿主先停止再删除 ---
  {
    ctx.activityEntries = [{ kind: 'turn' }]
    const res = await call(routes, `${ROUTE}/delete`, makeReq('POST', `${ROUTE}/delete`, JSON.stringify({ sessionId: ROOT_ID })))
    assert.equal(res.statusCode, 200, '归档会话即使还有活动也交给宿主删除')
    const result = jsonBody(res).value
    assert.deepEqual(result.deletedSessionIds, DELETION_IDS, '返回宿主的删除集合，root 在前')
    assert.deepEqual(result.children, DELETION_CHILDREN, '响应里的子会话与清单一致')
    assert.deepEqual(result.failedRemovals, [], '没有缓存文件删除失败')
    assert.equal(result.bytes, seeded.expectedBytes, '响应体积与清单一致')
    assert.equal(result.cacheDropped, true, '运行时支持时报告已清投影缓存记录')
    assert.deepEqual(calls.hostDelete, [ROOT_ID], '只调用一次公开的 deleteSession(root)')
    assert.equal(calls.logsPresentAtDelete, true, '宿主删除开始时日志仍然存在，插件没有提前手删')
    assert.equal(calls.cachePresentAtDelete, true, '宿主删除开始时缓存仍然存在，插件没有提前手删')
    assert.deepEqual(calls.cacheDelete, DELETION_IDS, '宿主删除成功后清除主会话、子代理、侧边对话与孙会话的缓存记录')
    assert.equal(calls.recreated, 1, '模拟的 write-behind 确实把主会话缓存写回来了')
    assert.ok(
      result.removedCacheFiles.includes(cachePath(ROOT_ID)),
      '缓存记录删除之后仍会清掉磁盘上的缓存文件（包括刚被写回来的）',
    )
    assert.ok(result.removedCacheFiles.includes(cachePath(SIDE_ID, '.json.bak.20260101')), '缓存坏记录备份也会清掉')
    assert.ok(
      calls.order.indexOf('host-delete') < calls.order.indexOf(`cache-delete:${ROOT_ID}`),
      '先由宿主完成删除，再补清投影缓存记录',
    )
    assert.deepEqual(calls.legacy, [], '不再调用任何 0.3.0 的私有或旧注册表成员')
    assert.equal(calls.connectionProbes, 0, '不再调用已移除的 connection.requestRejection')
    ctx.activityEntries = undefined
  }

  // --- 5. 盘上结果 ---
  assert.ok(!(await exists(path.join(seedBucket, ROOT_ID))), '主会话日志已由宿主删除')
  assert.ok(!(await exists(path.join(seedBucket, CHILD_ID))), '子会话日志已由宿主删除')
  assert.ok(!(await exists(path.join(seedBucket, SIDE_ID))), '侧边对话日志已由宿主删除')
  assert.ok(!(await exists(path.join(seedBucket, CHILD2_ID))), '孙会话日志已由宿主删除')
  assert.ok(!(await exists(cachePath(ROOT_ID))), '主会话缓存已删')
  assert.ok(!(await exists(cachePath(CHILD_ID))), '子会话缓存已删')
  assert.ok(!(await exists(cachePath(CHILD2_ID))), '孙会话缓存已删')
  assert.ok(!(await exists(cachePath(SIDE_ID, '.json.bak.20260101'))), '侧边对话缓存备份已删')
  assert.ok(await exists(path.join(seedBucket, FORK_ID)), '普通分叉的日志仍在')
  assert.ok(await exists(cachePath(FORK_ID)), '普通分叉的缓存仍在')
  assert.ok(await exists(path.join(seedBucket, OTHER_ID)), '别人的会话还在')
  assert.ok(await exists(cachePath(OTHER_ID)), '别人的缓存还在')
  assert.ok(await exists(path.join(HOME, 'storages', 'session_projcache.json')), 'legacy 投影缓存文件还在')
  assert.ok(await exists(path.join(HOME, 'storages', 'workspace.json')), 'workspace 存储文件没有被插件直接改写')
  assert.ok(await exists(path.join(HOME, 'attachments', 'v1', 'objects', 'aa', 'deadbeef')), 'attachments 还在')
  assert.deepEqual(registry.archivedSessionIds, [], '宿主已把归档 id 清掉')
  assert.deepEqual(registry.pinnedSessionIds, [], '宿主已把置顶 id 清掉')

  // --- 6. 幂等复检：会话已不在，清单为空，归档状态为 false ---
  {
    const res = await call(routes, `${ROUTE}/status`, makeReq('GET', `${ROUTE}/status?sessionId=${ROOT_ID}`))
    const again = jsonBody(res).value
    assert.equal(again.archived, false, '已不在归档集合里')
    assert.equal(again.live, false, '宿主已释放内存里的对象')
    assert.deepEqual(again.children, [], '没有残留的子会话')
    assert.equal(again.items.length, 0, '再查一次没有残留文件')
  }

  // --- 7. version 自检 ---
  {
    const res = await call(routes, `${ROUTE}/version`, makeReq('GET', `${ROUTE}/version`))
    const value = jsonBody(res).value
    assert.equal(value.plugin, 'dsh-true-delete')
    assert.equal(value.version, '0.4.0')
    assert.ok(value.capabilities.includes('workspace-delete'), '能力清单里有 workspace-delete')
    assert.ok(value.capabilities.includes('cache-drop'), '能力清单里有 cache-drop')
    assert.ok(value.capabilities.includes('projection-cache-cleanup'), '能力清单里有缓存文件清理')
  }

  // --- 8. 宿主拒绝删除：失败时不补清缓存，也不谎报成功 ---
  {
    await seed()
    const failing = makeCtx({ failDelete: true })
    mod.default.apply({ inject: (_deps, cb) => cb(failing.ctx) })
    const res = await call(failing.routes, `${ROUTE}/delete`, makeReq('POST', `${ROUTE}/delete`, JSON.stringify({ sessionId: ROOT_ID })))
    assert.equal(res.statusCode, 409, '宿主的释放超时按冲突返回')
    assert.equal(jsonBody(res).error.code, 'delete-failed')
    assert.match(jsonBody(res).error.message, /超时/)
    assert.deepEqual(failing.calls.cacheDelete, [], '宿主失败后不应清投影缓存记录')
    assert.ok(await exists(cachePath(ROOT_ID)), '宿主失败后缓存文件仍在')
    assert.ok(await exists(path.join(seedBucket, ROOT_ID)), '宿主失败后日志仍在')
  }

  // --- 9. 投影缓存表不可用：文件清理照常完成，公开删除链路不受影响 ---
  {
    await seed()
    const degraded = makeCtx({ degradeCache: true })
    mod.default.apply({ inject: (_deps, cb) => cb(degraded.ctx) })

    const versionRes = await call(degraded.routes, `${ROUTE}/version`, makeReq('GET', `${ROUTE}/version`))
    const capabilities = jsonBody(versionRes).value.capabilities
    assert.ok(!capabilities.includes('cache-drop'), '没有缓存表删除能力时不虚报 cache-drop')
    assert.ok(capabilities.includes('workspace-delete'), '公开删除能力仍应可用')

    const res = await call(degraded.routes, `${ROUTE}/delete`, makeReq('POST', `${ROUTE}/delete`, JSON.stringify({ sessionId: ROOT_ID })))
    assert.equal(res.statusCode, 200, '缺少可选的缓存表能力时删除仍成功')
    const result = jsonBody(res).value
    assert.equal(result.cacheDropped, false, '没有缓存表能力时如实报告')
    assert.deepEqual(degraded.calls.cacheDelete, [], '没有缓存表时不会调用 table.delete')
    assert.deepEqual(degraded.calls.hostDelete, [ROOT_ID], '仍然调用公开的 deleteSession')
    assert.ok(await exists(path.dirname(path.join(seedBucket, ROOT_ID))), '会话桶目录还在，没被误删')
    assert.ok(!(await exists(path.join(seedBucket, ROOT_ID))), '主会话日志已由宿主删除')
    assert.ok(!(await exists(path.join(seedBucket, CHILD2_ID))), '孙会话日志已由宿主删除')
    assert.ok(!(await exists(cachePath(ROOT_ID))), '没有缓存表能力时仍清掉主会话缓存文件')
    assert.ok(!(await exists(cachePath(CHILD_ID))), '子会话缓存文件也被清掉')
    assert.ok(await exists(path.join(seedBucket, FORK_ID)), '降级时仍不碰普通分叉')
  }

  // --- 10. 运行时没有公开删除接口：明确拒绝，不动任何文件 ---
  {
    await seed()
    const missing = makeCtx({ missingDelete: true })
    mod.default.apply({ inject: (_deps, cb) => cb(missing.ctx) })

    const versionRes = await call(missing.routes, `${ROUTE}/version`, makeReq('GET', `${ROUTE}/version`))
    const capabilities = jsonBody(versionRes).value.capabilities
    assert.ok(!capabilities.includes('workspace-delete'), '没有 deleteSession 时不虚报 workspace-delete')

    const res = await call(missing.routes, `${ROUTE}/delete`, makeReq('POST', `${ROUTE}/delete`, JSON.stringify({ sessionId: ROOT_ID })))
    assert.equal(res.statusCode, 503, '没有公开删除接口时明确拒绝')
    assert.equal(jsonBody(res).error.code, 'workspace-delete-unavailable')
    assert.deepEqual(missing.calls.cacheDelete, [], '拒绝时不补清缓存')
    assert.ok(await exists(path.join(seedBucket, ROOT_ID)), '拒绝时日志仍在')
    assert.ok(await exists(cachePath(ROOT_ID)), '拒绝时缓存仍在')
  }

  if (process.env.KEEP !== '1') await fsp.rm(ROOT, { recursive: true, force: true })
  console.log('\n✅ 宿主半边全部断言通过')
}

main().catch((error) => {
  console.error('❌ 宿主半边失败：', error)
  process.exitCode = 1
})
