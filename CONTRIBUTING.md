# Contributing to AIMEAT

Thank you for your interest in contributing to the AIMEAT Protocol. This page takes you from a
fresh clone to a pull request: set up, look at your change on a node of your own, run one test
suite, and pass the same gate the maintainers pass.

## What you need

- **Node.js 24.22.3 or later** and **pnpm 10** (`corepack enable` gives you the version that each
  `package.json` names in `packageManager`). `cd aimeat && pnpm machine:check` lists what your
  machine lacks; [A new machine](docs/coding-guidelines/getting-started.md#a-new-machine) has the
  whole path, including a PostgreSQL account other than the CI one and CodeQL without the GitHub CLI.
- **Git.** On Windows, run the commands below in Git Bash or PowerShell; both work.
- **PostgreSQL 16 or 17.** It is the production backend, and tests run on it first. Without a PostgreSQL
  server you can still work: SQLite needs none, and CI runs your change on both.

## Set up

```bash
git clone https://github.com/<you>/aimeat-protocol.git
cd aimeat-protocol
pnpm install            # once, at the root: it turns on the git hooks in .githooks/
cd aimeat
pnpm install            # the node's dependencies
pnpm test:env:init      # writes .env.test.sqlite and .env.test.postgres-kysely for this checkout
```

Do not copy the example test settings by hand: they all name the same port and database, and the
test runner empties that database between suites. For a second working copy of the same clone,
`pnpm agent:worktree <name>` makes a worktree with settings of its own. When no PostgreSQL server
is running, `pnpm test:env:init` says so and the SQLite file still works.

The root `package.json` holds the commands people run most, and most of them run the script of
the same name in `aimeat/`. Every other script of the node runs from the root with
`pnpm -C aimeat <name>`, or with `pnpm <name>` from `aimeat/`.

## See your change on a node of your own

```bash
cd aimeat
pnpm sandbox            # starts a node with its own port and SQLite file, and seeds it
```

The sandbox has three owners with passwords, an agent, two published apps and the content a fresh
node seeds by itself. It prints the address and every credential, and writes them to
`aimeat/.sandbox.json` (gitignored). Reload the browser or send one request to see a change.
`pnpm sandbox` again reuses the node and refreshes the tokens, `pnpm sandbox --reset` throws the
data away and seeds again, and `pnpm sandbox --stop` stops it.

To run a node as a normal installation instead, copy `aimeat/.env.example` to `aimeat/.env` and
run `pnpm dev`. See [Getting started](docs/coding-guidelines/getting-started.md).

## Test your change

Run the suites your change can reach, one at a time, from `aimeat/`:

```bash
pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=agent-onboarding
pnpm exec vitest run test/unit/<file>.test.ts
```

`--test=` takes a suite's file name from `aimeat/test/`, with or without the `e2e-` prefix. The
command runs on PostgreSQL. Run it with `.env.test.sqlite` too when your change touches storage, and
instead when you have no PostgreSQL server. A new feature ships with
an E2E suite: the happy path and one failure. See
[Testing requirements](docs/coding-guidelines/testing-requirements.md).

Do not start the full E2E sweep (`pnpm test:e2e:sqlite`, `pnpm test:e2e:postgres-kysely`). It runs
every suite and takes about two hours. GitHub runs it on `main` every night, and a release needs a green
one.

## Run the checks

When the change is finished and committed, run these three once:

```bash
cd aimeat
pnpm check:fast               # the read-only checks: lint and the project's own rules
pnpm test:changed             # the unit tests nearest to what you changed
pnpm test:e2e:reach --run     # the E2E suites your change reaches
```

The last two read what changed since `origin/main`. `pnpm test:e2e:reach` without `--run` names the
suites and starts nothing. If your fork's `origin/main` is behind the upstream repository, name the
other commit: `pnpm test:e2e:reach upstream/main --run`. Without the maintainers' coverage map it finds
suites by the routes and tools you changed, and it names every changed file it found no suite for. When
you changed sign-in, permissions or whose data somebody sees, run `pnpm test:e2e:guards:postgres-kysely` too.
Three green commands are what the maintainers accept as done.

## What the git hooks check

`pnpm install` at the root points git at `.githooks/`:

- **pre-commit** runs lint and the three type checks (`pnpm lint`, `pnpm typecheck`,
  `pnpm typecheck:frontend`, `pnpm typecheck:sdk`), about twenty seconds. It also refuses a new
  silent exception handler in a staged file (`check:silent-catch --staged`), and checks
  `THIRD-PARTY-NOTICES.md` (`check:notices`) when your commit changes it, since that file is generated.
- **commit-msg** refuses a `Co-Authored-By` trailer and a message that a shell mangled. Write a
  multi-line message to a file and commit with `bash scripts/git-commit.sh <file>`. See
  [Shell and Git](docs/coding-guidelines/shell-and-git.md). It also checks the message and the
  added lines against a list of private names the maintainers keep outside the repository; on
  your machine there is no such list, and the hook says so and goes on.
- **pre-push** refuses a push when your branch is behind the remote's `main`, a tree whose boot
  path does not load, and a commit that descends from a history the maintainers rewrote (merge
  from a fresh clone instead). When the newest CI run on `main` is red, it prints a warning and
  goes on.

If you work with an AI coding agent, set `AIMEAT_SESSION` to a name of your choice in the shell
that commits (for example `export AIMEAT_SESSION=cc-yourname-fix`). The hook adds it to each commit
as a `Session:` trailer and then treats your commits as a session's: the subject is at most 72
characters, the body at most 600, a line that says who approved the change is refused, and a missing
private-name list refuses the commit (point `AIMEAT_PRIVATE_TERMS` at an empty file of your own: you
hold no such names). Leave it unset when you commit by hand. A Claude Code commit without it is refused.

## Code standards

- [Code style](docs/coding-guidelines/code-style.md): TypeScript strict mode, `.js` extensions in
  ESM imports, the response envelope, route patterns.
- [File headers](docs/coding-guidelines/file-headers.md): every source file has one.
- No source file over 800 lines. Split a large file by moving a coherent group to a sibling file
  and changing nothing else.
- A route change updates `openapi.yaml` in the same commit.
- A tool an agent can call has three surfaces: the node's MCP server, the connector's MCP server
  and the CLI dispatch. A parameter added to one is added to all three. See
  `.claude/rules/tool-surfaces.md`.
- Before adding a dependency, read [Dependency management](docs/coding-guidelines/dependency-management.md).
  A GPL or AGPL licence needs the maintainers' approval.

The rules the maintainers work by are in [CLAUDE.md](CLAUDE.md) and `.claude/rules/`. Most of
them apply to you as well. The parts about Lifecycle Central, claims and worktrees are for the
maintainers' own sessions.

## Text and languages

The interface is in English, Finnish and Spanish.

- Every user-visible string goes through `t()`.
- Add the key to `aimeat/locales/en.json`. It is the source of truth for what keys exist.
- Leave `fi.json` and `es.json` alone if you do not write the language. A missing key falls back
  to English. Do not add a placeholder such as `[TODO:fi]`: `pnpm check:locales` refuses it.
- If you do write Finnish or Spanish, use `pnpm locale:extract` and `pnpm locale:merge`. The
  skill `.claude/skills/aimeat-writing/SKILL.md` has the loop and the terms already settled for
  each language.

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Make the change, with its tests and its `openapi.yaml` update.
3. Run the three commands of "Run the checks" until they are green.
4. Open a pull request that says what the change does for a person and how you tested it.

## Reporting issues

Use [GitHub Issues](https://github.com/miikkij/aimeat-protocol/issues) to report bugs or request
features. Include:

- Steps to reproduce
- Expected and actual behaviour
- Node.js version and OS
- Storage backend (PostgreSQL with Kysely, or SQLite)

## Licence

By contributing, you agree that your contributions are licensed under the MIT License.
