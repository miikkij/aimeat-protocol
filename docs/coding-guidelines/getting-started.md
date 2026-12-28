# Developing AIMEAT

Use Node.js 24.22.3 or later and pnpm 10 (see [A new machine](#a-new-machine) for how to get them). SQLite
needs no database server.
PostgreSQL with Kysely is the production storage provider, and you need a running PostgreSQL only
to test against it.

## Set up a checkout

From a fresh clone of the repository (or of your fork):

```bash
pnpm install            # at the root: turns on the git hooks in .githooks/
cd aimeat
pnpm install            # the node's dependencies (aimeat/pnpm-lock.yaml)
pnpm test:env:init      # this checkout's .env.test.sqlite and .env.test.postgres-kysely
pnpm codeql:install     # once per machine; check:fast measures check:field-reach with it
```

`pnpm test:env:init` writes the test settings with a port and a Postgres database of this
checkout's own. Never copy the example files by hand: they all name one port and one database, and
the test runner empties that database between suites, so two checkouts that share it wipe each
other's runs. `AIMEAT_E2E_PORT=<port> pnpm test:env:init --force` takes an explicit port: 40251 to
40499, and the script refuses any other. Without `--force`, a checkout that already has the files
keeps them and its old port.

[CONTRIBUTING.md](../../CONTRIBUTING.md) is the same path for an outside contributor, through to
the pull request.

## A new machine

`pnpm machine:check` (from `aimeat/`) lists what this machine lacks for the tests and the gates,
with the command for each. It changes nothing. It exits 1 only when something required is missing:
Node, pnpm or this checkout's test settings. What a machine needs:

- **Node 24.22.3 or later** (`engines` in `package.json`). The root `.nvmrc` names 24 for `nvm use`.
- **pnpm.** Both `package.json` files pin the same version in `packageManager`, and
  `test/unit/toolchain-pins.test.ts` keeps them and the Dockerfile equal. `corepack enable` puts a
  `pnpm` on PATH that runs that version. On Windows it may need an administrator shell. Without
  it, put a script named `pnpm` that runs `corepack pnpm "$@"` on PATH, and a `pnpm.cmd` for
  Windows child processes. The git hooks and the package scripts call bare `pnpm`, so `corepack
  pnpm` alone is not enough.
- **The git hooks.** `pnpm install` at the root sets `core.hooksPath` to `.githooks`.
- **PostgreSQL 16 or 17**, only for the PostgreSQL suites. CI and `docker-compose.yml` run 16,
  which is the oldest version the node supports, and the node logs a warning at start on an older
  server. The test settings example contains the CI service's account (`appuser:devpassword123`).
  When your server has another account, write yours together with this checkout's database:

  ```bash
  AIMEAT_TEST_DATABASE_URL=postgresql://<user>:<password>@localhost:5432/x pnpm test:env:init --force
  ```

  A run over existing files creates the database that the file names when it is missing.
- **A port of the checkout's own.** `pnpm test:env:init` and `pnpm machine:check` warn when another
  checkout's test settings name the same port, or a process holds it. Take a free one with
  `AIMEAT_E2E_PORT=<port> pnpm test:env:init --force`.
- **CodeQL**, optional: `pnpm machine:check` reports it. Only `check:field-reach` needs it, and that check runs in
  CI on `main`, and in `pnpm check:fast` when the change holds routes, tools or models (`reach` in
  `aimeat/scripts/lib/check-registry.mjs`). Without the CLI `check:fast` says it is not measured.
  `pnpm codeql:install` downloads the pinned bundle from the public GitHub release over HTTPS
  (about 660 MB) and checks its sha256. It needs no GitHub CLI. `--from <codeql executable>`
  registers a CLI that is already on the machine.
- **Optional:** Playwright browsers for the browser checks (`pnpm exec playwright install
  chromium`), and the GitHub CLI for `pnpm ci:stats`.

## Maintainer sessions

The maintainers' Claude Code sessions add a coordination ritual on top of the setup above. It is
described in [CLAUDE.md](../../CLAUDE.md) and in the `aimeat-dev-session` skill on the node, and in
short:

- Every session works in its own worktree, made by the `WorktreeCreate` hook in Claude Code or by
  `pnpm agent:worktree <name>` elsewhere. The main checkout belongs to the developer.
- The session sets `AIMEAT_SESSION`, `AIMEAT_PROJECT` and `AIMEAT_WISH` (the wish its claim names),
  which the hooks stamp on each commit as `Session:`, `Project:` and `Wish:` trailers.
- Before editing, the session reads the Lifecycle Central board and claims the paths and the E2E
  port it will use, and applies that port with `AIMEAT_E2E_PORT=<port> pnpm test:env:init --force`.

## See a change locally

From `aimeat/`, run `pnpm sandbox`. The sandbox is a node with its own port (40600 upward), its own
SQLite file, three owners with passwords, an agent, two published apps and everything a fresh node
seeds. It prints its address and credentials and writes them to `aimeat/.sandbox.json`
(gitignored). Open it in the browser at the printed `aimeat.localhost` address, where a published app
signs itself in as it does on a public node. Check the actual behaviour with a browser reload or one
API request. A sandbox that gets no request for six hours stops itself; `pnpm sandbox` starts it again.
`pnpm sandbox --reset` seeds it again from nothing, and `pnpm sandbox:stop` stops it and keeps the
data. `pnpm sandbox --demo <name>` also puts a worked example on it and prints the address to open
and the account to sign in with; `pnpm sandbox --demo` lists the demos, and `--demo all` runs all of
them. Running a demo again adds nothing.

The sandbox needs no `aimeat/.env`. A shared development server is not a test environment.

## Configure a standalone node

Copy `aimeat/.env.example` to `aimeat/.env`, then choose the settings you need:

```dotenv
AIMEAT_NODE_ID=my-local-node
AIMEAT_PORT=40050
AIMEAT_STORAGE=sqlite
AIMEAT_SQLITE_PATH=./data/aimeat.db
```

Use `AIMEAT_SQLITE_PATH=:memory:` for ephemeral SQLite storage.
For PostgreSQL, set `AIMEAT_STORAGE=postgres-kysely` and `DATABASE_URL`.
`pnpm dev` (from the root or `aimeat/`) starts the node from source, and `pnpm start` starts the
built node (`pnpm build` first); both need this file. A value the node does not accept is set
aside: the node starts on that setting's default, names the setting in its log and lists it on the
admin Security page until the value is corrected. A wrong `AIMEAT_STORAGE`, `AIMEAT_NODE_TYPE`,
`AIMEAT_NODE_MODE` or `AIMEAT_REGISTRATION_MODE` still stops the start, because those defaults are not safe in place of a
typing error. `aimeat validate` checks the file without starting.

Read [the configuration reference](../b-config.md) for precedence and sealed settings.
`aimeat config` reports settings for the process that runs that command.
The server's admin API reports the running server's configuration.

## Verify a change

Define the expected result before testing. Then run the suites the change can reach, one at a
time:

```bash
# From aimeat/, after pnpm test:env:init:
pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=<suite>
pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=<suite>
```

`<suite>` is a file name from `aimeat/test/` with or without the `e2e-` prefix, for example
`--test=agent-onboarding`. Without `--test=` the runner starts every suite.

When the work looks done, commit it and run `pnpm check:fast` once, with `pnpm test:changed` beside
it. Then run `pnpm ready` from `aimeat/`: it rebases onto `main`, runs only what you have not seen
green, and takes the commits to `main` at once. It runs no E2E suite, so run your area's suites
before it. Do not wait for GitHub CI, which tests `main` after the push; read it once at the end and
fix what is red from your commits. `main` runs every E2E suite every three hours, and the nightly both backends. `CLAUDE.md` (Git) is the source of this rule; see also
[testing requirements](testing-requirements.md).

## Find the implementation

| Path | Content |
|---|---|
| `openapi.yaml` | Canonical API contract |
| `aimeat/src/routes/` | REST routes |
| `aimeat/src/server-bootstrap/` | Startup and route registration |
| `aimeat/src/services/` | Shared behaviour |
| `aimeat/src/storage/` | Interfaces and both providers |
| `aimeat/src/mcp/` | MCP tool definitions and dispatch |
| `aimeat/public/` | Preact and HTM interface |
| `aimeat/src/static/sdk-libs/` | Served browser SDK source |
| `aimeat/locales/` | UI and server strings (en, fi, es) |
| `aimeat/test/` | Executable tests |
| `python/aimeat-crewai/` | Python liaison |
| `aimeat-desktop/` | Desktop node installer |

See [architecture](architecture.md) for the subsystem map.

## Build and operate a node

A node runs without a clone of the repository. The npm package is the same server:

```bash
npx aimeat init     # interactive setup, writes .env (storage, node id, keys)
npx aimeat start    # starts the server on port 40050
```

From a clone, build it and start it from `aimeat/`:

```bash
pnpm build
pnpm start
```

Or with Docker, one compose file per storage backend, run from `aimeat/`:

```bash
export AIMEAT_ADMIN_PASSWORD='<a password of your own>'    # no default; compose refuses to start without it
docker compose up --build                                  # PostgreSQL with Kysely, the production backend
docker compose -f docker-compose.sqlite.yml up --build     # SQLite, no external database
docker build --build-context repo=.. -t aimeat .           # the image alone; repo is the repository root
```

A fresh node with no owner serves its setup page (`/v1/setup/wizard`) for every page address. The
first owner created there gets the operator role. The wizard asks for the one-time setup code the
start log prints (`docker compose logs aimeat`, the line that starts with "Setup code"), because a
request from outside the container does not come from the node's own machine. The compose file
publishes PostgreSQL on 127.0.0.1:5432 only.

The `aimeat` CLI has the operator commands: `aimeat config` prints every setting and where its
value comes from (`config export` and `config import` move it), `aimeat validate` checks the
configuration for problems, `aimeat update` copies the installed package's asset files into the
working folder and skips any file you changed, `aimeat backup [file]` and `aimeat restore <file>`
make a backup of the whole node and put it back, and `aimeat maintenance on [message]`,
`aimeat maintenance off` and `aimeat maintenance` turn maintenance mode on, off, or show it. A fresh
node installs its bundled example packages by itself at start.

### What to back up

`aimeat backup` backs up everything below in one file. A node is three things together: the database (the SQLite file, or a `pg_dump`), the `.env` file,
and the node's key file, `~/.aimeat/nodes/<node id>/node-key.json` (`AIMEAT_NODE_KEY_PATH` moves
it). The `.env` holds the key every stored secret is encrypted with (`AIMEAT_ENCRYPTION_KEY`, or
`AIMEAT_TOTP_ENCRYPTION_KEY` when the first is not set) and the passphrase of the node's identity
key (`AIMEAT_KEY_PASSPHRASE`). Never change those values on a running node: a different data key
leaves AI keys, vault secrets and two-step sign-in secrets unreadable, and the database alone does
not restore the node's identity. If you set them outside `.env` (Docker, systemd), back them up from
there.

`aimeat backup` puts all three, and the stored files, into one file while the node runs, and
`aimeat restore <file>` makes the same node of it, also on a new machine. The admin Maintenance page
does the same with a press. The procedure, the restore and its test:
[backup and restore](../operations/backup-and-restore.md).

### App thumbnails (optional)

`aimeat screenshot-worker` renders each published app and stores the thumbnail the app catalogue
and the front page show; `--watch <seconds>` keeps it running. It drives the machine's installed
Chrome or Edge through Playwright, so a desktop needs no browser download; a headless server
installs Chromium with the installer of its own `playwright-core`, which the worker's error message
prints (`node node_modules/playwright-core/cli.js install chromium` in `aimeat/`). `npx playwright
install` can fetch a newer Playwright, whose Chromium build the node does not start. It signs in
with a long-lived operator token, minted with `POST /v1/access/tokens` and `grant_operator: true`.
A node runs without it.

A node started with `AIMEAT_SCREENSHOT_AUTO=true` takes the thumbnails itself and needs no worker.
It checks its browser at start, downloads the Chromium build its `playwright-core` names when that
build is missing (after every `playwright-core` update), and opens an incident on the admin Security
page when the browser still does not start.

[The deployment unit](../../aimeat/deploy/aimeat.service) records the Linux service
settings, including memory settings and restart behaviour. Adapt it to the actual
installation. `NODE_OPTIONS` controls the V8 heap ceiling. `LD_PRELOAD`, when
used for jemalloc, must be set before starting Node. A Node-loaded `.env` is too late.

An update of a running node is a stop, an install and a start. Every database change it brings runs
by itself at start, and the node always starts; what a change cannot place on evidence stays as it
is and becomes one incident on the admin Security page. Nobody runs a script by hand.

Read [the deployment checklist](../security/deployment-checklist.md) and
[observability guide](../../aimeat/docs/observability-guide.md).
Repository work does not authorize changing a running deployment or creating a release.
