# SSH Explorer

<img src="logo.png" alt="SSH Explorer" width="96" align="right" />

A desktop SSH/SFTP file manager. The heavy lifting happens in a small **Go backend**
(SSH, SFTP, OpenSSH config parsing); the UI is **plain HTML/CSS/ES modules** with no
build step, no bundler, no framework. Electron is only the window.

```
┌──────────────────────────────┐        HTTP + token        ┌────────────────────────┐
│  Electron (electron/main.js) │ ─────────────────────────► │ Go backend (go/)       │
│  renderer/  (plain ES mods)  │ ◄───────────────────────── │ ssh, sftp, config      │
└──────────────────────────────┘                            └────────────────────────┘
```

## Features

- **Hosts come from your real `~/.ssh/config`** — `Host` blocks, `Include`, wildcards,
  `Match`, `%h/%n/%r/%p/%d` tokens, `ProxyJump`, `IdentityFile`.
- **Silent login** — ssh-agent first, then identity files; passphrases come from the
  saved connection, `SSH_EXPLORER_PASSPHRASE`, or the key's own agent. No TTY prompts.
- **Host keys** — `accept-new` by default: unknown keys are appended to `~/.ssh/known_hosts`,
  mismatched keys are a hard error. Configurable via `SSH_EXPLORER_HOST_KEY`.
- Browse, preview (text editor + images), upload (drag & drop, atomic temp-file rename),
  download, mkdir, rename, delete — all over SFTP with progress reporting.
- **Right-click menus** — on a row: open / view image / edit, download, rename, copy path
  or name, properties, delete; on a multi-selection: download or delete the batch;
  on empty space: new folder, new file, upload, refresh, select all.
- **Built-in text editor** — line numbers, cursor position, wrap toggle, `Ctrl/Cmd+S` to
  save, Tab inserts spaces, unsaved-changes guard. Binary and truncated files open
  read-only.
- **Properties dialog** — name, path, type, size, modified time, permissions.
- **Live connection state in the sidebar** — the host you are connected to gets a green
  dot on its avatar (amber and pulsing while it dials), plus a `connected` /
  `已连接` text equivalent for screen readers.
- Your own connections (`~/.ssh-explorer/hosts.json`, mode `0600`) live next to the
  config-derived ones, and win when aliases collide.
- **English and 简体中文 UI** — pick the language in the sidebar footer; the choice is
  remembered in `localStorage` and new sessions default to the browser language.
- **Light, dark or auto appearance** — the *Appearance* row in the sidebar footer picks
  light (the default), dark, or *auto*, which follows the OS `prefers-color-scheme`
  including while the app is running. Each side remembers its own last palette, so
  flipping light → dark → light returns you to the colours you were using.
- **Eight colour themes, four per side** — light: `daylight`, `paper`, `mint`,
  `lavender`; dark: `midnight`, `aurora`, `forest`, `sunset`. The swatches in the
  sidebar footer are grouped light-first and switch instantly; picking a palette from
  the other side switches the appearance with it.
- **Transparent logo** — the badge is keyed off the white page it was drawn on, so its
  rounded corners sit directly on the surface instead of in a white square. It swaps to a
  lightness-lifted twin on the dark side (see [Logo assets](#logo-assets)).
- **Two finishes, freely combinable with any theme** — *gradient* paints an animated
  aurora wash behind the translucent surfaces, *glass* turns the sidebar, top bar,
  status bar, menus and dialogs into frosted glass via `backdrop-filter`.
- Theming is pure CSS: every colour is a custom property on `:root`, so a theme is a
  ~20-line block under `html[data-theme="…"]` and the finishes only re-derive the
  surface tokens. `renderer/theme.js` only resolves light/dark/auto into `data-theme`,
  `data-appearance` and the `data-fx-*` flags, and persists the choice.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl/Cmd+N` | new connection |
| `Ctrl/Cmd+Shift+N` | new folder |
| `Ctrl/Cmd+U` | upload files |
| `F5` | refresh listing / hosts |
| `Ctrl/Cmd+A` | select all |
| `Ctrl/Cmd+E` | edit selected file |
| `Alt+Enter` | properties of the selected entry |
| `F2` | rename |
| `Delete` | delete selection |
| `Enter` | open (folder / file) |
| `Backspace` | parent directory |
| `↑` / `↓` | move selection |
| `Esc` | close menu or dialog |

## Requirements

- Node.js ≥ 18 (only for the helper scripts; CI uses 24)
- Go ≥ 1.22 (only to build the backend; CI uses 1.27)
- An Electron runtime to actually open the window (see below — this repo never downloads
  Chromium by itself)

## Run it

```bash
npm install --ignore-scripts     # skips Electron's Chromium download
npm start                        # builds the Go backend, then launches Electron
```

`npm start` looks for an Electron binary in this order: `$ELECTRON_BINARY`,
`node_modules/electron`, `node_modules/.bin/electron`, `/Applications/Electron.app`.
If none exists it prints instructions instead of downloading ~100 MB silently.

### Chromium-free package (`app.asar`)

The package that ships **without** any browser runtime:

```bash
npm run pack:asar
```

produces

```
dist/app.asar                     # main process + preload + renderer   (~175 KB)
dist/app.asar.unpacked/backend/   # native Go backend                    (~7 MB)
dist/README.txt
```

Run it against any existing Electron install:

```bash
electron dist/app.asar
```

The archive is just a file plus a native backend next to it, so it can also be dropped
into an existing Electron app's `resources/` folder. There is no installer toolchain:
no `.dmg`, `.exe` or `.AppImage` is produced, and `electron-builder` is not a
dependency, so `npm install --ignore-scripts` never pulls one in.

### Releases

Pushing a `v*` tag publishes that asar package to the repository's Releases page — one
zip per platform/arch, plus `SHA256SUMS.txt`:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

```
ssh-explorer-1.0.0-darwin-arm64.zip
ssh-explorer-1.0.0-darwin-amd64.zip
ssh-explorer-1.0.0-linux-amd64.zip
ssh-explorer-1.0.0-linux-arm64.zip
ssh-explorer-1.0.0-windows-amd64.zip
SHA256SUMS.txt
```

Each zip holds `app.asar`, `app.asar.unpacked/backend/` and `README.txt` at its root,
with the backend's executable bit intact, so unpacking next to any Electron runtime is
all that is needed. Re-running a tag replaces the assets rather than failing. Only the
`release` job has `contents: write`, and it uploads nothing but those archives.

## Browser-only development

No bundler, so the renderer can be served straight off disk:

```bash
npm run dev:backend
# open the printed http://127.0.0.1:7801/?token=...
```

The backend serves `renderer/` with `-static` and the UI reads `api`/`token` from the
query string when `window.sshExplorer` (the Electron preload bridge) is absent.

## Backend configuration

| Flag / env | Default | Meaning |
| --- | --- | --- |
| `-addr` | `127.0.0.1:0` | listen address (0 = random free port) |
| `-static` | – | serve this directory as the renderer (browser dev) |
| `-version` | `0.1.0` | print version and exit |
| `SSH_EXPLORER_TOKEN` | random | API token (required on every `/api/*` request) |
| `SSH_EXPLORER_SSH_DIR` | `~/.ssh` | where `config` / `known_hosts` live |
| `SSH_EXPLORER_DATA_DIR` | `~/.ssh-explorer` | app state (`hosts.json`) |
| `SSH_EXPLORER_HOST_KEY` | `accept-new` | `strict`, `accept-new`, `insecure` |
| `SSH_EXPLORER_PASSPHRASE` | – | fallback passphrase for encrypted keys |
| `SSH_EXPLORER_DIAL_TIMEOUT` | `15s` | TCP connect timeout |
| `SSH_EXPLORER_USER` | `$USER` | default user for hosts without `User` |

The first line on stdout is the handshake the Electron parent waits for:

```json
{"ready":true,"port":56293,"token":"…","version":"1.0.0","pid":22277,"home":"/Users/me"}
```

Authentication is a header comparison (`X-Auth-Token`, also accepted as `?token=`),
constant-time compared. Requests without it get `401`.

## HTTP API

All endpoints are `POST/GET` on `127.0.0.1`; `session` is the SFTP session id
(query param or `X-Session-Id` header).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | version, os/arch, paths, host-key mode |
| `GET` | `/api/hosts` | resolved config hosts + saved hosts + warnings |
| `POST` | `/api/hosts` | create/update a saved connection |
| `DELETE` | `/api/hosts?alias=` | remove a saved connection |
| `GET` | `/api/sessions` | live sessions |
| `POST` | `/api/connect` | dial `{alias}` (or an inline host object) |
| `POST` | `/api/disconnect` | close a session |
| `GET` | `/api/list?path=` | directory listing (dirs first, symlink targets resolved) |
| `GET` | `/api/stat?path=` | single entry |
| `GET` | `/api/read?path=&limit=` | text preview (8 MiB cap, binary detection) |
| `PUT` | `/api/write?path=` | replace file contents (raw body) |
| `GET` | `/api/download?path=` | raw download with `Content-Disposition` |
| `POST` | `/api/upload?path=&name=&overwrite=` | upload raw body via temp file + rename |
| `POST` | `/api/mkdir` | recursive mkdir |
| `POST` | `/api/rename` | rename within the same directory |
| `POST` | `/api/delete` | recursive delete, per-path failures in `207` responses |

## Layout

```
go/
  main.go        flags, env, startup handshake, graceful shutdown
  sshconfig.go   OpenSSH config parser + host resolution
  auth.go        ssh-agent / key chain, passphrases, host-key policy
  sessions.go    session manager, keepalive, ProxyJump, SFTP client
  hosts.go       ~/.ssh-explorer/hosts.json store
  api.go         HTTP server, every handler
  backend_test.go end-to-end test: real SSH+SFTP server, full API flow
electron/
  main.js        backend discovery/spawn, token, window, IPC
  preload.js     window.sshExplorer bridge (sandboxed, contextIsolation)
build/
  icon.png       1024px transparent app icon (window/dock icon, see main.js appIcon())
renderer/
  index.html     markup + strict CSP
  logo.png       128px transparent logo, true colours (light palettes)
  logo-dark.png  128px transparent logo, lightness-lifted (dark palettes)
  styles.css     theme tokens + 8 palettes + gradient/glass finishes, no framework
  api.js         fetch/XHR wrappers with progress
  i18n.js        English / 简体中文 dictionaries + static DOM translation
  theme.js       appearance (light/dark/auto) + palette + finish selection, persisted
  app.js         all UI behaviour
scripts/
  build-backend.mjs  cross-compile Go (no CGO)
  make-logo.mjs      derive the transparent logo variants from logo.png
  pack-asar.mjs      Chromium-free asar package
  start.mjs          find an Electron runtime and run the app
  dev-server.mjs     backend-only browser development
test/
  renderer.test.mjs  jsdom UI smoke test (fake backend, no browser)
```

### Logo assets

`logo.png` in the repo root is the master artwork: a rounded-square badge filled with
dark navy (`#13355e`) and teal (`#17a8a8`), carrying white line art, drawn on a white
page. `scripts/make-logo.mjs` derives everything that ships from it (needs ImageMagick,
i.e. `brew install imagemagick`):

```bash
node scripts/make-logo.mjs
```

It removes the page by **flooding in from the border** over near-white pixels, then
feathers the one-pixel anti-aliased ring where the badge meets the page and un-blends
those edge pixels so no pale halo survives. Flooding instead of keying on "how close to
white is this pixel" is what keeps the badge's own white line art: it is enclosed by
artwork, so the fill can never reach it, whereas a plain distance key punches it out
into holes.

Because the badge is a *dark* mark designed for paper, it also writes a lightness-lifted
twin (`L' = L^0.45` in HSL, i.e. hue and saturation preserved). On the midnight surface
the true navy fill is only 1.5:1 against the background, the lifted twin 4.4:1, while the
white line art still keeps 4.3:1 against the lifted fill. `styles.css` swaps the twin in
with `content: url()` on `html[data-appearance="light"]` (all four light palettes), and
`build/icon.png` uses the lifted palette since the dock/taskbar can be either colour.

The padding around the badge is a fraction of its own width rather than a pixel count,
so a differently sized master keeps the same breathing room. The master is never resized
and is deliberately **not** packed into `app.asar`; the two 128px renderer copies are
retina-sized for the 30/56px slots, and all three derivatives together stay under 60 KB.

## Tests

```bash
npm run test            # Go: go test + go vet
npm run test:renderer   # renderer: jsdom smoke test, no browser needed
npm run test:all        # both
```

`go/backend_test.go` spins up an in-process SSH server with a generated host key and an
SFTP subsystem, then exercises the whole HTTP API: auth rejection, config parsing,
connect/login, listing, mkdir, write, read, download, upload (+ conflict), rename,
recursive delete, saved hosts, disconnect.

`test/renderer.test.mjs` loads the real `renderer/index.html` + `app.js` in jsdom
against an in-memory fake backend and drives the UI: connect, listing, editor (gutter,
dirty state, Tab, `Ctrl+S`, unsaved-changes guard with nested modals), row/folder/
multi-select/background context menus, properties, keyboard shortcuts, English/Chinese
switching, appearance/palette/finish selection (light by default, per-side palette
memory, `auto` following a faked `prefers-color-scheme` live, migration from the old
`sshx.theme` key, attributes on `<html>` + `localStorage` persistence), the
connected-host indicator, and that the logo/icon assets are wired up, transparent
(alpha channel) and correctly sized. It needs `npm install --ignore-scripts`
once (jsdom only — no Chromium).

## CI

`.github/workflows/build.yml`

- `test` — gofmt, `go vet`, `go test -race`, JS syntax check, package.json validation,
  and the jsdom renderer smoke test.
- `package-asar` — matrix (`darwin/arm64`, `darwin/amd64`, `linux/amd64`, `linux/arm64`,
  `windows/amd64`), all on `ubuntu-latest`: cross-compiles the backend, builds
  `app.asar`, uploads the Chromium-free artifact. No Electron download and no macOS
  runner involved — the asar is just an archive and Go cross-compiles every target.
- `release` — tags only (`refs/tags/v*`), after `package-asar`: checks the tag out (the
  `gh` CLI shells out to git to resolve the repo and the tag, so a bare job fails with
  `failed to run git: fatal: not a git repository`), zips the five artifacts and creates
  (or updates) the GitHub release. This is the only job with write permission.

Builds on `main` stop after `package-asar` — the asar archives are attached to
workflow runs, and only a tag turns them into a public release.

> Runner labels worth knowing, since they get retired: the macOS images are `macos-15`
> / `macos-latest` (arm64) and `macos-15-intel` (x64); `macos-14` now resolves to a
> configuration that cannot be provisioned (`The configuration
> 'macos-14-arm64-us-default' is not supported`). The workflow needs no macOS runner at
> all, but the check in `test/renderer.test.mjs` keeps retired labels out.

An existing tag can be re-released without moving it — the workflow is also
`workflow_dispatch`, and `github.ref` is then still the tag, so the release job runs:

```bash
gh workflow run build.yml --ref v1.0.0
```

## Security notes

- The backend binds to loopback only and requires the token on every request.
- The token is generated in the Electron main process, passed to the child via the
  environment, and never appears on a command line.
- Keys never leave your machine; nothing is uploaded anywhere.
- Renderer runs sandboxed with `contextIsolation`, no `nodeIntegration`, strict CSP,
  and navigation/external links are intercepted.
- `hosts.json` and uploaded temp files are created with `0600`.
