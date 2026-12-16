---
description: "A DSH plugin that really deletes an archived session: the sidebar's … menu gains a Delete local files… action that lists exactly what will be removed, asks once, and then deletes the transcript, projection cache, and subagent sessions — clearing the registry and live-session state so the row leaves the sidebar too."
---

# dsh-true-delete

English | [中文](README.zh.md)

DSH can archive a session, rename it, and restore it — but nothing ever removes it. Archived sessions keep their files on disk indefinitely. This plugin adds the missing action and finishes the whole job, so a deleted session does not come back as a ghost row.

Plugin 0.3.0 requires DSH `^0.3.0-rc.3`, is tested offline against the installed 0.3.0-rc.3 build, and covers later 0.3.x releases. If the profile still has the old 0.2.1 after a DSH upgrade, the Host refuses to load it with `incompatible-version`; switch to this version (see [Install](#install)).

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
- every subagent session the parent owns — those never appear in the sidebar, so the parent is their only way back.

Removing files is only half of it. DSH builds the session list from stored logs **and** from live in-memory sessions, so deleting files alone leaves a row you cannot open and cannot get rid of. The plugin also clears the id from the workspace registry (archive set, pin set, and workspace membership), releases the live session object, and asks the page to re-pull the list — the row disappears.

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
3. Read the dialog. It lists every path with its size and says how many subagent sessions are included. Nothing has been touched yet.
4. Press **Delete permanently**. The files go, the registry is cleaned, and a toast reports how many files and how much data were removed.
5. The row leaves the sidebar as the page re-pulls the list.

Cancel at any point and nothing happens — the dialog is read-only until you confirm.

<a id="what-gets-deleted"></a>
## What gets deleted

| Target | Path | Notes |
|---|---|---|
| Session transcript | `<DSH_HOME>/sessions/<encoded-cwd>/<sessionId>/` | The whole directory: every `session[.vN].jsonl.zstd` generation plus `*.tmp` crash leftovers |
| Projection cache | `<DSH_HOME>/storages/session_projcache/sessions/<sessionId>.json` | Derived title, statistics, todos, and plan; a damaged record's `.bak.*` siblings go too |
| Subagent sessions | Both rows above, for each `childId` in the parent's `subagentCatalog` | Subagent sessions have no sidebar entry of their own |

`<DSH_HOME>` is `%USERPROFILE%\.dsh` unless the `DSH_HOME` environment variable says otherwise.

After the files are gone the plugin finishes four cleanup steps: it clears the id from the workspace registry, releases the live session object, drops the projection-cache records for the root and every collected subagent session, and waits a quarter second to re-check the same paths once. Releasing a live object triggers a final flush, so cache records are dropped **after** that release; the sweep catches log directories that may have been written back.

<a id="safety"></a>
## Safety

- **Archived sessions only.** An unarchived id is refused, and so is a session that is still running work: the dialog names the activity it saw and asks you to stop it first. Archiving already stops a session's work, so an archived row is normally inactive.
- **Nothing shared is ever touched.** Attachments are content-addressed and deduplicated across sessions, the request-image cache is shared, and other sessions are none of this plugin's business — including the legacy `session_projcache.json`, which belongs to an older layout.
- **Deletes are scoped and exact.** Every path is resolved and verified to sit inside `$DSH_HOME`, ids are matched exactly rather than fuzzily, and the plugin refuses a malformed id outright.
- **Only your own machine can call it.** All three Host routes explicitly declare WebServer's `auth: 'required'`, so DSH 0.3.0's WebServer / Connection check credentials and request sources before entering the handler. The plugin's own fence additionally requires a loopback `Host`, refuses cross-site requests, requires a matching `Origin`, and accepts writes only from a loopback origin; it no longer calls the removed `connection.requestRejection`.
- **Repeating it is harmless.** Deleting an already-deleted session reports “no local files belong to this session” and still clears any leftover registry references.

<a id="troubleshooting"></a>
## Troubleshooting

**“declares no dsh.bundle” while installing by name.** The registry currently resolves the name to a placeholder instead of the real package — this happens while a release waits in npm's staged area, where the name points at a 364-byte stub with no `dsh` field. Install from the git repository or a local folder instead; to clear the entry, release it with `npx npm@11 stage list` plus `npx npm@11 stage approve <id>`, or drop it with `stage reject <id>` and publish again. Note that a failed install by name also removes whatever installation was already there, so reinstall afterwards. Staging only affects a release published with a 2FA-bypassing token — the workflow now publishes through Trusted Publishing and goes straight to the registry.

**The menu row is missing.** Check that `dsh-true-delete` is listed in `dsh.profile.bundles` (run the `enable-bundle.mjs` command again), then restart DSH. The row only appears on archived rows.

**The row is still there after deleting.** A version older than 0.2.0 cleaned files but not the live session object. Another case is a runtime whose version route no longer lists the `live-release` capability: files and registry references were removed, but the current runtime has no release entry the plugin can use, so restart DSH to clear the row. 0.3.0-rc.3 still keeps that entry, so this degraded path is not expected there.

**“still has running work”.** Something is genuinely running for that session — a turn, a subagent, a job, or a schedule. Wait for it to finish, or use DSH's own stop button, then delete.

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
lib/index.js     Host half: three loopback routes, file planning and deletion, cleanup
lib/client.js    Browser half: the menu row and the confirmation dialog (hand-written bundle)
cordis.patch.yml Bundle mount declaration (mounts the Host entry)
scripts/         enable-bundle.mjs (select the bundle in a profile)
locale/          Card title and description for the plugin manager
test/            Offline suites for both halves
tools/           asar reader for inspecting a DSH installation, doc/manifest checker
```

`package.json` declares both halves the Harness way: `dsh.bundle.patch` mounts the Host entry, `dsh.client.platform: 'web'` makes `exports['./client']` a browser module the module system serves and loads like any shipped plugin, and `locale/*.json` plus `icon` supply the plugin-manager card. DSH's compatibility check reads `engines.dsh` (`^0.3.0-rc.3`); `peerDependencies['@deepseek-ai/dsh']` mirrors the same range for npm tooling. The browser module id must equal the package name, because the loader normalizes `<id>/client` back to the bare id; on 0.3.0 the primitives are imported from `@deepseek-ai/dsh-client-ui-primitives/client`.

### Host routes and the trust fence

| Route | Purpose |
|---|---|
| `GET /dsh-true-delete/version` | Self-report: which generation of the Host file, and which capabilities, the running process loaded |
| `GET /dsh-true-delete/status?sessionId=…` | Read-only plan: targets, sizes, archive state, activity |
| `POST /dsh-true-delete/delete` | The deletion and every cleanup step |

Every route is registered with `auth: 'required'`. On 0.3.0 the WebServer admits credentials before the handler, and Connection still checks request sources; with no admission decision the request never reaches the plugin. The plugin's own fail-closed fence then requires a well-formed loopback `Host`, no `Sec-Fetch-Site: cross-site`, an `Origin` matching the authority when present, and loopback-only writes. The removed `connection.requestRejection` is not called. Paths additionally pass `underHome()` and a session-id allow-list.

### Why the row would otherwise survive

`dsh-session-query`'s `listSessions` returns persisted records **unioned** with `ctx.sessions.list()`, and a session archived while open stays in that store. Removal is exposed only to the owner of `enter()`'s disposer; 0.3.0 gives third parties no public way to obtain the `AgentHandle`, and `sessions.liveEntryFor` / `sessions.detachEntered` are now marked `private`. The 0.3.0-rc.3 build still retains those runtime members, so the plugin feature-detects and calls them, taking the normal `session/disposed` teardown path; if they are absent or throw, it degrades safely. The registry exposes `list()`, not a `workspaces` accessor; detaching from a workspace that does not contain the id is an idempotent no-op, so the cleanup walks every workspace.

The projection cache is in the same position: 0.3.0's `sessionProjectionCache` exposes no public per-record delete method, and the existing storage domain cannot be `open()`ed again. The plugin feature-detects the runtime's remaining `sessionProjectionCache.table.delete` and deletes root and child records in queue order **after** releasing live sessions, so the service's own closing flush cannot put a record back. These two calls depend on the runtime shape of 0.3.0-rc.3, not a stable public contract: `version` lists `live-release` / `cache-drop` only when detection succeeds, and the delete response reports `released` and `cacheDropped`. If a later 0.3.x removes these members, files and the public registry cleanup still complete; restart DSH to clear any remaining in-memory row.

### Tests

Both halves are verified offline; neither suite needs DSH running.

```bat
npm test                          :: docs + host + client, all offline
node tools/check-docs.mjs         :: bilingual anchors, Chinese headings, manifest, icon, card metadata
node test\host.test.mjs           :: KEEP=1 keeps the temporary DSH_HOME for inspection
node test\client.test.mjs         :: reads the real primitives build out of app.asar
```

The Host suite drives `lib/index.js` in a fake cordis context over a fake `$DSH_HOME`: `auth: 'required'` on all three routes, the fence, the 0.3.0 cache-record shape, the plan (two levels of subagents, a bad `childId`, a `.bak` sibling, another session, shared attachments), refusal for unarchived and active sessions, the deletion, registry cleanup, releasing before dropping cache records, the sweep catching a simulated write-behind, an idempotent re-read, the version route, and graceful degradation when private runtime members are absent. The Client suite evaluates the browser bundle against a fake `window.__ModuleLoader__`, asserts every `require` is a platform seed and every `primitives.X` exists in the installed 0.3.0 client build, then renders both registrations and checks the request URL keeps its query string.

### Publishing

Releases use npm's **Trusted Publishing** (OIDC): there is no token and no repository secret anywhere in the pipeline. `npm publish` runs the three suites first through `prepublishOnly`, and the release itself runs from `.github/workflows/publish.yml` on a `v*` tag or by manual dispatch.

One-time setup on npmjs.com: open `dsh-true-delete` → **Settings → Trusted Publisher**, choose **GitHub Actions**, and fill in the repository owner (`YIYuNCU`), the repository (`DSHTrueDelete`), and the workflow filename (`publish.yml`), leaving the environment empty. Afterwards delete any `NPM_TOKEN` secret — nothing reads it any more.

The workflow asks for an OIDC token (`id-token: write`) and upgrades the runner's npm to 11.5.1 or newer, because older npm cannot do trusted publishing and fails with a confusing E404/E401. npm then exchanges that token for short-lived credentials and attaches provenance. Tokens that bypass 2FA are being restricted for direct publishing; a release published that way only *stages*, producing the stub described under Troubleshooting.

### Documentation conventions

`README.md` is English and `README.zh.md` is Chinese, with **Chinese headings** in the Chinese file; both share one set of `<a id>` anchors so the two versions stay parallel. `tools/check-docs.mjs` enforces that, together with the manifest's `files`/`exports`/`icon` entries and the card metadata in `locale/`. The pair intentionally ships no `README.i18n.yaml`: that record is generated by the monorepo's `pnpm run verify-translation-pairing --write` and is meaningless outside it.

**Runtime invariant:** the plugin deletes only paths that resolve inside `$DSH_HOME` and match a session-scoped name derived from the requested id; it never removes shared stores, never edits the workspace registry through the file, and reports a degraded step in the response rather than failing the whole deletion.

</details>

<a id="license"></a>
## License

MIT — see [LICENSE](LICENSE).
