---
description: "A DSH plugin that permanently deletes an archived session: the sidebar's … menu gains a Delete local files… action that lists exactly what will be removed, asks once, then uses DSH 0.4.0's public deletion API to remove the transcript, subagent and side-conversation data, and clears the remaining projection cache so the row leaves the sidebar too."
---

# dsh-true-delete

English | [中文](README.zh.md)

DSH can archive a session, rename it, and restore it — but archiving should not keep a session on disk forever. This plugin adds an action to archived sessions: see exactly which sessions and files will be removed, confirm once, and let DSH's public deletion API perform the permanent deletion and clear the remaining projection cache, so a deleted session does not come back as a ghost row.

Plugin 0.4.0 requires DSH `^0.4.0-rc.1`, is tested offline against the installed 0.4.0-rc.1 build, and covers later 0.4.x releases. If the profile still has the old 0.3.0 after a DSH upgrade, the Host refuses to load it with `incompatible-version`; switch to this version (see [Install](#install)).

## Table of Contents

- [What it does](#what-it-does)
- [Install](#install)
- [Use it](#use-it)
- [What gets deleted](#what-gets-deleted)
- [Safety](#safety)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall)
- [For maintainers](#for-maintainers)
- [License](#license)

-----

<a id="what-it-does"></a>
## What it does

The `…` menu of an **archived** session gains one row: **Delete local files…**, below Rename, Fork, and Unarchive. It opens a dialog listing exactly what would be removed from this computer — real paths, real sizes — and deletes nothing until you confirm:

- the session's transcript directory, covering every stored `session[.vN].jsonl.zstd` generation and any crash leftovers;
- its projection-cache record (the derived title, statistics, todos, and plan) including `.bak` siblings from a damaged record;
- every subagent session and side conversation the parent owns — they join the deletion set through `parentSession` and `origin`, while ordinary forks and rewind children stay out.

Removing files is only half of it. DSH builds the session list from stored logs **and** from live in-memory sessions, and work may still be running. After confirmation, the plugin calls DSH 0.4.0's public `workspaceRegistry.deleteSession(sessionId)`: the Host stops the session's work, releases live sessions, takes deletion reservations, removes the logs, and clears workspace membership plus the archive and pin sets. The plugin then clears the projection cache and asks the page to re-pull the list — the row disappears.

<a id="install"></a>
## Install

Two things must both happen: the package has to land in the profile's `node_modules`, and its name has to be selected in `dsh.profile.bundles`. **Settings → Plugins** does both; the command line does only the first, so it needs the second command as well. After installing, restart DSH once — a plugin's Host half is loaded at startup.

**By package name** — the ordinary path, available once the package is on the registry:

```bat
"%ProgramFiles%\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add dsh-true-delete
node "%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-true-delete\scripts\enable-bundle.mjs" desktop
```

**From the git repository** — works before a release, and needs no registry:

```bat
"%ProgramFiles%\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add github:YIYuNCU/DSHTrueDelete
node "%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-true-delete\scripts\enable-bundle.mjs" desktop
```

**From a folder on this machine** — for a checkout or an offline install:

```bat
"%ProgramFiles%\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add link:G:\Code\DSH\DSH-True-Delete
node G:\Code\DSH\DSH-True-Delete\scripts\enable-bundle.mjs desktop
```

The helper reads `$DSH_HOME` (default `%USERPROFILE%\.dsh`), clears the pre-rename entry if one is left over, and writes only the bundle list.

<a id="use-it"></a>
## Use it

1. Archive the session — or pick one that is already archived. The action only appears on archived rows; an ordinary session never offers to delete anything.
2. Open its `…` menu and choose **Delete local files…**.
3. Read the dialog. It lists every path with its size and says how many subagent/side-conversation sessions are included. Nothing has been touched yet.
4. Press **Delete permanently**. The Host stops work for that session and its children, releases live sessions, removes the logs and registry references, and the plugin clears the projection cache; a toast then reports the result.
5. The row leaves the sidebar as the page re-pulls the list.

Cancel at any point and nothing happens — the dialog is read-only until you confirm.

<a id="what-gets-deleted"></a>
## What gets deleted

| Target | Path | Notes |
|---|---|---|
| Session transcript | `<DSH_HOME>/sessions/<encoded-cwd>/<sessionId>/` | The root, `origin: subagent` children, and `origin: side` children; removed by DSH's `deleteSession`. Ordinary forks and rewind children remain |
| Projection cache | `<DSH_HOME>/storages/session_projcache/sessions/<sessionId>.json` | Records for the same sessions; a damaged record's `.bak.*` siblings go too |
| Subagent and side-conversation sessions | Both rows above, walking `parentSession` and `origin` | No longer depends on the `subagentCatalog` shape in the projection cache, so cache-version changes do not affect scope |

`<DSH_HOME>` is `%USERPROFILE%\.dsh` unless the `DSH_HOME` environment variable says otherwise.

Deletion happens in two stages. In one `deleteSession(sessionId)` call, the Host recomputes the deletion set from its current headers, dispatches `workspace/session-stop` to stop work, releases live sessions, takes deletion reservations, removes stored history, and updates workspace membership plus the archive and pin sets. After the Host succeeds, the plugin tries to drop the projection-cache records and removes the `.json` and `.bak.*` files for those sessions from disk. Ordinary forks, other sessions, shared attachments, the legacy `session_projcache.json`, and `workspace.json` are outside the plugin's file cleanup.

<a id="safety"></a>
## Safety

- **Archived sessions only.** An unarchived id, or one already gone from the archive set, is refused. An archived session may still have stop-progress work, but the plugin no longer refuses on that basis: the Host's `deleteSession` stops the work and releases resources before deleting. Activity in the status route is informational only and does not decide whether deletion is allowed.
- **The Host decides the real scope.** The dialog's inventory is for display only. At execution time DSH recomputes subagents and side conversations from current headers, then removes logs, releases sessions, and updates the registry. The plugin never removes session logs, releases live sessions, or rewrites `workspace.json` itself.
- **Nothing shared is ever touched.** Attachments are content-addressed and deduplicated across sessions, the request-image cache is shared, and other sessions, ordinary forks, rewind children, and the legacy `session_projcache.json` are none of this plugin's business.
- **Deletes are scoped and exact.** The plugin removes only projection-cache files that resolve inside `$DSH_HOME` and whose session ids were confirmed deleted by the Host; ids are matched exactly rather than fuzzily, and the plugin refuses a malformed id outright.
- **Only your own machine can call it.** All three Host routes explicitly declare WebServer's `auth: 'required'`, so DSH 0.4.0-rc.1's WebServer / Connection check credentials and request sources before entering the handler. The plugin's own fence additionally requires a loopback `Host`, refuses cross-site requests, requires a matching `Origin`, and accepts writes only from a loopback origin; it no longer calls the long-removed `connection.requestRejection`.
- **Failures are never reported as success.** When the Host deletion throws, the route returns the corresponding error, does not clean the cache, and never reports the session as deleted. Repeating the action for an archived row that is already gone is refused because the id is no longer in the archive set.

<a id="troubleshooting"></a>
## Troubleshooting

**“declares no dsh.bundle” while installing by name.** The registry currently resolves the name to a placeholder instead of the real package — this happens while a release waits in npm's staged area, where the name points at a 364-byte stub with no `dsh` field. Install from the git repository or a local folder instead; to clear the entry, release it with `npx npm@11 stage list` plus `npx npm@11 stage approve <id>`, or drop it with `stage reject <id>` and publish again. Note that a failed install by name also removes whatever installation was already there, so reinstall afterwards. Staging only affects a release published with a 2FA-bypassing token — the workflow now publishes through Trusted Publishing and goes straight to the registry.

**The menu row is missing.** Check that `dsh-true-delete` is listed in `dsh.profile.bundles` (run the `enable-bundle.mjs` command again), then restart DSH. The row only appears on archived rows.

**The row is still there after deleting.** Since 0.4.0-rc.1 the Host's `deleteSession` releases live sessions and clears the registry; if you still see the row, confirm the profile has 0.4.0 and DSH was restarted, then reload the page or reopen the sidebar. Older plugin versions are not compatible with this DSH release; upgrade the plugin first.

**“incompatible with dsh …”.** The package declares which DSH versions it supports. On a different runtime the profile refuses to load it rather than letting it fail at runtime; to accept the risk explicitly, run `dsh plugin --profile desktop allow-version dsh-true-delete@<version> --dsh-version <runtime> --accept-risk`.

**Changed the plugin and nothing changed.** Editing the browser half is picked up on reload; editing the Host half (`lib/index.js`) needs a DSH restart, because Host-side code is not hot-reloaded.

<a id="uninstall"></a>
## Uninstall

Remove `dsh-true-delete` from `dependencies` and from `dsh.profile.bundles` in `%USERPROFILE%\.dsh\profiles\desktop\package.json`, delete its folder (or symlink) under that profile's `node_modules`, and restart DSH. Deleting sessions leaves nothing else behind: no settings, no background process, no database.

-----

<a id="for-maintainers"></a>
## For maintainers

<details>
<summary>Implementation, tests, and publishing — click to expand</summary>

### Layout

```
lib/index.js     Host half: three loopback routes, read-only inventory, Host deletion and cache cleanup
lib/client.js    Browser half: the menu row and the confirmation dialog (hand-written bundle)
cordis.patch.yml Bundle mount declaration (mounts the Host entry)
scripts/         enable-bundle.mjs (select the bundle in a profile)
locale/          Card title and description for the plugin manager
test/            Offline suites for both halves
tools/           asar reader for inspecting a DSH installation, doc/manifest checker
```

`package.json` declares both halves the Harness way: `dsh.bundle.patch` mounts the Host entry, `dsh.client.platform: 'web'` makes `exports['./client']` a browser module the module system serves and loads like any shipped plugin, and `locale/*.json` plus `icon` supply the plugin-manager card. DSH's compatibility check reads `engines.dsh` (`^0.4.0-rc.1`); `peerDependencies['@deepseek-ai/dsh']` mirrors the same range for npm tooling. The browser module id must equal the package name, because the loader normalizes `<id>/client` back to the bare id; on 0.4.0-rc.1 the primitives are still imported from `@deepseek-ai/dsh-client-ui-primitives/client`.

### Host routes and the trust fence

| Route | Purpose |
|---|---|
| `GET /dsh-true-delete/version` | Self-report: which generation of the Host file, and which capabilities, the running process loaded |
| `GET /dsh-true-delete/status?sessionId=…` | Read-only plan: targets, sizes, archive state, live state, informational activity |
| `POST /dsh-true-delete/delete` | Calls the Host's `deleteSession` and clears the projection cache |

Every route is registered with `auth: 'required'`. On 0.4.0-rc.1 the WebServer admits credentials before the handler, and Connection still checks request sources; with no admission decision the request never reaches the plugin. The plugin's own fail-closed fence then requires a well-formed loopback `Host`, no `Sec-Fetch-Site: cross-site`, an `Origin` matching the authority when present, and loopback-only writes. The removed `connection.requestRejection` is not called. The delete route additionally requires `workspaceRegistry.archivedSessionIds` to contain the id, and returns 503 explicitly when the runtime has no public `deleteSession`.

### Why deletion belongs to the Host

The 0.3.0 plugin had to delete logs itself, release live sessions through the private `sessions.liveEntryFor` / `sessions.detachEntered`, and then detach from every Workspace. DSH 0.4.0-rc.1 removed `Workspace.path`, and archive/deletion now have explicit Host contracts: the session list is the union of persisted records and live sessions, while the public `workspaceRegistry.deleteSession(sessionId)` dispatches `workspace/session-stop` to stop work, releases live sessions and takes deletion reservations, removes the logs, clears workspace membership plus the archive and pin sets, and announces `workspace/session-deleted`. The plugin calls only this public method, so it no longer depends on private runtime members.

The deletion set uses the same rule as the Host's `collectDeletionSet`: start at the root and follow `parentSession` only into children whose `origin` is `subagent` or `side`; ordinary forks and rewind children remain. The inventory is computed from the two header sources, `sessions.list()` and `sessionPersistence.list()`; the Host recomputes it at deletion time, and the plugin never treats the dialog's inventory as the deletion authority.

The projection cache still has no public per-record delete API. After the Host succeeds, the plugin feature-detects `sessionProjectionCache.table.delete` and drops each deleted session's record, then removes the `.json` and `.bak.*` files for those ids from disk, so a cache file is not left behind if a step fails or the runtime lacks that private member. The `version` route lists `cache-drop` only when the probe succeeds, and the delete response reports `cacheDropped`, `removedCacheFiles`, and `failedRemovals`; `projection-cache-cleanup` means disk-file cleanup is always available. A failed Host deletion never reaches this stage.

### Tests

Both halves are verified offline; neither suite needs DSH running.

```bat
npm test                          :: docs + host + client, all offline
node tools/check-docs.mjs         :: bilingual anchors, Chinese headings, manifest, icon, card metadata
node test\host.test.mjs           :: KEEP=1 keeps the temporary DSH_HOME for inspection
node test\client.test.mjs         :: reads the real primitives build out of app.asar
```

The Host suite drives `lib/index.js` in a fake cordis context over a fake `$DSH_HOME`, with a fake `workspaceRegistry.deleteSession` implementing the 0.4.0 public contract: `auth: 'required'` on all three routes, the fence, the inventory (two levels of subagents, a side conversation, ordinary forks excluded, legacy files and shared resources excluded), refusal for unarchived and malformed requests, activity still being handed to the Host, cache cleanup only after Host success, the boundary between inventory and real deletion, no cache cleanup after Host refusal, falling back to file cleanup when the cache table is absent, returning 503 when the public delete API is absent, and the old private members never being called. The Client suite evaluates the browser bundle against a fake `window.__ModuleLoader__`, asserts every `require` is a platform seed and every `primitives.X` exists in the installed 0.4.0-rc.1 client build, then renders both registrations and checks the request URL keeps its query string.

### Publishing

Releases use npm's **Trusted Publishing** (OIDC): there is no token and no repository secret anywhere in the pipeline. `npm publish` runs the three suites first through `prepublishOnly`, and the release itself runs from `.github/workflows/publish.yml` on a `v*` tag or by manual dispatch.

One-time setup on npmjs.com: open `dsh-true-delete` → **Settings → Trusted Publisher**, choose **GitHub Actions**, and fill in the repository owner (`YIYuNCU`), the repository (`DSHTrueDelete`), and the workflow filename (`publish.yml`), leaving the environment empty. Afterwards delete any `NPM_TOKEN` secret — nothing reads it any more.

The workflow asks for an OIDC token (`id-token: write`) and upgrades the runner's npm to 11.5.1 or newer, because older npm cannot do trusted publishing and fails with a confusing E404/E401. npm then exchanges that token for short-lived credentials and attaches provenance. Tokens that bypass 2FA are being restricted for direct publishing; a release published that way only *stages*, producing the stub described under Troubleshooting.

### Documentation conventions

`README.md` is English and `README.zh.md` is Chinese, with **Chinese headings** in the Chinese file; both share one set of `<a id>` anchors so the two versions stay parallel. `tools/check-docs.mjs` enforces that, together with the manifest's `files`/`exports`/`icon` entries and the card metadata in `locale/`. The pair intentionally ships no `README.i18n.yaml`: that record is generated by the monorepo's `pnpm run verify-translation-pairing --write` and is meaningless outside it.

**Runtime invariant:** the plugin removes only projection-cache files that resolve inside `$DSH_HOME` and belong to session ids the Host confirmed deleted; session logs, live-session release, and the workspace registry are changed only through DSH's public `deleteSession`. It never removes shared stores, never rewrites `workspace.json`, and returns an error when the Host refuses instead of performing cleanup anyway.

</details>

<a id="license"></a>
## License

MIT — see [LICENSE](LICENSE).
