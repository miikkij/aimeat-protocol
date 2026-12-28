# AIMEAT Personal Node — Desktop App

A [Tauri](https://tauri.app) desktop application that does what only a program on the person's own machine
can do. Two things, in this order:

1. **The Your AI tools page ([src/index.html](src/index.html)).** Which AI tools on this computer are attached to the
   person's AIMEAT. Named personal, work and local environments keep addresses separate. The app checks
   the selected address before adding it, preserves other connections, and removes only the selected
   name and address. A guided first read follows the tool's own sign-in. Without Desktop this means installing Node.js and
   running `npx aimeat connect` in a terminal, which is where a non-technical person stops. This screen works
   whether their AIMEAT is aimeat.io or a server of their own, so the app is useful before anyone decides to
   run anything. The work is in [src-tauri/src/connectors.rs](src-tauri/src/connectors.rs), which reads and
   edits each tool's own config file; nothing it writes holds a secret, because the node authenticates MCP
   over OAuth 2.1 with dynamic client registration.
2. **The server page ([src/server.html](src/server.html)).** Run an AIMEAT of their own on this computer
   without a terminal: start and stop it, choose the AI that runs on this computer (LM Studio, Ollama or an
   address of their own), change its settings and read its log. An AI on this computer is optional: the page
   says what a local model costs the computer. On Windows the **Local AI** switch starts Ollama (or LM Studio, when
   Ollama is not installed) and stops both with the models they hold in memory. Desktop starts them only on that
   press. On macOS and Linux **No AI on this computer** switches the signed-in account's local providers off and
   keeps their settings. Starting, ready, stopping and failed are
   separate states. A saved port stays pending until restart. The server answers this
   computer only, unless the person also allows other devices on the local network: then anyone on that network
   can see what is public in it without signing in and make an account of their own. Data is stored in **persistent SQLite**;
   the backup and restore controls include its configuration, private keys and stored files.

Above the tools on that first page is one field, **What do you need?** ([src/need.js](src/need.js)). The words open
the search for data and content that others offer, on the page of the AIMEAT on this computer, in the browser.
**Share a folder** opens the system's folder dialog and then the page where the person gives the licence and
chooses who finds it. A press starts that AIMEAT when it is not running, and the page opens when it is ready.
The folder stays where it is: the app writes one note, `<data folder>/shared-folders/<id>.json`, with the
place and the time ([src-tauri/src/shared_folders.rs](src-tauri/src/shared_folders.rs)), and gives that
directory to the server in `AIMEAT_SHARED_FOLDERS_DIR`. The server decides which folders can be shared, reads
the files when somebody downloads one, and removes the note when the share ends.

What Desktop is for: working privately on one's own computer, keeping a copy of an online AIMEAT, and
joining other AIMEATs (Jouni, 2026-12-23). The front page opens with these three, which a person can
hide. Joining an AIMEAT on the internet needs no address of its own: this computer opens the connection,
and the person allows it once in the browser. The copy is made on its own page ([src/copy.html](src/copy.html)): the person
approves this computer once in the browser, and one press then makes, checks and keeps a copy.

A menu that stays in view ([src/nav.js](src/nav.js)) leads from every page to the AI tools, the server
page (with its state and its sections), the Status page, the guide and the Experience Center. The
Status page ([src/status.html](src/status.html)) checks this computer when it opens and holds Desktop's
own settings. The guide ([src/guide.html](src/guide.html)) says what AIMEAT is for, how to begin, what
happens where, and what the words mean, with figures. A question mark beside a heading or a setting
opens the same text in a dialog. Every text is written once, in
[src/help-strings.js](src/help-strings.js).

### AI tools and a localhost address

The local server names itself `http://localhost:<port>`, and an AI tool refuses to sign in when that
name differs from the address it was given. So the address check changes `127.0.0.1` to `localhost`
and refuses an address the server does not use for itself, such as this computer's address in the home
network. Sign-in was tried to the end on 2026-12-23 with Claude Code 2.1.353 and Codex 0.177.4. Cursor
and VS Code are supported by their own documentation and were not tried.

### Claude Desktop and an AIMEAT on this computer

Claude Desktop's Code tab reads Claude Code's settings. Its ordinary chat takes a remote address only through
Anthropic's servers, which cannot reach this computer, and its settings file `claude_desktop_config.json` takes
only programs: with a `url` in it, Claude Desktop drops every server in the file. So the Connect button
([src-tauri/src/claude_desktop.rs](src-tauri/src/claude_desktop.rs)) writes an entry that starts the connector
shipped in this app, with the Node shipped in this app:

1. It runs `aimeat connect add --events json --agent claude-desktop`, opens the approval page in the browser and
   waits for the answer (ten minutes at most). The username is filled in when this app's own AIMEAT is at the
   address and has one account.
2. It writes one entry, `<node> <server>/dist/src/index.js connect serve`, and leaves the rest of the file as it
   was, with a backup beside it at the first change. Nothing secret is in the entry.
3. The person quits Claude Desktop completely and opens it again.

The key is in `~/.aimeat-desktop/claude/<host-port>/home-<account>`, beside a copy of Node. One address has one
account: connecting as another one removes the key of the first, after the new one works. The folder is not in AppData,
because Windows can give a packaged Claude Desktop a private view of AppData. Node is copied, because Windows locks
a program while it runs and Claude Desktop would then stop this app's updates; the copy follows at the next start
after an update. Removing the connection deletes the entry and that folder, and the last one also the copy of Node.
A key that no entry in Claude Desktop's settings names, and what a still running Claude Desktop holds or makes
again, goes at the next start of this app. The agent
`claude-desktop` stays in the account until the person deletes it there.

A Linux AppImage and a macOS app opened from its download run from a folder that changes at each start. The row
then shows the two commands from before. Tried on 2026-12-24 on Windows with Claude Desktop 19.56994: it started
the entry, wrote a memory record and read it back, and the entry was removed while it ran. macOS and Linux were not
tried.

> Everything else a person does with their AIMEAT happens in its own web pages, which the server page opens
> in the browser (`http://localhost:41050/v1/portal`). The app does not copy them. Until 2026-09-29 it did:
> a home screen of prompt cards, a chat and a local agent runner, plus a local CrewAI path that needed git,
> uv, Ollama and an npm command on the person's machine. All of it was removed on that date, by decision,
> because it again required the terminal that the Your AI tools page makes unnecessary, and duplicated pages that already exist.

---

## How it works

### Desktop controls

**Desktop settings and troubleshooting**, on the Status page, contains the local check,
report preview and startup preferences. The check reads local runtime and connection status and
checks the loopback model-list endpoints of LM Studio and Ollama. It changes no configuration and
does not send a report. The support report contains only versions, status codes and counts; inspect
it before copying it. Logs, credentials, account names, file paths and server addresses are excluded.

Closing the window still quits Desktop by default. **Keep Desktop running when I close the window**
leaves the running local AIMEAT available; reopen the window from the tray icon. **Quit Desktop**,
in the page or tray menu, drains the local server and exits. Starting Desktop at login and starting
the local AIMEAT when Desktop opens are separate, opt-in settings. On Windows login startup belongs
to the current Windows account. Isolated review profiles cannot change the computer's login startup.
Launching Desktop twice opens its existing window. Different isolated profiles remain separate.

### Backups

New backups are password-encrypted `.zip.age` files. Choose a password of at least 12 characters;
Desktop does not save it and cannot recover it. Encryption streams directly into the chosen file
without a temporary plaintext ZIP. Keep the password separately from the backup. A new backup
requires the local server to be stopped so that SQLite and stored files form one consistent copy.

Restore also accepts earlier unencrypted `.zip` backups. An encrypted backup must first be unlocked
for inspection; replacing local data still requires a separate confirmation. Desktop authenticates
the encrypted contents before replacement, preserves this computer's Desktop startup preferences,
and retains the previous data in a local, unencrypted recovery folder. That recovery folder is
restricted to the current OS account where the platform supports it.

A restore brings back the data, the keys, and the mail, AI and sign-in settings. What belongs to one
computer stays as it is on the computer that restores: the port and the address the server listens on,
the paths of programs and folders, the proxy, the options of Node.js, and the shared folders. The
restore report names each setting and each folder it left out.

Backup reminders appear on the local AIMEAT page after 7 days by default, with 30-day and off options.
They do not stop the server or create backups automatically. Before the first successful backup,
the page reminds you to make one.

### Identifier and federation

Every new install gets a random identifier (`AIMEAT_NODE_ID`, `aimeat-` and 12 characters). Account names
end with it, so it can change only while the server is stopped and no account exists; the settings say
which of these is in the way. An install made by version 0.9.0 or earlier has `aimeat-local-001-dev`, unless
its person changed it.

**Federation** on the local AIMEAT page has two buttons, and both open the Federation page of the server's
own admin pages. *Join an AIMEAT on the internet* opens its form for joining as a home computer
(`?join=home`): the server signs a request with its own key, the person allows it on the other AIMEAT, and
the server then keeps a WebSocket open to it (`aimeat/src/services/home-link/`). The join, its state and
leaving are on that page, so the app keeps nothing of them. *Open the Federation page* is for a server that
joins a network of servers: the others have to reach it at an https address of its own, set as
`AIMEAT_BASE_URL` in the `.env`, and the app does not set up such an address.

The packaged app is fully self-contained — the end user installs **one** installer with **no prerequisites**
(no Node.js, no build tools). Three things are bundled together:

```
AIMEAT Personal Node.exe        ← Tauri app (Rust control panel + webview GUI)
node.exe                        ← Node.js runtime (Tauri sidecar)
resources/server/               ← the built AIMEAT server
  ├─ dist/                      ← compiled server (incl. public/, locales/, static/)
  ├─ node_modules/              ← production deps incl. native better-sqlite3
  └─ package.json
```

When you click **Start Node**, the Rust layer ([src-tauri/src/node_manager.rs](src-tauri/src/node_manager.rs))
spawns:

```
node.exe --env-file <appdata>\.env --import <file-url-of-desktop-parent.mjs> resources\server\dist\src\index.js start
```

with the working directory set to a **writable app-data folder**. All user state lives there, never in
`Program Files`:

| Path | Contents |
|------|----------|
| `%APPDATA%\com.overscale.aimeat-desktop\.env` | Node config (created on first run) |
| `%APPDATA%\com.overscale.aimeat-desktop\data\aimeat.db` | **Persistent SQLite database** |
| `%APPDATA%\com.overscale.aimeat-desktop\aimeat-node.log` | Server stdout/stderr |

Storage is fixed to `AIMEAT_STORAGE=sqlite` — see [config.ts](../aimeat/src/config.ts) for the underlying env
contract. To **back up** your node, stop it and choose **Create backup**. The backup includes private keys
and is encrypted with your password (see Backups above). A `.zip` made by an earlier version is not
encrypted; keep it private. Desktop checks every archived file against its manifest before
restoring. Restore requires a separate confirmation and retains the previous complete data directory
at the recovery path shown afterwards. External database paths and linked files are refused because a
copy of this folder would not contain all of their data.

Desktop's parent adapter asks the existing core shutdown handler to drain before exit. The app waits
for its own child's listening proof and readiness endpoint before enabling local sign-in and browser
actions. The updater verifies the download, stops the node, installs, then offers a restart on platforms
that need one. These behaviors are implemented in Desktop; the bundled core source is unchanged.

---

## Building / packaging (developers)

Run `pnpm test` here for the Desktop UI and child-process behavior, then `cargo test` in `src-tauri`.
After staging, set `AIMEAT_DESKTOP_SMOKE_PORT` to the session's claimed port and run `pnpm test:runtime`.
This opt-in test starts the actual staged server, creates an isolated account and memory, backs them up,
changes them, restores them and signs in after restart to read the original memory. It never uses the
person's app-data folder. Desktop Check runs this on Windows; release builds run it on each target OS.

For a Windows review build, use a separate Tauri identifier ending in `.review` with
`pnpm tauri build --debug --no-bundle --config <review-config.json>`, then run
`scripts/review-desktop.ps1 -Port <claimed-port>`. The launcher uses separate node data and AI-tool
settings under `src-tauri/target/desktop-review`; the review identifier also separates webview storage.

### Prerequisites (build machine only — not the end user)

- **Rust** toolchain. Either works:
  - **MSVC** (Tauri's recommended Windows setup): `rustup` + Visual Studio C++ Build Tools, or
  - **GNU** (`x86_64-pc-windows-gnu`, e.g. via Chocolatey `rust`): also needs **mingw-w64** (`gcc` + `windres`)
    **on `PATH`** — Tauri's resource step shells out to `windres`, which uses `gcc` as its preprocessor. If
    `windres`/`gcc` aren't on `PATH` you'll see `windres: preprocessing failed`.
- **Node.js 24+** and **pnpm**.
- The Tauri CLI is already a dev dependency of this folder (`pnpm install` here installs it).

> **Without administrator rights**, the GNU path is the one that works, and it is what this app was built
> with on 2026-09-18. The MSVC route needs the Visual Studio Build Tools installer, which needs elevation.
> The GNU route is three user-level steps, no elevation anywhere:
>
> ```powershell
> # 1. A portable mingw-w64 (WinLibs, ~260 MB zip); check its published SHA-256 before unpacking.
> #    Unpack it under %LOCALAPPDATA%\aimeat-tools, so mingw64\bin holds gcc.exe, ld.exe and windres.exe.
> # 2. rustup toolchain install stable-x86_64-pc-windows-gnu   # rustup is user-level already
> # 3. cd aimeat-desktop\src-tauri; rustup override set stable-x86_64-pc-windows-gnu
> $env:PATH = "$env:LOCALAPPDATA\aimeat-tools\mingw64\bin;$env:PATH"
> cargo test     # ~26 s once the dependencies are compiled (measured 2026-09-18)
> ```
>
> The host toolchain has to be the GNU one, not just the target: build scripts compile for the host, so
> `cargo test --target x86_64-pc-windows-gnu` on an MSVC host still asks for `link.exe` and stops.
> The installers that ship are built by CI with MSVC; this is for working on the app.

**`cargo build` needs these staged even when you are not making an installer**, because tauri-build
validates them while cargo compiles: the Node sidecar (`node scripts/stage-node.mjs`), a `resources/server`
and `resources/licenses` that are not empty (one placeholder file in each is enough, and `pnpm stage`
empties both before writing the real thing), and on Windows only `WebView2Loader.dll`
(`node scripts/stage-webview2.mjs`), which only [tauri.windows.conf.json](src-tauri/tauri.windows.conf.json)
names as a resource. [.github/workflows/desktop-check.yml](../.github/workflows/desktop-check.yml) does
exactly this on every push that touches this folder, on Windows, Linux and macOS, which is what keeps the
app from drifting away from the server again and compiles each platform's own code.

**Per-platform configuration** is merged by Tauri over tauri.conf.json: `tauri.windows.conf.json` (NSIS and
MSI, and the WebView2 loader), `tauri.macos.conf.json` (app and dmg, signed ad hoc, macOS 11 and later) and
`tauri.linux.conf.json` (deb and AppImage). A list in a platform file replaces the base list rather than
adding to it, which is why the Windows file repeats the two resource folders.

> `pnpm stage` stages the Node sidecar under **both** Windows triples (`-gnu` and `-msvc`) because the Tauri
> compiler and the Tauri CLI bundler can each resolve a different one. Whichever your toolchain uses, it's covered.

### Produce an installer

```bash
cd aimeat-desktop
pnpm install            # first time only (installs the Tauri CLI)
pnpm package            # = pnpm stage && tauri build && node scripts/report-bundles.mjs
```

Each platform builds its own installer on its own machine: Windows gives NSIS and MSI, macOS an app and
a dmg, Linux a deb and an AppImage. CI builds all three on their own runners
([.github/workflows/release-desktop.yml](../.github/workflows/release-desktop.yml)).

`pnpm stage` runs four scripts:

- [scripts/stage-node.mjs](scripts/stage-node.mjs) — copies this machine's Node binary into
  `src-tauri/binaries/` as the Tauri sidecar, named for the platform triple (on Windows
  `node-x86_64-pc-windows-msvc.exe`). Using the host's Node guarantees its ABI matches the staged native
  `better-sqlite3`.
- [scripts/stage-webview2.mjs](scripts/stage-webview2.mjs) — on Windows, stages `WebView2Loader.dll`.
- [scripts/stage-server.mjs](scripts/stage-server.mjs) — runs `pnpm build` in `../aimeat`, copies `dist/` into
  `src-tauri/resources/server/`, and does a **production-only** dependency install there, with the server's
  install lifecycle scripts removed, so the native SQLite binary is present.
- [scripts/stage-licenses.mjs](scripts/stage-licenses.mjs) — copies the licence texts the installer must
  include (AIMEAT's licence, the server's third-party notices, the licence of the Node runtime being
  shipped, and on Windows a WebView2 notice) into `src-tauri/resources/licenses/`. It also generates
  Rust dependency notices from `cargo metadata --locked`, retaining the packages' original notices
  and explicitly selecting licence alternatives. Missing upstream terms are retrieved from pinned
  revisions and cached under `src-tauri/target/rust-license-cache`.

After `tauri build`, [scripts/report-bundles.mjs](scripts/report-bundles.mjs) lists what was built. On
Windows the installers are written to:

```
src-tauri/target/release/bundle/nsis/    *-setup.exe   (recommended)
src-tauri/target/release/bundle/msi/     *.msi
```

### Develop the GUI

```bash
cd aimeat-desktop
pnpm dev          # = pnpm stage && tauri dev  (stages the sidecar + server, then runs)
```

`tauri.conf.json` declares the Node sidecar and server resources unconditionally, so `tauri dev` needs them
present — hence `pnpm dev` stages first. For **fast GUI iteration** (editing `src/index.html` only), stage once
then re-run the dev binary directly:

```bash
pnpm stage        # once
pnpm tauri dev    # repeat — skips re-staging
```

The Rust layer still contains a **dev fallback**: if the bundled server resource is absent it runs
`../aimeat/dist` with `node` from your `PATH`. Either way, runtime state (`.env`, SQLite DB, logs) is written to
the app-data folder. To iterate on the **server** itself, run it the normal way (`cd ../aimeat && pnpm dev`).

---

## Project layout

| Path | Purpose |
|------|---------|
| [src/index.html](src/index.html) | The Your AI tools page: which AI tools on this computer are attached, and the two verbs |
| [src/server.html](src/server.html) | The server page: run an AIMEAT on this computer, its AI, its settings and its log |
| [src/status.html](src/status.html) | The Status page: the check of this computer, Desktop's settings, and the way to the Experience Center |
| [src/nav.js](src/nav.js) | The menu in the header of every page, and links that open in the browser |
| [src/guide.html](src/guide.html) | The guide; [src/help.js](src/help.js) draws it, the start of the front page and the question marks from [src/help-strings.js](src/help-strings.js) |
| [src/img/pallerot.webp](src/img/pallerot.webp) | The picture of the AIMEAT figures, © Jouni Miikki. AI made it, and the page says so |
| [src/house.css](src/house.css) | The look the pages share, the AIMEAT theme Selkeä: faces, colours and shapes, as literal values that `test/look.test.cjs` compares with the theme |
| [src/fonts/](src/fonts/) | The three design-language faces, self-hosted (SIL OFL, see `fonts/LICENSE.md`); nothing here fetches a font |
| [src-tauri/src/main.rs](src-tauri/src/main.rs) | Tauri entry point + command registration |
| [src-tauri/src/connectors.rs](src-tauri/src/connectors.rs) | Detect the AI tools on this machine; attach and detach by editing their config files |
| [src-tauri/src/node_manager.rs](src-tauri/src/node_manager.rs) | Start/stop/status, path resolution, `.env` management, log tailing |
| [src-tauri/src/ai_connector.rs](src-tauri/src/ai_connector.rs) | Auto-detect local AI services (LM Studio, Ollama) |
| [src-tauri/src/local_ai_server.rs](src-tauri/src/local_ai_server.rs) | The local AI switch: start and stop Ollama or LM Studio (Windows) |
| [src-tauri/src/tray.rs](src-tauri/src/tray.rs) | System tray icon, menu, tooltip |
| [src-tauri/src/opener.rs](src-tauri/src/opener.rs) | Opens an address in the person's browser |
| [src-tauri/src/updater.rs](src-tauri/src/updater.rs) | The in-app update check against the `desktop-latest` release |
| [src-tauri/src/webview_policy.rs](src-tauri/src/webview_policy.rs) | Tests that hold the webview's content security policy against the pages it governs |
| [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json) | Tauri config — sidecar (`externalBin`), bundled `resources`, window; the `tauri.<platform>.conf.json` files beside it are merged over it |
| `scripts/` | `stage-node.mjs`, `stage-webview2.mjs`, `stage-server.mjs`, `stage-licenses.mjs` (run by `pnpm stage`) and `report-bundles.mjs` (run by `pnpm package`) |

---

## Known limitations (this pass)

- **Windows, Apple-silicon Macs and Linux, built on their own runners** (native `better-sqlite3` and the
  Node sidecar cannot be cross-compiled). Intel Macs are not built: GitHub's macOS runners are Apple
  silicon, and a universal build would need a universal sidecar and the native module twice. The macOS and
  Linux builds are proven to build and bundle in CI; nobody has yet run them on a real Mac or Linux desktop.
- **Unsigned, on purpose for now.** On Windows the first launch shows a SmartScreen warning ("More info →
  Run anyway"). On a Mac the app is refused as unverified the first time, and the person allows it under
  System Settings → Privacy & Security → Open Anyway; the bundle is signed ad hoc so macOS says "unverified"
  and offers that button, instead of "damaged", which offers none. Ruled 2026-09-18: no code signing until
  the app has been judged good; it costs money and the free routes were all measured closed (see the
  Platform Development Note `installer-code-signing`).
- **Auto-update works from 0.5.0 onwards, and not backwards.** It broke because both paths looked at the
  repository's `releases/latest`, which this repository gives to the node's own far more frequent `v*`
  releases: the updater's `latest.json` answered 404 and the in-app banner returned early, silently, from June
  to 2026-09-18. There is one mechanism now, the Tauri updater, and it polls a fixed address,
  `releases/download/desktop-latest/latest.json`, which `release-desktop.yml` rewrites on every `desktop-v*`
  release (a prerelease, so it never takes the repository's "Latest" label). An app installed at 0.4.12 still
  has the old address compiled in and will never see an update: that one has to be replaced by hand.
- **For an AIMEAT on the internet, the person adds Claude Desktop in Claude Desktop's own settings.** Claude Desktop takes a remote MCP server as a custom connector (Settings → Connectors → Add custom
  connector) on every plan, so it needs no bridge and no file on this machine, and the app gives the address
  to paste. But "Claude connects to your remote MCP server from Anthropic's cloud infrastructure, rather than
  from your local device", and a server "behind a VPN, or blocked by a firewall won't connect, even if you can
  reach it from your own machine" (support.claude.com article 11175166, read 2026-09-18). So for an AIMEAT on
  this computer the app does not offer the custom connector. It writes a program into Claude Desktop's settings
  instead (see "Claude Desktop and an AIMEAT on this computer"). The command line does the same:
  `npx aimeat connect client claude-desktop --url http://localhost:41050 --owner <handle>` writes a local
  (stdio) entry into Claude Desktop's config file that runs the connector `aimeat connect serve`, which calls
  the node from this machine (`aimeat/src/cli/connect/clients/claude.ts`). A tool that runs on the machine,
  like Claude Code, has no such limit either.
- **SQLite only.** The PostgreSQL backend is intentionally excluded from the desktop bundle.

## Troubleshooting

- **"Failed to start node" / native module error** — the bundled `better-sqlite3` was built for a different Node
  ABI than the bundled sidecar. Rebuild the package with a single Node version so `pnpm stage` produces a
  matching pair (`stage-node` and `stage-server` both use the host's Node).
- **`windres: preprocessing failed`** (GNU toolchain) — `windres` can't find its `gcc` preprocessor. Put the
  mingw-w64 `bin` dir (e.g. `C:\ProgramData\mingw64\mingw64\bin`) on `PATH` before building.
- **`icon ... is not RGBA`** — the icons under `src-tauri/icons/` must be 32-bit RGBA PNGs. Regenerate the full
  set from the source SVG: `pnpm tauri icon src-tauri/icons/icon.svg`.
- **`WebView2Loader.dll was not found`** (at app launch) — the GNU toolchain links this loader dynamically, so it
  must ship next to the exe. `pnpm stage` stages it (`scripts/stage-webview2.mjs`) and `tauri.windows.conf.json` bundles it
  as a top-level resource. If it ever goes missing, run `pnpm stage:webview2` and rebuild. (MSVC links it
  statically and never needs the DLL.) Note this is the *loader*; the Edge **WebView2 runtime** itself ships with
  Windows 11 / is auto-installed by the installer.
- **Logs** — read the **Log** section of the server page, or open
  `%APPDATA%\com.overscale.aimeat-desktop\aimeat-node.log` directly.
- **Port already in use** — another process holds `41050`. Stop it, or change the port in the server
  page's **Settings** section.
