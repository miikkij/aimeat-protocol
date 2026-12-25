# Testing Requirements & E2E Testing Guide

## MANDATORY RULES (HIGH PRIORITY)

### Rule 1: E2E tests pass on both backends before work is done

The rule itself is in [CLAUDE.md](../../CLAUDE.md), section "Gates": E2E on both backends, targeted suites rather than the full sweep, new features ship with tests, and a failure in an area you touched means the work is not done. In practice:

- **Both backends must pass.** PostgreSQL + Kysely (`.env.test.postgres-kysely`) is the production backend; SQLite (`.env.test.sqlite`) is the fast local one. A session runs its area's suites on one of them, and on both for a change under `src/storage/`; CI's guard tier and the nightly sweep run both. There is no other test backend: the Prisma providers were removed on 2026-07-16 and the in-memory test commands on 2026-10-11.
- **Run the suites your change can plausibly affect**, one or several at a time, on both backends:
  ```bash
  cd aimeat
  pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-onboarding
  pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=agent-onboarding --test=agent-skill-bundle
  ```
  For a change scoped to one layer (CLI only, one route, one view), say which suites you ran and why the others were not needed.
- **The order, since 2026-11-15.** The rule is CLAUDE.md, "Git, sessions and coordination"; the code is `scripts/ready.ts`, `scripts/lib/ready-train.ts` and `scripts/lib/ready-reach.ts`.
  1. While developing, only the suites of the area the change reaches.
  2. When the work looks done, after the last commit: `pnpm check:fast` once, with `pnpm test:changed` beside it, and a search of the tests for every string the change rewrote. Every red line is fixed in one go; the next run of either command runs only what was red (`scripts/lib/red-left.ts`; `--fresh` starts over). `check:fast` skips the checks marked `slow` in `scripts/lib/check-registry.mjs`.
  3. `pnpm ready` from `aimeat/` takes the commits to `main` at once (Jouni, 2026-12-25; `scripts/lib/ready-direct.ts`). There is no queue and no E2E run. In the session's own worktree it rebases onto `origin/main`, runs `check:fast` and `test:changed` only when the session has not seen them green on its tree, runs the short checks of `AFTER_REBASE` and the type check when the rebase brought in others' commits, and pushes with the hooks on. When `main` moves meanwhile, it rebases and pushes again. A red or a conflict leaves `main` as it is. A check that `main` fails without the session's commits is named with `--main-red=<check>`. CI then runs the slow checks, every unit file and the guard tier on both backends, and the nightly the full sweep; the session reads CI once, at the end, and fixes what is red from its commits.

     **The rest of this step is the batch**, which only `--full` and `--no-merge` start: one run at a time on the machine, in `.worktrees/ready-train`. It runs every check but the CodeQL pass (only the slow ones when the session's own `check:fast` passed on the same tree, and none then for a change only under `public/` or `locales/`), the change's own unit files and the 10 closest others, and the fewest E2E suites that prove the change, on PostgreSQL, and on SQLite too only for a change under `src/storage/` (or alone, on a machine without `.env.test.postgres-kysely`). Which suites:
     - code: the suites whose own file changed, and one suite for each function, route or tool the change touches, with no second one for the same thing (Jouni, 2026-12-25). At most 20 beside the change's own; the rest wait for the nightly or `--full`. Of the suites that prove the same, the one that uses the changed code most runs. A suite's use is counted from the nightly's coverage map: each changed function counts one divided by the number of suites that execute it, so a suite that alone runs a changed function comes before one that runs only what every suite does. For a file the map does not know, the routes that reach it count the same way. Between equal suites a draw by the commit's tree decides, never the alphabet;
     - code that more than 30 % of the suites execute (a middleware, a sign-in step), and a change to the bootstrap, the generated types, the dependencies or the E2E runner and its helpers: three suites, with CI's guard tier following on `main` after the push. A function under `src/auth/`, `src/middleware/` or `src/storage/` that fewer suites execute runs those suites, as other code does;
     - a storage provider method file (`src/storage/providers/<p>/methods/`): the suites that reach the code calling the methods it changed;
     - words only (locales, docs, comments, prose in strings): the suites that quote the changed words, and none when no suite does.

     **After a red, only what was red runs again (Jouni, 2026-12-25).** The refused session's next `pnpm ready` runs the red checks, unit files and suites, the test files the fix itself changed, and once the parts the refused run never came to. A rebase onto a newer `main` changes nothing in that, and when one session of a batch is refused, the others' green stages do not run again either. The unit files a session's own `pnpm test:changed` saw green on its tree are not run by its `pnpm ready`. Something a fix breaks elsewhere is found by CI on `main` and by the nightly. New work after a refusal is a new `pnpm ready --fresh`. The rules are in `aimeat/scripts/lib/ready-left.ts`.

     **A suite that is green on the same code does not run again (Jouni, 2026-12-25).** Every local E2E run records its green suites with the change they ran on. `pnpm ready` leaves them out while that change is the same; a commit, a rebase, a document and a unit test do not alter it, and one changed line of code does. A green on either backend counts, but for a change under `src/storage/`. `--fresh` leaves out none. The rules are in `aimeat/scripts/lib/suite-green.ts`.

     **At most 10 unit files run beside the change's own**, in `pnpm ready` and in `pnpm test:changed` alike, because half of the unit files import most of `src/` and a change of seven files reached 883 of them (Jouni, 2026-12-24). Those with the fewest imports between them and the changed code come first, and every changed file gets a test before any gets two. What the last run was red for always runs. CI runs every unit file after the push; `pnpm test:changed --all` runs every reached one here, and `pnpm ready --full` the whole suite. The rules are in `aimeat/scripts/lib/unit-use.ts`.

     **A unit file that is green on the same code does not run again**, in `pnpm ready` and in `pnpm test:changed` alike, a first run and a run after a red (Jouni, 2026-12-23). Every local unit run records which functions each green file ran and which repository files it read; the file runs again when one of those, the test itself, the lockfile or the vitest setup changes. A comment, a type or a function the test never called does not count, and of a locale file only the translations the test looked up do. A test that starts a process is left out only on the identical tree. Both commands print how many files they left out; `pnpm ready --fresh` and `pnpm test:changed --all` leave out none, and CI runs every file after the push. The rules are in `aimeat/scripts/lib/unit-green.ts`.

     The unit files with a PostgreSQL half run on PostgreSQL four at a time, each on a database of its own copied from one template (`aimeat/scripts/lib/unit-pg-databases.ts`), as `pnpm test:unit:postgres` and CI run them. The E2E suites run on at most six test nodes at once; `--workers=N` sets another number.

     Green, it pushes the commits to `main`; red, it says what is red and where its log is, and leaves `main` untouched. A test that `main` fails too, at most five files or suites a stage, refuses nobody: the verdict marks it `[main-red]`. The full sweep on both backends runs nightly and with `pnpm ready --full`.

  `pnpm gate` below is a local picture of the guard tier and the coverage-chosen suites. It is never the last step and never runs beside `pnpm ready`.
- **`pnpm gate`, when you want the local picture.** It adds the PostgreSQL legs by itself for a storage, identity, route, MCP or runner change; `--postgres` forces them for any other. It also runs the suites that executed a changed line of `src/`, chosen from the nightly's per-suite coverage map (`pnpm e2e:nightly coverage` fetches it; it needs `gh auth login`). The full E2E sweep is never a routine step. In this repository it runs every night, and otherwise only when the maintainer asks for it: on GitHub (`pnpm nightly:preflight --dispatch`), where each backend runs in six shards at once, or on this machine with `pnpm ready --full`; on one machine the two backends in a row took about two hours.
- **A failure in a suite you did not touch:** confirm it fails on `main` too, in a separate clean worktree with its own test port and database, report it as pre-existing, and leave it.
- **Each worktree has its own test environment.** The `WorktreeCreate` hook, or `pnpm agent:worktree <name>`, runs `pnpm test:env:init` for it. Never copy `.env.test.*` from another checkout: the runner empties its database between suites, so two checkouts sharing one database wipe each other. `AIMEAT_E2E_PORT=<port> pnpm test:env:init --force` takes a port you choose (40251 to 40499; any other is refused). Maintainer sessions take that port from their Lifecycle Central claim.
- **A suite that starts a server of its own writes its port in 28000-29999** (or calls `suitePort()` in `test/helpers/free-port.ts` when the port must vary by lane). From 40000 up is the range the claims board assigns to sessions, for E2E base ports, app servers and sandboxes alike, and a claim is not a runner, so the runners' port locks never see it: on 2026-10-27 a claim on 40672 refused `e2e-secrets` with EADDRINUSE. `pnpm check:suite-ports` (in `pnpm gate`) refuses a fixed suite port outside the band and a port two suites share.

### Rule 1b: The guard tier is the part CI runs on every push

Both E2E steps in `.github/workflows/ci.yml` had `continue-on-error: true` from the day they were added, so until 2026-08-15 a red suite had never stopped a merge. The full sweep still cannot be that gate: two hours, and the cleanup race in `docs/pitfalls.md` §18 makes it occasionally wrong about suites nobody touched.

So a named tier runs on every push instead. CI runs after the push has landed on main and stops nothing by itself; its state is printed by the session-start hook, `pnpm gate` and the pre-push hook, and a red run stops no push (Jouni, 2026-12-25). `GUARD_SUITES` in `test/run-e2e-ci.ts`, run with `--guards`:

```bash
pnpm test:e2e:guards:sqlite
pnpm test:e2e:guards:postgres-kysely
```

The current suite list is `GUARD_SUITES` in the runner. It prints both suite and assertion totals. The suite count is stated in `.claude/rules/testing.md` and in `ci.yml`, and `pnpm check:doc-counts` holds both to the runner. The guard scripts run the suites over several lanes (`--workers=` in `package.json`: each lane has a node, a port and a database of its own, and every suite is alone on an empty node). Membership is one question: **does a failure here mean a principal can reach money, an identity, or another account's data that they must not?** Everything in it asserts a refusal or an isolation boundary.

- **It runs on the production-settings lane** (`--production-settings`, which the guard scripts pass): every suite's node runs test mode, dev mode and anonymous mode off, the shipped default agent scopes, the admin setup route closed after the first operator and the production rate limits keyed by the caller. A suite that still needs a relaxed setting is listed in `PRODUCTION_LANE_EXCEPTIONS` in `test/run-e2e-production-lane.ts` with the group it keeps and why; the list only shrinks, and a suite leaves it the way a suite joins the tier. The full sweep keeps the relaxed settings. `test/e2e-production-posture.ts` adds what a loopback lane cannot have: a node on the public profile.
- **Where it runs**: CI runs it on `main` after every push. `pnpm ready` does not run the tier and runs no other suite (Rule 1, "The order"). `pnpm gate` runs it locally, for a look of your own that never runs beside `pnpm ready`. `pnpm gate` runs the tier for any change to server source except `src/static/`, to the dependency manifests or to the E2E machinery (the runner, its helpers and fixtures), and runs it on PostgreSQL as well, together with the unit files that have a PostgreSQL half, when the change touches storage, identity, the routes, the MCP tools or the runner (`--postgres` forces the PostgreSQL legs for any change; `pnpm gate:full` runs static checks, all unit tests, changed E2E suites and the guard tier on both backends; it does not run the full E2E sweep). A change elsewhere gets the static gates and the unit tests it reaches, and the tier is skipped for cause, which the plan says out loud. Not on every commit and not on every push: a day of iterative work is twenty commits, and a tier on each of them is a day lost. The pre-push hook does not run it. CI runs it on every push to `main` as well, but a green `pnpm ready` is what "done" needs; do not wait for CI.
- **A suite you fixed can be promoted into the tier after three consecutive identical green runs on each backend**, alone on a freshly cleaned test database. That is how the advisory sweep shrinks.
- **A suite cannot be in the tier if its result depends on what ran before it.** `e2e-money-audit` and `e2e-zip-security` were held out for a day on that basis and are in now: the dependency turned out to be a defect, not a property. See the rule below.
- **A suite that boots its own node must say where that node's data goes.** Some suites call `createServer()` themselves, and `config.ts` defaults `sqlitePath` to `./data/aimeat.db`, the developer's working node. `e2e-money-audit` had been registering its accounts there for months (242 owners measured on 2026-08-15, 241 of them its own), and because the first owner on a node is promoted to operator and nobody else ever is, its first run took that role permanently and every run after it failed the same 18 assertions. The runner pins `AIMEAT_SQLITE_PATH` now, so a suite has to opt OUT of the test database rather than opt in. **A node a suite starts itself follows the run's backend:** `ownNodeDb(tag)` from `test/helpers/own-node-db.ts` gives it a PostgreSQL database of its own beside the run's (emptied before use) on a PostgreSQL run and a SQLite file of its own on a SQLite run. Until 2026-10-16 43 suites pinned SQLite for their own nodes, so the PostgreSQL run tested SQLite for them. `pnpm check:own-node-backend` refuses a new suite that pins SQLite for a node and lists the ones left with the reason.
- Removing an entry is a decision to stop guarding something. Say why in the commit.

### Rule 1c: The purpose tier proves what AIMEAT is for still works

The guard tier proves a hole is closed; every suite in it asserts a refusal. It cannot see a fix that also removes a designed use. The October 2026 audit's second wave fixed 21 holes and, in the same change, took away more than a dozen designed uses (bring your own key through a shared extension, the owner's agents reading the owner's packages, the App Catalog popups in anonymous mode, old app-made schedules) with both backends green, because no suite the gate ran asserted the use (`docs/pitfalls.md` §126, security DNA invariant 20). The purpose tier is the other half: `PURPOSE_SUITES` in `test/run-e2e-ci.ts`, run with `--purpose` on the same production-settings lane:

```bash
pnpm test:e2e:purpose:sqlite
pnpm test:e2e:purpose:postgres-kysely
```

- **CI runs it on every push to `main`**, on both backends, in the jobs `purpose-sqlite` and `purpose-postgres` beside the guard tier (since 2026-12-25; before that no automatic run did). The suites are `PURPOSE_SUITES`, and the runner prints how many they are and the assertion total.
- **What belongs in it:** a suite whose tests each name one designed use in plain words (the uses are listed in `.claude/skills/security-audit/AIMEAT-PURPOSE.md`) and fail when that use is removed. The proof is made once, when the suite joins: disable the use in source, see the named tests go red, restore the file byte for byte, and write which tests went red in the suite's header. A suite joins the way a guard suite does: alone, on a freshly deleted database, in the production-settings lane, three consecutive identical green runs on both backends. A skipped test in it is red, as in the guard tier.
- **A new designed capability adds its purpose test** in the change that ships it, in an existing `test/e2e-purpose-*.ts` file for its theme or a new one, and the suite goes into `PURPOSE_SUITES`. A security fix that refuses something adds nothing here; it keeps every purpose test green, and when it cannot, the use it would remove is a design decision for the developer, never a fix.
- **What the tier holds.** Suites written for it: `e2e-purpose-access-request` (a person an app refuses asks for access, and the owner approves from the notification or through the owner's AI over MCP), `e2e-purpose-shared-extensions` (another account calls an extension on the free, paced and money paths, and brings its own vault key; the author never sees it), `e2e-purpose-owner-reach` (the owner's agents read the owner's records and members package, a private package asks a word the refusal names, the owner's app reads and writes the owner's data), `e2e-purpose-visitors` (a visitor without registration reads public content; on a node of its own with anonymous mode on, the minted token writes its own `anonymous.*` record, runs a public action and opens the App Catalog's cortex popup), `e2e-purpose-update-keeps` (a published app that reads data packages keeps working after the update's once-only keep step, without its author republishing it) and `e2e-purpose-agent-work` (an agent's schedule, its task schedule for another agent, its workflow run, and a task the chat AI delegates to a task runner over MCP) and `e2e-purpose-reuse` (an agent finds material others offer and uses it on its own). Existing suites chosen because they prove a use end to end: `e2e-secrets-approvals`, `e2e-scheduled-ext-files`, `e2e-ext-visitor-actions`, `e2e-workflow-extension-step`, `e2e-app-scope-allowance`, `e2e-rest-scope-keep-working`. Added 2026-10-22 with the wave-3 federation fix: `e2e-federation-peer-consent` (on two real nodes, a person signed in on a peer lists their records at home and saves one home, a home user lists what the peer holds under their own identity, and a peer replicates its own people; secaudit 2026-10 wave 3, v70 and v71).
- **A guard suite is never listed again here**, because CI runs both tiers and the runner refuses a suite in both. These guard suites also prove a designed use, and the purpose tier counts on them: `e2e-memory-namespaces` (the owner's agent reads its owner's and siblings' shared records, the app grant writes the owner's namespace), `e2e-app-grants` and `e2e-app-grants-tasks` (an app acts for its owner on the words it declared), `e2e-agent-tasks` and `e2e-mcp-agent-tasks` (a task reaches its agent and is completed), `e2e-workflows` and `e2e-workflows-human` (a workflow run and the owner's answer to it), `e2e-secrets` and `e2e-living-hooks` (the owner's vault serves the owner's extensions), `e2e-ext-hardening` and `e2e-exchange-projection` (a sold capability answers its buyer), `e2e-anonymous-identity-leaks` (what a visitor may and may not learn), `e2e-app-visitors` (who opened a published app).

### Rule 2: New Features Must Have Tests

Every new feature or significant change includes E2E tests: the happy path and at least one failure mode. Test the critical paths and the edge cases; quality over quantity.

### Rule 2b: A test runs the use case to the step that delivers the result

A test that proves only the first step of a flow is a stub: it stays green while the use case is
broken. Every E2E test of a write, a hand-off or a flow with more than one step does all five of
these, or says in a comment which one cannot apply and why. Written 2026-12-14, after a scan found
about 130 such tests and four live defects behind them (wish-find-the-stub-tests-in-aimeat-protocol),
on the developer's instruction that E2E tests cover the whole use case with no assumptions
(Jouni, 2026-12-14).

1. **The step that delivers.** A minted URL is used (the presigned PUT, then a read of the bytes), an
   invitation is accepted, a proposal is approved and declined, a job reaches `done`, an allow is
   followed by the call it allowed, a returned `rows_url` or `download_url` is fetched. Stopping at
   "the answer carries a URL" proves the URL exists, not that the flow works.
2. **A read-back of what was written**, through the route or tool a person or another agent reads
   with, as the reader who needs it: the recipient reads the message, the buyer reads the offer, the
   owner reads what the agent stored. A status 200, an echo of the input or `typeof id === 'string'`
   is not a read-back.
3. **Every principal the feature serves**: the owner in person, the owner's agent (signed in with
   its key, by device authorization and over MCP OAuth: the three tokens behave differently), an app
   grant where the feature reaches apps, and another owner's refusal.
4. **Every surface it is offered on**: REST, the node MCP and the CLI dispatch behind
   `/local/call/<tool>`, which is what a fleet daemon and the connector MCP run. A CLI handler is
   run as itself (`CONNECT_CLI_TOOLS.find(...).handler` with an `AimeatClient` against the test node,
   as `e2e-organism-bulk-delete.ts` does), never only against a recording client: a recording
   client proves the request leaves the process, not that the node does the work.
5. **A failure that changes nothing**: the refused call is followed by a read that shows the stored
   state is as it was.

The test must fail on the code before the fix. Run it once on the old source (copy the new files
aside, `git checkout HEAD -- src`, run the suite, copy them back) and name in the report which step
failed. A test that passes on both is not evidence.

**For MCP and CLI tools, points 1 and 2 are a gate.** `pnpm check:mcp-test-calls` (in `check:fast`)
asks of every catalog tool that some E2E test runs it to a successful result, and of every tool not
annotated read-only that a later read in the same test confirms the result: another call, a read
inside an assertion, or the state an outside stand-in recorded. The tool's own answer, or the same
tool asked again, is not that read. How a suite is read, and what it cannot see, is in the header
of `aimeat/scripts/lib/tool-result-coverage.ts`. A tool that cannot reach its level on the test node
is listed in `aimeat/security/tool-result-exemptions.json` with its reason; the list only shrinks
(2026-12-14, after a coverage report found 26 tools no suite ran to success and 68 write tools no
suite read back).

**For every write in a registered suite, points 2 and 5 are a gate too.** `pnpm check:test-readbacks`
(in `check:fast`) reads each test that asserts a write done (a REST route that is not a GET and not
a POST that only reads, a suite helper that names one, or a write tool) and asks for a later read in
that test or the next one; a test that asserts a write refused needs a later read as well. Another
write is no read, except a refusal that shows a done write took effect; a suite helper that asserts
inside itself is one. A test named `Setup…`, `Cleanup…` or `Teardown…` makes or removes fixtures and is not read. The rows of the old
suites are listed per suite in `aimeat/security/test-readback-baseline.json`, and the list only
shrinks (2026-12-15, after six agents read the old suites row by row and added 909 missing reads).

### Rule 2c: Two ways to do one thing are tested against each other first

When one capability is offered on two surfaces or two backends (REST and the node MCP, the node MCP
and the CLI dispatch, SQLite and PostgreSQL), the first test written for it runs the same input on
both and compares what each did: the call done or refused, and the stored state read back after it.
Rule 2b's per-surface tests come after it. In the stub scan of 2026-12-14 to 16 the comparisons
found the defects and the added reads did not: `e2e-cli-mcp-parity` found 9, the CLI lane 11, the
reading of the field-reach list 17 in ten tools, while 909 read-backs added to old suites found none
and refusal tests for 372 routes found one (Platform Development Notes, the stub scan document,
rounds 2 to 9 and 14; decided by Jouni, 2026-12-16). A read-back protects a test from future change;
a comparison finds the defect that is already there. The comparison of a stored object compares
values, never JSON text, because PostgreSQL reorders the keys of a JSONB value: `sameJson(a, b)` from
`aimeat/test/helpers/same-json.ts` (the JSON with every object's keys sorted) or `isDeepStrictEqual`.
`pnpm check:json-text-compare` (in `check:fast`) refuses a test that compares two values as JSON
text when an object can be on either side (2026-12-16, after two nightly reds of that kind).

### Rule 3: Test Before Claiming Done

Never claim a feature is "done" or "working" without running the relevant suites. Evidence before assertions.

---

## Test Infrastructure Overview

### Test Runners

| Runner | Location | Pattern | When to Use |
|--------|----------|---------|-------------|
| E2E (standalone TSX) | `test/e2e-*.ts`, run by `test/run-e2e-ci.ts` | Its own `test()`/`assert()`, against the node the runner starts at `E2E_BASE` | API integration tests |
| Unit (Vitest) | `test/unit/*.test.ts` | `describe`/`it`/`expect` | Pure functions, isolated logic |
| Type-check | `pnpm typecheck`, `pnpm typecheck:frontend`, `pnpm typecheck:sdk` | TypeScript compiler, one project each | After every code change |

### Commands

```bash
# All commands from the aimeat/ directory
cd aimeat

# Once per worktree: write .env.test.sqlite and .env.test.postgres-kysely
pnpm test:env:init

# Type-check (the backend, the browser code and the SDK libs are separate projects)
pnpm typecheck && pnpm typecheck:frontend && pnpm typecheck:sdk

# Unit tests
pnpm test

# One or more E2E suites (the normal check during iteration)
pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-onboarding
pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=agent-onboarding

# The finish line for a piece of work, after the last commit (Rule 1, "The order")
pnpm check:fast
pnpm test:changed
pnpm ready

# A local picture, never the last step and never beside pnpm ready (adds the PostgreSQL legs by
# itself where a change needs them; --postgres forces them for any other change)
pnpm gate
```

`--test=<name>` matches a suite by its file name without `test/` and `.ts`, with or without the `e2e-` prefix (`--test=model-suite` runs `test/e2e-model-suite.ts`). An exact name wins over a substring, and a substring that matches more than one suite is an error. Every suite runs this way, so `package.json` has no per-suite script.

The Docker runner (`test/docker/e2e-runner.sh`) is for a look at one suite against the image, by hand; no gate, CI job or nightly runs it. It builds `aimeat/Dockerfile`, starts one container on SQLite at port 3200, runs the suite file you name against it and removes the container: `bash test/docker/e2e-runner.sh test/e2e-mcp.ts` from `aimeat/`. The file is its only argument; it reads no `--test=`. `pnpm test:e2e:docker` runs every `test/e2e-*.ts` in a row against that same container, so a suite meets the rows of the ones before it and none of the node settings `test/run-e2e-ci.ts` gives it, and its result is no evidence for a suite: use the E2E runner. The nightly's `docker-image` job proves that the image builds and starts.

### E2E Test Suites

`ALL_SUITES` in `aimeat/test/run-e2e-ci.ts` is the current runnable inventory; `GUARD_SUITES` is its blocking subset. The runner compares `ALL_SUITES` with the files in `test/`: a suite file on no list fails a full run and warns on a filtered one. A `.ts` file in `test/` that is not a suite is named in `NOT_SUITES` with the reason.

### Storage conformance

`pnpm exec vitest run test/unit/storage-conformance.test.ts test/unit/storage-conformance-lists.test.ts` tests SQLite locally and PostgreSQL when `DATABASE_URL` is set. A configured but unavailable PostgreSQL database fails the suite. Set `AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true` to require a URL as well; CI does this in its PostgreSQL service job. A local SQLite-only pass is not PostgreSQL evidence.

---

## Writing E2E Tests

### The model suite

Copy **`test/e2e-model-suite.ts`**. It exists to be copied, and it shows every part a suite needs and nothing else:

- **the node**: the runner starts it and sets `E2E_BASE` to its address; the suite reads `E2E_BASE` and `E2E_NODE_ID` (the `localhost:40251` fallback is only for running the file by hand against a node you started yourself);
- the shared harness, `test/helpers/harness.ts`: `test()`, `assert()`, `json()` (which waits out a 429), `expectRefusal(res, status, code?)`, `skip()` and `finish()`;
- **register**: two owners with `POST /v1/ghii` (`username`, `display_name`, `password`), with a `Date.now()` suffix on each name;
- **sign in with the password**: `POST /v1/ghii/login` with `username` and `password` returns the session token in `data.token`;
- **act**: one write and its read-back, then the refusals: `401` without a token, and another owner cannot read a private record, tried on that owner's real record with the owner's own read of the same address as the control;
- **clean up**: each owner deletes itself with `DELETE /v1/owners/:name` and its own Bearer token (the route needs the account holder's local session);
- `finish()`, which prints `N passed, M failed, K skipped` and exits with the code the runner reads.

A suite that makes many owners uses **`test/helpers/owner-login.ts`** instead of writing the two calls again: `registerOwner(BASE, name)` registers with a password and signs in (it returns the token, the GHII and the key pair), `ownerSignIn(BASE, name, password)` answers `{ status, body }` like the suite's own `json()`, and `ownerToken(BASE, name, password)` returns the token. Until 2026-10-12 most suites signed an owner in with the owner key (a signature over `name + NODE_ID + timestamp` sent to `POST /v1/auth/token`). That sign-in is removed in 4.0.0, every suite now signs in with the password, and `test/unit/no-owner-key-sign-in.test.ts` refuses a file that brings it back. An agent still signs in with its own key on the same route. A suite that needs other helpers takes them from `test/helpers/` (for example `wait-for-server.ts`, `node-entry.ts`, `fake-ai-provider.ts`, `fake-smtp.ts`).

### Conventions

1. **Self-contained**: each suite registers its own owners and agents and deletes its owners at the end.
2. **Unique names**: a `Date.now()` suffix on owner and agent names avoids collisions.
3. **Sequential**: tests run in order within a file.
4. **Fetch-based**: all HTTP calls go through the harness's `json()`.
5. **Timing**: TTL tests use short durations (milliseconds or seconds).
6. **Exit code**: `finish()` from the harness.
7. **A refusal names its status and its code**: `expectRefusal(res, 403, 'FORBIDDEN')`. A check on the status alone also passes on the 403 of an unrelated rule; a check on the code alone (`body.error?.code !== 'X'`) passes on a 500; `status !== 200` passes on anything.
8. **A refusal that protects someone else's data is tried on their real record**, never on an id that does not exist, and the record is read back afterwards to show nothing changed. Read the same address as its owner first: a path that addresses nothing answers 404 to everybody, and the refusal then proves nothing (`e2e-connect-tunnel-multiplex` 8b passed that way until 2026-11-15).
9. **Read the quantity the claim is about.** A money refund is read on the money meter, not on the morsel balance; an extension's keys in the node's database, not in the owner's memory list; a delivery by the task in its payload, not by the frame id. Each of these held a check that could not fail until 2026-11-15.
10. **A new test joins the area's existing suite** unless it needs node settings that suite does not run with. Every suite costs a node start (6 to 9 s) before its first test, and 429 suites took under 3 s of their own time in the nightly of 2026-11-14.
11. **Setup comes from `test/helpers/`**: owners from `owner-login.ts` (`registerOwner`, `setupOperator`), agents from `agent-device.ts` (`connectAgentByDevice`), MCP from `mcp-session.ts`. A suite that tests one of those flows itself writes it out and says so with `// suite-hygiene: tests the device flow` (or `the oauth round`).

`pnpm check:suite-hygiene` (in `pnpm gate` and CI) holds six counts per suite that may only fall: its own `test()`, the device flow or the MCP OAuth round written out, loose refusals, length past 800 lines and ESLint errors. A new suite starts at zero on all six; `--update` writes a count that fell into `aimeat/security/suite-hygiene-baseline.json`.

A suite that starts every node it talks to itself, and never reads `E2E_BASE`, the runner's port or its database, belongs on `RUNNER_NODE_FREE` in `test/run-e2e-plan.ts`: the runner then starts no node in front of it and points its `E2E_BASE` at a port nothing listens on, so a wrong entry goes red at once.

### Adding a New E2E Suite

1. Create `test/e2e-my-feature.ts` as a copy of `test/e2e-model-suite.ts`. Give it the standard file header with its `--test=` command under `@usage`.
2. Add `'test/e2e-my-feature.ts'` to `ALL_SUITES` in `test/run-e2e-ci.ts`, and add a version-history line to the runner's header. Do not add it to `GUARD_SUITES`; a suite earns that (Rule 1b). A new designed capability also gets its purpose test (Rule 1c).
3. Run it on both backends:
   ```bash
   pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=my-feature
   pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=my-feature
   ```

A suite needs no `package.json` script. `pnpm check:package-scripts` refuses a script that points at a missing file.

### Multi-Backend Testing

| Backend | Env file | Notes |
|---------|----------|-------|
| **PostgreSQL + Kysely** | `.env.test.postgres-kysely` | **Production backend; must always pass.** Migrations run on boot; the runner empties the database between suites. |
| **SQLite** | `.env.test.sqlite` | **First-class; must always pass.** Fast iteration on the same SQL code path. |

Both env files come from `pnpm test:env:init`. The runner (`test/run-e2e-ci.ts`) starts the node, runs the requested suites, and stops it.

---

## When to Run What

Default is **scoped, not exhaustive**: run the minimum that gives confidence in the change.

| Situation | What to Run |
|-----------|-------------|
| After any code change | `pnpm typecheck` (plus `typecheck:frontend` or `typecheck:sdk` for those areas) and `pnpm lint` |
| After changing a single route or service | `--test=<suite>` for the affected suites on SQLite |
| After changing a CLI subcommand | The CLI's own integration test, if any. Server suites do not exercise CLI code. |
| After changing the storage layer | The affected suites and storage conformance on both backends; `pnpm ready` runs no suite after them (Rule 1, "The order") |
| Before claiming a feature is done | The affected suites, then `pnpm check:fast` once, then `pnpm ready` (Rule 1, "The order") |
| The full E2E sweep | Not a routine step: the nightly runs it every night, `pnpm ready --full` runs it on both backends when you ask for it, and a release runs `pnpm nightly:preflight --dispatch` |

---

## Test Quality Guidelines

### What Makes a Good Test

- **Tests the contract**, not the implementation: verify API responses, status codes, and side effects.
- **Tests edge cases**: empty inputs, maximum values, unauthorized access, concurrent operations.
- **Tests error paths**: invalid inputs return proper error codes, not 500s.
- **Is deterministic**: no timing dependencies, no reliance on external state.
- **Cleans up after itself**: delete the suite's owners at the end.

### Test Grouping

Group tests within a file:
1. **Setup**: register owners and agents, create test data
2. **Happy path**: normal operations work
3. **Authorization**: the wrong role or token gets 401/403
4. **Edge cases**: boundary conditions, empty data, large payloads
5. **Cleanup**: delete test data

### Coverage Goals

- Every API endpoint is tested by at least one E2E suite.
- Every authorization boundary is tested (owner, agent, anonymous, operator).
- Every storage operation works on both backends (PostgreSQL + Kysely and SQLite).
