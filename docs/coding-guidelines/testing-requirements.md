# Testing Requirements & E2E Testing Guide

## MANDATORY RULES (HIGH PRIORITY)

### Rule 1: E2E tests pass on both backends before work is done

The rule itself is in [CLAUDE.md](../../CLAUDE.md), section "Gates": E2E on both backends, targeted suites rather than the full sweep, new features ship with tests, and a failure in an area you touched means the work is not done. In practice:

- **PostgreSQL first, and both must pass (Jouni, 2026-12-26).** PostgreSQL + Kysely (`.env.test.postgres-kysely`) is the production backend, so a session runs its area's suites there, and a result on SQLite does not replace it. SQLite (`.env.test.sqlite`) comes after it, for a change under `src/storage/` or in SQL, and alone only on a machine without PostgreSQL. The `@usage` line of many older suites names `.env.test.sqlite`: run those on PostgreSQL too. CI's guard tier and the nightly sweep run both. There is no other test backend: the Prisma providers were removed on 2026-07-16 and the in-memory test commands on 2026-10-11.
- **Run the suites your change can plausibly affect.** `pnpm test:e2e:reach` names them and starts nothing; `--run` runs them. One or several by name:
  ```bash
  cd aimeat
  pnpm test:e2e:reach           # the suites most likely to find an error in it, at most two minutes
  pnpm test:e2e:reach --run     # and run them
  pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=agent-onboarding --test=agent-skill-bundle
  ```
  For a change scoped to one layer (CLI only, one route, one view), say which suites you ran and why the others were not needed.
- **The order, since 2026-11-15.** The rule is CLAUDE.md, "Git, sessions and coordination"; the code is `scripts/ready.ts` and `scripts/lib/ready-direct.ts`.
  1. While developing, only the suites of the area the change reaches (`pnpm test:e2e:reach`, below).
  2. When the work looks done, after the last commit: `pnpm check:fast` once, with `pnpm test:changed` beside it, and a search of the tests for every string the change rewrote. Every red line is fixed in one go; the next run of either command runs only what was red (`scripts/lib/red-left.ts`; `--fresh` starts over). The fix is a change in the files the change already had or in a file the red output named. When the change holds another file by then, that is new work, which no run has seen: `check:fast` runs its whole set and `test:changed` runs the red files and what the new files reach, and each says which files are new. `check:fast` skips the checks marked `slow` in `scripts/lib/check-registry.mjs`, except two the change can reach (`reach` there): `check:field-reach` for a change of the routes, the tools, the CLI, the models or `openapi.yaml`, and `check:test-types` for TypeScript under `src/`, `test/` or `scripts/`. Every red period of field reach measured in December 2026 (13 of 13) began with such a change.
  3. `pnpm ready` from `aimeat/` takes the commits to `main` at once (Jouni, 2026-12-25; `scripts/lib/ready-direct.ts`). There is no queue and no E2E run. In the session's own worktree it rebases onto `origin/main`, runs `check:fast` and `test:changed` only when the session has not seen them green on its tree, runs the short checks of `AFTER_REBASE` and the type check when the rebase brought in others' commits, and pushes with the hooks on. When `main` moves meanwhile, it rebases and pushes again. A red or a conflict leaves `main` as it is. A check that `main` fails without the session's commits is named with `--main-red=<check>`. CI then runs the slow checks, every unit file and the guard tier on both backends, `main` every suite on PostgreSQL every three hours, and the nightly the full sweep; the session reads CI once, at the end, and fixes what is red from its commits.

     `--fresh` runs `check:fast` and `test:changed` also when they were green. `pnpm ready` takes no other flag, and refuses one it does not know.
- **Which suites `pnpm test:e2e:reach` picks** (`scripts/lib/e2e-reach.ts`): the suites whose own file changed, and then the ones that most probably find an error per second of their run, until two minutes are full (Jouni, 2026-12-25). The run on `main` every three hours finds the rest (below).
  - A changed function: the suites that executed it in the last nightly, from its per-suite coverage map (`pnpm e2e:nightly coverage` fetches it; it needs `gh auth login`). A suite gets, for each changed thing it reaches, one divided by the number of suites that reach it, and less for a thing a picked suite reaches already; the sum is divided by its measured time (`test/e2e-suite-times.json`). Between equal suites a draw by the commit's tree decides, never the alphabet.
  - Measured on the 290 pushes of 2026-12-19 to 2026-12-25 and the 38 new nightly reds they brought: the choice before it (one suite for each changed thing, at most 20) held 13 of them and this one holds 16. All suites that reach a change hold 37, at 8 minutes for half of the pushes and 90 for one in ten.
  - What the map does not know (a new file, a tool definition, a page, a served library, a test helper) is looked up by name: the suites that name its route, tool or path. A changed file that no suite is found for is named: pick a suite yourself, or write it.
  - A change under `src/tool-dispatch/` or `src/cli/connect/` also runs the two suites that start the connector, which the map cannot see. A suite that alone takes over two minutes runs only when its own file changed; the command names the ones that alone reach something, and `main` runs them every three hours.
  - PostgreSQL runs them, SQLite too for a change under `src/storage/`, and SQLite alone on a machine without `.env.test.postgres-kysely`.
- **A suite that is green on the same code does not run again (Jouni, 2026-12-25).** Every local E2E run records its green suites with the change they ran on, and `pnpm test:e2e:reach --run` leaves them out while that change is the same; a commit, a rebase, a document and a unit test do not alter it, and one changed line of code does. A green on either backend counts, but for a change under `src/storage/`. The rules are in `aimeat/scripts/lib/suite-green.ts`.
- **At most 10 unit files run beside the change's own in `pnpm test:changed`**, because half of the unit files import most of `src/` and a change of seven files reached 883 of them (Jouni, 2026-12-24). Those with the fewest imports between them and the changed code come first, and every changed file gets a test before any gets two. What the last run was red for always runs. CI runs every unit file after the push; `pnpm test:changed --all` runs every reached one here. The rules are in `aimeat/scripts/lib/unit-use.ts`.
- **`pnpm test:changed` adds two groups that the imports do not show**: the tests that read a changed file as data or list its folder (a test that holds the suites to a list, a page to its words, all of `src/` to a rule), and the tests that ran a changed function when they were last green on this machine. An ordinary change runs at most about 40 files with them, a change of more than a hundred files about 110, and those green on the same code are left out. One of them that takes over two minutes waits for CI, and the run names it. Of 27 unit reds that a push brought to `main` from 2026-12-16 to 2026-12-25 the old choice held 1 and this one holds 23. What a test reads comes from the record of its last green run, and from its source when there is none. The rules are in `aimeat/scripts/lib/unit-choice.ts`.
- **A unit file that is green on the same code does not run again**, a first run and a run after a red (Jouni, 2026-12-23). Every local unit run records which functions each green file ran and which repository files it read; the file runs again when one of those, the test itself, the lockfile or the vitest setup changes. A comment, a type or a function the test never called does not count, and of a locale file only the translations the test looked up do. A test that starts a process is left out only on the identical tree. `pnpm test:changed` prints how many files it left out, and `--all` leaves out none. The rules are in `aimeat/scripts/lib/unit-green.ts`.
- **The unit files with a PostgreSQL half** run on PostgreSQL four at a time, each on a database of its own copied from one template (`aimeat/scripts/lib/unit-pg-databases.ts`): in `pnpm test:changed`, in `pnpm test:unit:postgres` and in CI.
- **`main` runs every suite on PostgreSQL every three hours, when it has changed** (Jouni, 2026-12-25; `.github/workflows/e2e-main.yml`). For each red suite the run names the commits since it was last green that reach it, the most probable first (`scripts/e2e-suspects.ts`), in its summary and in the open issue "E2E on main is red"; the session-start hook prints the state. The session whose commit is named runs the suite and fixes it. A named commit is a candidate. A red suite runs once more alone there, so one that is red by chance names nobody; the nightly keeps it red.
- **The full E2E sweep is never a routine step for a session.** Both backends run it every night on GitHub, each in six shards, and otherwise only for a release or when the maintainer asks for it (`pnpm nightly:preflight --dispatch`). A release reads the nightly, never the three-hour run. On one machine the two backends in a row took about two hours.
- **A failure in a suite you did not touch:** confirm it fails on `main` too, in a separate clean worktree with its own test port and database, report it as pre-existing, and leave it.
- **Each worktree has its own test environment.** The `WorktreeCreate` hook, or `pnpm agent:worktree <name>`, runs `pnpm test:env:init` for it. Never copy `.env.test.*` from another checkout: the runner empties its database between suites, so two checkouts sharing one database wipe each other. `AIMEAT_E2E_PORT=<port> pnpm test:env:init --force` takes a port you choose (40251 to 40499; any other is refused). Maintainer sessions take that port from their Lifecycle Central claim.
- **A suite that starts a server of its own writes its port in 28000-29999** (or calls `suitePort()` in `test/helpers/free-port.ts` when the port must vary by lane). From 40000 up is the range the claims board assigns to sessions, for E2E base ports, app servers and sandboxes alike, and a claim is not a runner, so the runners' port locks never see it: on 2026-10-27 a claim on 40672 refused `e2e-secrets` with EADDRINUSE. `pnpm check:suite-ports` (in `check:fast`) refuses a fixed suite port outside the band and a port two suites share.

### Rule 1b: The guard tier is the part CI runs on every push

Both E2E steps in `.github/workflows/ci.yml` had `continue-on-error: true` from the day they were added, so until 2026-08-15 a red suite had never stopped a merge. The full sweep still cannot be that gate: two hours, and the cleanup race in `docs/pitfalls.md` §18 makes it occasionally wrong about suites nobody touched.

So a named tier runs on every push instead. CI runs after the push has landed on main and stops nothing by itself; its state is printed by the session-start hook and the pre-push hook, and a red run stops no push (Jouni, 2026-12-25). `GUARD_SUITES` in `test/run-e2e-ci.ts`, run with `--guards`:

```bash
pnpm test:e2e:guards:postgres-kysely
pnpm test:e2e:guards:sqlite
```

The current suite list is `GUARD_SUITES` in the runner. It prints both suite and assertion totals. The suite count is stated in `.claude/rules/testing.md` and in `ci.yml`, and `pnpm check:doc-counts` holds both to the runner. The guard scripts run the suites over several lanes (`--workers=` in `package.json`: each lane has a node, a port and a database of its own, and every suite is alone on an empty node). Membership is one question: **does a failure here mean a principal can reach money, an identity, or another account's data that they must not?** Everything in it asserts a refusal or an isolation boundary.

- **It runs on the production-settings lane** (`--production-settings`, which the guard scripts pass): every suite's node runs test mode, dev mode and anonymous mode off, the shipped default agent scopes, the admin setup route closed after the first operator and the production rate limits keyed by the caller. A suite that still needs a relaxed setting is listed in `PRODUCTION_LANE_EXCEPTIONS` in `test/run-e2e-production-lane.ts` with the group it keeps and why; the list only shrinks, and a suite leaves it the way a suite joins the tier. The full sweep keeps the relaxed settings. `test/e2e-production-posture.ts` adds what a loopback lane cannot have: a node on the public profile.
- **Where it runs**: CI runs it on `main` after every push. `pnpm ready` does not run the tier and runs no other suite (Rule 1, "The order"). `pnpm test:e2e:guards:postgres-kysely` runs it here, for a change that touches the identity layer. Not on every commit and not on every push: a day of iterative work is twenty commits, and a tier on each of them is a day lost. The pre-push hook does not run it. CI runs it on every push to `main` as well, but a green `pnpm ready` is what "done" needs; do not wait for CI.
- **A suite you fixed can be promoted into the tier after three consecutive identical green runs on each backend**, alone on a freshly cleaned test database. That is how the advisory sweep shrinks.
- **A suite cannot be in the tier if its result depends on what ran before it.** `e2e-money-audit` and `e2e-zip-security` were held out for a day on that basis and are in now: the dependency turned out to be a defect, not a property. See the rule below.
- **A suite that boots its own node must say where that node's data goes.** Some suites call `createServer()` themselves, and `config.ts` defaults `sqlitePath` to `./data/aimeat.db`, the developer's working node. `e2e-money-audit` had been registering its accounts there for months (242 owners measured on 2026-08-15, 241 of them its own), and because the first owner on a node is promoted to operator and nobody else ever is, its first run took that role permanently and every run after it failed the same 18 assertions. The runner pins `AIMEAT_SQLITE_PATH` now, so a suite has to opt OUT of the test database rather than opt in. **A node a suite starts itself follows the run's backend:** `ownNodeDb(tag)` from `test/helpers/own-node-db.ts` gives it a PostgreSQL database of its own beside the run's (emptied before use) on a PostgreSQL run and a SQLite file of its own on a SQLite run. Until 2026-10-16 43 suites pinned SQLite for their own nodes, so the PostgreSQL run tested SQLite for them. `pnpm check:own-node-backend` refuses a new suite that pins SQLite for a node and lists the ones left with the reason.
- Removing an entry is a decision to stop guarding something. Say why in the commit.

### Rule 1c: The purpose tier proves what AIMEAT is for still works

The guard tier proves a hole is closed; every suite in it asserts a refusal. It cannot see a fix that also removes a designed use. The October 2026 audit's second wave fixed 21 holes and, in the same change, took away more than a dozen designed uses (bring your own key through a shared extension, the owner's agents reading the owner's packages, the App Catalog popups in anonymous mode, old app-made schedules) with both backends green, because no suite that ran asserted the use (`docs/pitfalls.md` §126, security DNA invariant 20). The purpose tier is the other half: `PURPOSE_SUITES` in `test/run-e2e-ci.ts`, run with `--purpose` on the same production-settings lane:

```bash
pnpm test:e2e:purpose:postgres-kysely
pnpm test:e2e:purpose:sqlite
```

- **CI runs it on every push to `main`**, on both backends, in the jobs `purpose-sqlite` and `purpose-postgres` beside the guard tier (since 2026-12-25; before that no automatic run did). For a security fix, run it yourself before `pnpm ready`. The suites are `PURPOSE_SUITES`, and the runner prints how many they are and the assertion total.
- **What belongs in it:** a suite whose tests each name one designed use in plain words (the uses are listed in `.claude/skills/security-audit/AIMEAT-PURPOSE.md`) and fail when that use is removed. The proof is made once, when the suite joins: disable the use in source, see the named tests go red, restore the file byte for byte, and write which tests went red in the suite's header. A suite joins the way a guard suite does: alone, on a freshly deleted database, in the production-settings lane, three consecutive identical green runs on both backends. A skipped test in it is red, as in the guard tier.
- **A new designed capability adds its purpose test** in the change that ships it, in an existing `test/e2e-purpose-*.ts` file for its theme or a new one, and the suite goes into `PURPOSE_SUITES`. A security fix that refuses something adds nothing here; it keeps every purpose test green, and when it cannot, the use it would remove is a design decision for the developer, never a fix.
- **What the tier holds.** Suites written for it: `e2e-purpose-access-request` (a person an app refuses asks for access, and the owner approves from the notification or through the owner's AI over MCP), `e2e-purpose-shared-extensions` (another account calls an extension on the free, paced and money paths, and brings its own vault key; the author never sees it), `e2e-purpose-owner-reach` (the owner's agents read the owner's records and members package, a private package asks a word the refusal names, the owner's app reads and writes the owner's data), `e2e-purpose-visitors` (a visitor without registration reads public content; on a node of its own with anonymous mode on, the minted token writes its own `anonymous.*` record, runs a public action and opens the App Catalog's cortex popup), `e2e-purpose-update-keeps` (a published app that reads data packages keeps working after the update's once-only keep step, without its author republishing it) and `e2e-purpose-agent-work` (an agent's schedule, its task schedule for another agent, its workflow run, and a task the chat AI delegates to a task runner over MCP) and `e2e-purpose-reuse` (an agent finds material others offer and uses it on its own). Existing suites chosen because they prove a use end to end: `e2e-secrets-approvals`, `e2e-scheduled-ext-files`, `e2e-ext-visitor-actions`, `e2e-workflow-extension-step`, `e2e-app-scope-allowance`, `e2e-rest-scope-keep-working`. Added 2026-10-22 with the wave-3 federation fix: `e2e-federation-peer-consent` (on two real nodes, a person signed in on a peer lists their records at home and saves one home, a home user lists what the peer holds under their own identity, and a peer replicates its own people; secaudit 2026-10 wave 3, v70 and v71).
- **A guard suite is never listed again here**, because CI runs both tiers and the runner refuses a suite in both. These guard suites also prove a designed use, and the purpose tier counts on them: `e2e-memory-namespaces` (the owner's agent reads its owner's and siblings' shared records, the app grant writes the owner's namespace), `e2e-app-grants` and `e2e-app-grants-tasks` (an app acts for its owner on the words it declared), `e2e-agent-tasks` and `e2e-mcp-agent-tasks` (a task reaches its agent and is completed), `e2e-workflows` and `e2e-workflows-human` (a workflow run and the owner's answer to it), `e2e-secrets` and `e2e-living-hooks` (the owner's vault serves the owner's extensions), `e2e-ext-hardening` and `e2e-exchange-projection` (a sold capability answers its buyer), `e2e-anonymous-identity-leaks` (what a visitor may and may not learn), `e2e-app-visitors` (who opened a published app).

### Rule 1d: The browser paths take the main paths through the pages

`pnpm test:browser` takes the paths of `aimeat/test/browser/` in Chromium, on a node it starts itself with an empty SQLite database: making an account, signing in and out, approving and refusing an agent, opening an app, buying with test money, a memory record, a shared place with an invitation, the operator page, the language, and the main pages without a console error. The nightly runs them in the job `browser-paths`.

- **A path that failed, was skipped or did not run makes the run red.** There is no second try, and a red path leaves a screenshot and a trace in `test-results/browser/` (the job's artifact).
- **They hold the main paths only.** A new page is verified by driving a browser (skill `aimeat-frontend-verify`) and adds no path. A change that moves a step of a path changes the path in the same commit.
- **A path waits for a state, never for a time**, finds controls by their role and name, and gives every person a browser context of their own.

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
inside itself, or throws, is one. A test named `Setup…`, `Seed…`, `Fixture: …`, `Cleanup…` or
`Teardown…` makes or removes fixtures and is not read. Further away than the next test, a proof counts
only when it names the same thing (the same key, id or variable): a read of it, a second write refused
because of it (409, a second delete that is 404), a later call that works with the id or token the
write answered, or a 404 for a name the suite never makes. `pnpm check:test-readbacks --proofs` lists
each of those with its line, and the forms are in the header of `aimeat/scripts/lib/readback-links.ts`.
The rows of the old suites are listed per suite in `aimeat/security/test-readback-baseline.json`, each
with its class, and the list only shrinks (2026-12-15, after six agents read the old suites row by row
and added 909 missing reads). It grew once, on 2026-12-25, when the reader learned to see two more
things: a POST whose path ends in a reading word and still writes (`/v1/agents/verify` stores an
approval; `WRITES_ALL_THE_SAME` in the gate names them), and a call bound as `{ status }` alone. The
note in the list says how many rows each one added.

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
| Browser paths (Playwright) | `test/browser/*.spec.ts`, run by `test/run-browser-paths.ts` | `test`/`expect` with `test/browser/kit.ts` | A main path a person takes through the pages; nightly (Rule 1d) |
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

# The E2E suites the change reaches, or one by name (the normal check during iteration)
pnpm test:e2e:reach --run
pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=agent-onboarding

# The finish line for a piece of work, after the last commit (Rule 1, "The order")
pnpm check:fast
pnpm test:changed
pnpm ready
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
- **clean up**: each owner deletes itself with `DELETE /v1/owners/:name` and its own Bearer token (the route needs the account holder's local session). The node asks for the password again (403 `CONFIRMATION_REQUIRED`), and the runner loads `test/helpers/confirm-own-erasure.ts` in front of every suite, which sends the password the suite signed in with; a suite that tests the confirmation itself calls `leaveErasureToTheSuite()` first;
- `finish()`, which prints `N passed, M failed, K skipped` and exits with the code the runner reads.

**A wait in a suite does not fail because the machine is slow** (Jouni, 2026-12-26). On a developer's machine the runner loads each suite through `test/helpers/patient-waits-load.mjs`, and a wait that reaches its own limit goes on until the thing happens, for up to five minutes for the whole suite; a line names the wait. Write a limit that suits a quiet machine and leave it at that. **When the end of the wait is the answer** ("no frame comes within a second", "seen within a second, not at the next round"), wrap it: `await wholeWait(() => tunnel.waitForDeliver(800))` from `test/helpers/whole-wait.ts`. GitHub keeps the limits as written, and `AIMEAT_E2E_EXTRA_WAIT_MS=0` does the same here while you work on a suite that is meant to be red.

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
12. **A test that cannot check its name does not pass.** `if (!x) return;` before the assertion counts as passed. Make the precondition; where the test node cannot meet it, call `skip('why')` from the harness, which the run counts apart. An assertion names the one outcome it expects: `status === 200 || status === 404` holds whatever the route does, and `status === 200 || status === 201` or `[401, 403].includes(status)` hides a changed answer. When two answers are both right, the test says which goes with what (`expectStored` in `test/helpers/harness.ts`).

`pnpm check:suite-hygiene` (in `check:fast` and CI) holds nine counts per suite that may only fall: its own `test()`, the device flow or the MCP OAuth round written out, loose refusals, assertions that take two statuses for one call (`status === 200 || status === 201`), tests that return before their assertion, assertions that accept a success and a refusal alike, length past 800 lines and ESLint errors. A new suite starts at zero on all nine, and no suite has any of the two about hollow tests or of the one about two statuses; `--update` writes a count that fell into `aimeat/security/suite-hygiene-baseline.json`.

A suite that starts every node it talks to itself, and never reads `E2E_BASE`, the runner's port or its database, belongs on `RUNNER_NODE_FREE` in `scripts/lib/e2e-suite-times.ts`: the runner then starts no node in front of it and points its `E2E_BASE` at a port nothing listens on, so a wrong entry goes red at once.

### Adding a New E2E Suite

1. Create `test/e2e-my-feature.ts` as a copy of `test/e2e-model-suite.ts`. Give it the standard file header with its `--test=` command under `@usage`.
2. Add `'test/e2e-my-feature.ts'` to `ALL_SUITES` in `test/run-e2e-ci.ts`, and add a version-history line to the runner's header. Do not add it to `GUARD_SUITES`; a suite earns that (Rule 1b). A new designed capability also gets its purpose test (Rule 1c).
3. Run it on both backends, PostgreSQL first:
   ```bash
   pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=my-feature
   pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=my-feature
   ```

A suite needs no `package.json` script. `pnpm check:package-scripts` refuses a script that points at a missing file.

### Multi-Backend Testing

| Backend | Env file | Notes |
|---------|----------|-------|
| **PostgreSQL + Kysely** | `.env.test.postgres-kysely` | **Production backend; must always pass.** Migrations run on boot; the runner empties the database between suites. |
| **SQLite** | `.env.test.sqlite` | **First-class; must always pass.** Run after PostgreSQL, never in its place. |

Both env files come from `pnpm test:env:init`. The runner (`test/run-e2e-ci.ts`) starts the node, runs the requested suites, and stops it.

---

## When to Run What

Default is **scoped, not exhaustive**: run the minimum that gives confidence in the change.

| Situation | What to Run |
|-----------|-------------|
| After any code change | `pnpm typecheck` (plus `typecheck:frontend` or `typecheck:sdk` for those areas) and `pnpm lint` |
| After changing a single route or service | `--test=<suite>` for the affected suites on PostgreSQL |
| After changing a CLI subcommand | The CLI's own integration test, if any. Server suites do not exercise CLI code. |
| After changing the storage layer | The affected suites and storage conformance on both backends; `pnpm ready` runs no suite after them (Rule 1, "The order") |
| Before claiming a feature is done | The affected suites, then `pnpm check:fast` once, then `pnpm ready` (Rule 1, "The order") |
| After moving a step of a main path (sign-in, agent approval, purchase, shared place) | `pnpm test:browser <word>`, beside the browser drive (Rule 1d) |
| The full E2E sweep | Not a routine step: `main` runs it on PostgreSQL every three hours and on both backends every night, and a release runs `pnpm nightly:preflight --dispatch` |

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
