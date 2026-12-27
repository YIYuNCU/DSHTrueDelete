---
description: "一个真正永久删除已归档会话的 DSH 插件：侧边栏的 … 菜单里多出「删除本地文件…」，先列出到底会删掉什么，确认一次后由 DSH 0.4.0 的公开删除接口删除会话日志、子代理与侧边对话数据，并由插件清掉投影缓存，让那一行也从侧边栏消失。"
---

# dsh-true-delete

[English](README.md) | 中文

DSH 能归档会话、改名、再恢复，但这个动作不该让已归档的会话永远占着磁盘。这个插件给已归档的会话补上一个入口：先看清会删除哪些会话与文件，确认后交给 DSH 的公开删除接口完成真正的永久删除，并清掉剩余投影缓存，所以删掉的会话不会变成一行点不开又赶不走的幽灵记录。

当前 0.4.0 版插件要求 DSH `^0.4.0-rc.1`，已针对 0.4.0-rc.1 的安装包做过离线验收，并覆盖后续 0.4.x。升级 DSH 后如果 profile 仍装着旧的 0.3.0，宿主会以 `incompatible-version` 拒绝加载；请换成本版本（见[安装](#install)）。

## 目录

- [它做什么](#what-it-does)
- [安装](#install)
- [怎么用](#use-it)
- [会删掉什么](#what-gets-deleted)
- [安全边界](#safety)
- [常见问题](#troubleshooting)
- [卸载](#uninstall)
- [维护者备注](#for-maintainers)
- [许可证](#license)

-----

<a id="what-it-does"></a>
## 它做什么

**已归档**会话的 `…` 菜单里会多出一行 **删除本地文件…**，排在「重命名 / 分叉会话 / 取消归档」下面。点开是一个对话框，逐条列出这台电脑上会被删掉的东西 —— 真实路径、真实体积 —— 在你确认之前什么都不会发生：

- 会话日志目录：各代 `session[.vN].jsonl.zstd`，以及崩溃残留的 `*.tmp`；
- 它的投影缓存记录（派生的标题、统计、待办、计划），以及坏记录留下的 `.bak` 兄弟文件；
- 它名下的每一个子代理会话和侧边对话 —— 它们跟随 `parentSession` 与 `origin` 归入删除集合，普通分叉与 rewind 子会话不在此列。

删文件只是把事情做了一半。DSH 的会话列表是「存储里的日志」**加上**「内存里活着的会话」，工作也可能仍在运行。确认后，插件调用 DSH 0.4.0 公开的 `workspaceRegistry.deleteSession(sessionId)`：宿主会先停止这个会话的工作、释放活会话、取得删除预留，再删除日志并把它从工作区成员、归档集合和置顶集合里摘掉。插件随后补清投影缓存，并让页面重新拉一次列表 —— 那一行才会消失。

<a id="install"></a>
## 安装

两件事必须都发生：包装进 profile 的 `node_modules`，包名被选进 `dsh.profile.bundles`。**设置 → 插件** 会一次做完这两步；命令行只负责安装，所以还要再跑一条选择命令。装完重启一次 DSH —— 插件的宿主半边是在启动时加载的。

**按包名安装** —— 常规路径，需要包已在 registry 上：

```bat
"%ProgramFiles%\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add dsh-true-delete
node "%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-true-delete\scripts\enable-bundle.mjs" desktop
```

**从 git 仓库安装** —— 发布之前也能用，完全不经过 registry：

```bat
"%ProgramFiles%\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add github:YIYuNCU/DSHTrueDelete
node "%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-true-delete\scripts\enable-bundle.mjs" desktop
```

**从本机目录安装** —— 适合自己检出的一份代码，或离线安装：

```bat
"%ProgramFiles%\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add link:G:\Code\DSH\DSH-True-Delete
node G:\Code\DSH\DSH-True-Delete\scripts\enable-bundle.mjs desktop
```

那个脚本读取 `$DSH_HOME`（默认 `%USERPROFILE%\.dsh`），会顺手清掉改名前的旧条目，并且只改 bundle 列表这一处。

<a id="use-it"></a>
## 怎么用

1. 归档这个会话 —— 或者直接挑一条已归档的。这一项只在已归档的行上出现，普通会话不会提供任何删除入口。
2. 打开它的 `…` 菜单，选 **删除本地文件…**。
3. 读一遍对话框：每条路径和它的体积都在里面，还会写明包含多少个子代理/侧边对话会话。此时什么都还没动。
4. 按 **永久删除**。宿主停止该会话及其子会话的工作、释放活会话并删除日志和注册表引用，插件再清掉投影缓存；随后弹出一条提示。
5. 页面重新拉取列表后，那一行从侧边栏消失。

中途取消就什么都不会发生 —— 在确认之前，对话框是只读的。

<a id="what-gets-deleted"></a>
## 会删掉什么

| 目标 | 路径 | 说明 |
|---|---|---|
| 会话日志 | `<DSH_HOME>/sessions/<编码后的 cwd>/<sessionId>/` | 主会话、`origin: subagent` 与 `origin: side` 的后代；由 DSH 的 `deleteSession` 删除。普通分叉与 rewind 子会话保留 |
| 投影缓存 | `<DSH_HOME>/storages/session_projcache/sessions/<sessionId>.json` | 同一批会话的记录；坏记录的 `.bak.*` 兄弟文件一并清掉 |
| 子代理与侧边对话 | 上两行，沿 `parentSession` 与 `origin` 递归 | 不再依赖投影缓存里的 `subagentCatalog` 结构，也不受缓存版本变化影响 |

`<DSH_HOME>` 默认是 `%USERPROFILE%\.dsh`，可用环境变量 `DSH_HOME` 覆盖。

删除分为两段。宿主在一次 `deleteSession(sessionId)` 中按自己的当前 header 重新计算删除集合，派发 `workspace/session-stop` 停止工作，释放活会话，获取删除预留后删除已存储历史，并更新工作区成员、归档集合与置顶集合。宿主成功后，插件尝试清掉投影缓存表的记录，并删除磁盘上属于这些会话的 `.json` 与 `.bak.*` 文件。普通分叉、其他会话、共享附件、旧布局的 `session_projcache.json` 和 `workspace.json` 都不在插件的文件清理范围内。

<a id="safety"></a>
## 安全边界

- **只删已归档的会话。** 未归档、或已经不在归档集合里的 id 一律拒绝。归档会话可能还带着停止收尾中的工作，插件不再以此拒绝；宿主 `deleteSession` 会先停止工作并释放资源，再执行删除。对话框里的活动信息只用于查询展示，不再决定能否删除。
- **实际删除范围由宿主决定。** 对话框的清单只用于展示；真正执行时 DSH 会按当前 header 重新计算子代理与侧边对话，再删除日志、释放会话并清理注册表。插件不会自行删除会话日志、释放活会话或改写 `workspace.json`。
- **共享资源一律不碰。** 附件是内容寻址且跨会话去重的，请求图片缓存是共享的，其他会话、普通分叉、rewind 子会话与旧布局的 legacy `session_projcache.json` 都不在本插件职责范围内。
- **删除范围精确可控。** 插件只会删除解析后位于 `$DSH_HOME` 之内、并且属于宿主确认删除的会话 id 的投影缓存文件；会话 id 做精确匹配而非模糊匹配，畸形 id 直接拒绝。
- **只有你自己的机器能调用它。** 三条宿主路由显式声明 WebServer 的 `auth: 'required'`，由 DSH 0.4.0-rc.1 的 WebServer / Connection 在进入 handler 前检查凭据与请求来源。插件自己的栅栏再要求回环 `Host`、拒绝跨站、要求 `Origin` 同源，并只接受回环来源的写操作；它不再调用早已移除的 `connection.requestRejection`。
- **失败不谎报成功。** 宿主删除抛错时，路由返回对应错误，不补清缓存，也不把失败报告成已删除。删除成功后再点同一条已被移除的归档记录会被拒绝，因为该 id 已不在归档集合里。

<a id="troubleshooting"></a>
## 常见问题

**按包名安装时报 “declares no dsh.bundle”。** 此刻 registry 把这个名字解析成了占位包，而不是真包 —— 发布停在 npm 的暂存区时就会这样：名字指向一个 364 字节、没有任何 `dsh` 字段的 stub。改用 git 仓库或本机目录安装；要清掉这个条目，可以用 `npx npm@11 stage list` 找到它再 `npx npm@11 stage approve <id>` 放行，或者 `stage reject <id>` 丢弃后重新发布。注意：按包名安装失败时，它已经先把原有的安装卸掉了，所以之后要重新装一次。暂存只影响用「绕过 2FA 的 token」发布的那一次 —— 现在工作流走可信发布，是直接进 registry 的。

**菜单里没有这一项。** 确认 `dsh-true-delete` 在 `dsh.profile.bundles` 里（把 `enable-bundle.mjs` 那条命令再跑一次），然后重启 DSH。另外这一项只出现在已归档的行上。

**删完那一行还在。** 0.4.0-rc.1 起由宿主的 `deleteSession` 释放活会话并清理注册表；如果仍看到旧行，先确认 profile 里装的是 0.4.0 且重启过 DSH，再刷新页面或重开侧边栏。早于 0.4.0 的旧插件版本不适用当前 DSH，遇到这类问题请先升级插件。

**提示 “incompatible with dsh …”。** 本包声明了它支持的 DSH 版本范围。运行时版本不匹配时，宿主会拒绝加载它，而不是让它在运行期出错；确实要冒险的话，可以显式放行：`dsh plugin --profile desktop allow-version dsh-true-delete@<版本> --dsh-version <运行时> --accept-risk`。

**改了插件却没有任何变化。** 页面半边改动后刷新即可生效；宿主半边（`lib/index.js`）必须重启 DSH —— 宿主侧的代码不做热重载。

<a id="uninstall"></a>
## 卸载

在 `%USERPROFILE%\.dsh\profiles\desktop\package.json` 里把 `dsh-true-delete` 从 `dependencies` 与 `dsh.profile.bundles` 中去掉，删掉该 profile 的 `node_modules` 下它的目录或联接，然后重启 DSH。删除会话本身不会留下别的东西：没有配置项、没有后台进程、没有数据库。

-----

<a id="for-maintainers"></a>
## 维护者备注

<details>
<summary>实现、测试与发布 —— 点击展开</summary>

### 目录结构

```
lib/index.js     宿主半边：三个回环路由、只读清单、调用宿主删除与缓存收尾
lib/client.js    页面半边：菜单行与二次确认对话框（手写 bundle）
cordis.patch.yml bundle 挂载声明（挂载宿主入口）
scripts/         enable-bundle.mjs（把包选进 profile 的 bundle 列表）
locale/          插件管理器卡片上的标题与描述
test/            两个半边的离线测试
tools/           asar 读取器（查看 DSH 安装包）与文档/清单检查
```

`package.json` 按 Harness 的约定同时声明两半：`dsh.bundle.patch` 挂载宿主入口，`dsh.client.platform: 'web'` 让 `exports['./client']` 成为浏览器模块，由模块系统像对待内置插件那样提供并加载；`locale/*.json` 与 `icon` 提供插件管理器卡片。DSH 兼容性检查读取的是 `engines.dsh`（`^0.4.0-rc.1`）；`peerDependencies['@deepseek-ai/dsh']` 同步声明同一个范围，方便 npm 侧识别。浏览器模块 id 必须等于包名 —— 加载器会把 `<id>/client` 规范化回裸 id；0.4.0-rc.1 的 primitives 仍从 `@deepseek-ai/dsh-client-ui-primitives/client` 引入。

### 宿主路由与信任栅栏

| 路由 | 作用 |
|---|---|
| `GET /dsh-true-delete/version` | 自检：运行中的进程加载的是宿主文件的第几代、具备哪些能力 |
| `GET /dsh-true-delete/status?sessionId=…` | 只读清单：目标、体积、归档状态、活会话状态、活动展示 |
| `POST /dsh-true-delete/delete` | 调用宿主 `deleteSession` 并补清投影缓存 |

每条路由注册时都带 `auth: 'required'`。0.4.0-rc.1 的 WebServer 在 handler 之前完成凭据准入，Connection 仍负责来源检查；没有准入选定时不会把请求送进来。进入插件后还要过自己的 fail-closed 栅栏：`Host` 必须是格式合法的回环地址、不得带 `Sec-Fetch-Site: cross-site`、出现 `Origin` 时必须与 authority 同源、写操作必须是回环来源。旧版 `connection.requestRejection` 已被移除，不再调用。删除请求还要求 `workspaceRegistry.archivedSessionIds` 包含该 id，并在运行时没有公开 `deleteSession` 时明确返回 503。

### 为什么删除交给宿主

0.3.0 的插件必须自己删日志、用私有的 `sessions.liveEntryFor` / `sessions.detachEntered` 释放活会话，再遍历每个 Workspace 做 detach。0.4.0-rc.1 移除了 `Workspace.path`，归档与删除也都有了明确的宿主契约：会话列表是持久化记录与活会话的并集，而公开的 `workspaceRegistry.deleteSession(sessionId)` 会先派发 `workspace/session-stop` 停止工作、释放活动会话并取得删除预留，再删除日志、清理工作区成员、归档与置顶集合，最后通告 `workspace/session-deleted`。插件只调用这个公开方法，因此不再依赖私有运行时成员。

删除集合使用与宿主 `collectDeletionSet` 相同的规则：从 root 沿 `parentSession` 只进入 `origin` 为 `subagent` 或 `side` 的子会话，普通分叉与 rewind 子会话保留。清单按 `sessions.list()` 与 `sessionPersistence.list()` 两份 header 计算；真正删除时宿主会再算一次，插件不把清单当作删除依据。

投影缓存仍没有公开的逐条删除接口。插件在宿主删除成功后先特性探测 `sessionProjectionCache.table.delete`，逐条清掉删除集合的记录；随后再删磁盘上属于这些 id 的 `.json` 与 `.bak.*`，这样即使某一步失败或运行时没有该私有成员，缓存文件也不会留下。`version` 仍在探测通过时列出 `cache-drop`，`delete` 响应以 `cacheDropped`、`removedCacheFiles` 与 `failedRemovals` 如实报告；`projection-cache-cleanup` 表示磁盘文件清理始终可用。宿主删除失败时不会进入这一步。

### 测试

两个半边都是离线验收的，两套测试都不需要 DSH 在运行。

```bat
npm test                          :: 文档 + 宿主 + 页面，全部离线
node tools/check-docs.mjs         :: 双语锚点、中文标题、清单、图标与卡片文案
node test\host.test.mjs           :: KEEP=1 会保留临时的 DSH_HOME 便于排查
node test\client.test.mjs         :: 会从 app.asar 里读取真实的 primitives 构建产物
```

宿主套件把 `lib/index.js` 放进假的 cordis 上下文、跑在假的 `$DSH_HOME` 上，并提供一个实现 0.4.0 公开删除契约的假 `workspaceRegistry.deleteSession`：三条路由的 `auth: 'required'`、信任栅栏、清单（子代理两层、侧边对话、普通分叉排除、legacy 文件与共享资源排除）、未归档与非法请求拒绝、有活动时仍交给宿主删除、宿主成功后才清缓存、清单与真实删除的边界、宿主拒绝时不补清缓存、缓存表缺席时仅降级到文件清理、公开删除接口缺席时返回 503，以及旧私有成员从未被调用。页面套件用假的 `window.__ModuleLoader__` 拆开浏览器 bundle，断言每个 `require` 都是平台种子、每个 `primitives.X` 都存在于已安装的 0.4.0-rc.1 客户端构建里，然后渲染两个注册项并检查请求 URL 没有丢 query。

### 发布

发布使用 npm 的 **Trusted Publishing（OIDC 可信发布）**：整条流水线里没有任何 token、也不需要仓库 secret。`npm publish` 会先通过 `prepublishOnly` 跑完三套检查，实际发布走 `.github/workflows/publish.yml`：推一个 `v*` 标签或在 Actions 页面手动触发。

npmjs.com 上的一次性配置：打开 `dsh-true-delete` → **Settings → Trusted Publisher**，选择 **GitHub Actions**，填入仓库属主（`YIYuNCU`）、仓库名（`DSHTrueDelete`）与工作流文件名（`publish.yml`），environment 留空。配好之后把 `NPM_TOKEN` 这个 secret 删掉 —— 已经没有任何东西读它了。

工作流会申请 OIDC token（`id-token: write`），并把 runner 自带的 npm 升到 11.5.1 或更高 —— 更老的 npm 不支持可信发布，会以难以理解的 E404/E401 失败。随后 npm 用这个 token 换取短时凭据，并自动附带 provenance。npm 正在限制「绕过 2FA 的 token」用于直接发布，那种方式只会把发布**放进暂存区**，也就是「常见问题」里描述的那个 stub。

### 文档约定

`README.md` 是英文、`README.zh.md` 是中文，**中文版的标题一律用中文**；两份文档共用同一套 `<a id>` 锚点，保持结构对齐。`tools/check-docs.mjs` 会检查这一点，同时检查清单的 `files`/`exports`/`icon` 与 `locale/` 里的卡片文案。本包有意不提供 `README.i18n.yaml`：那份记录由 monorepo 的 `pnpm run verify-translation-pairing --write` 生成，脱离 monorepo 没有意义。

**Runtime invariant:** 插件只删除解析后位于 `$DSH_HOME` 之内、且属于宿主确认删除的会话 id 的投影缓存文件；会话日志、活会话释放与工作区注册表只由 DSH 的公开 `deleteSession` 修改。它从不删除共享存储，从不直接改写 `workspace.json`，并在宿主拒绝时返回错误而不是补做清理。

</details>

<a id="license"></a>
## 许可证

MIT —— 见 [LICENSE](LICENSE)。
