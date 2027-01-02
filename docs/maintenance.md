# Maintaining documentation

## What the catalog means

Every tracked file in both documentation trees has one row in [catalog.md](catalog.md).

| Status | Meaning | Maintenance |
|---|---|---|
| maintained | Relevant guidance or specification for the current system | Update with changes to the related implementation |
| runtime | Loaded or distributed data/code, even though stored under `docs` | Preserve paths and validate with its loader; changes can affect behavior |
| reference | Example, provider report, template or proposed contract | Check the stated scope and prerequisites before use |
| historical | A recorded result kept for an existing reference | Has a history notice at its top; use the linked current source for new work. A new plan or build note is never filed here: it goes to the node |
| entry | Short link to the maintained source | Keep its destination available |

A retained file is useful for its stated purpose. This is not a claim that every
example was run against an external service or that a provider report is current.
Runtime assets require separate behavior tests when their content changes.

## Update with the change

1. Identify the affected guide through the catalog and documentation index.
2. Read the implementation, OpenAPI, configuration schema or served skill that
   determines the behavior. Record limitations when the implementation is partial.
3. Change instructions and examples in the same commit. Keep generated catalogs
   generated, and keep package copies synchronized.
4. Run `pnpm check:docs` and the checks appropriate to the change. Follow
   [CLAUDE.md](../CLAUDE.md), "Git, sessions and coordination", for the finishing order
   (`pnpm check:fast` once, then `pnpm ready`).

When adding, moving or retiring a file, update its catalog row with a concrete
"check against" path and either the date it was checked or the check that holds it. Use a maintained guide for present
instructions. Plans, design specifications and build notes live on the node, in the
AIMEAT development organism (Development, and Platform Development Notes); the repository's
archive of old plans was removed on 2026-10-11, and git history keeps it. Do not add plans,
build notes or request queues to the repository.

Guidance written for an AI is a built-in skill every node serves
(`aimeat/src/data/builtin-skills*.ts`), not a repository file: the node cannot serve
`docs/`, so an AI on any node that is sent to a repository path ends at a file it cannot
open. When a file moves, keep a short pointer only where a link from outside the repository
may still reach it.

## Checks

`pnpm check:docs` checks catalog coverage, statuses, source paths, local Markdown
file links outside fenced code, JSON/YAML syntax and the two help-prompt copies.
It also requires a history notice on every file the catalog marks historical, and refuses
a file under `docs/archive/` or `docs/plans/`.

A repository path quoted in backticks outside fenced code is checked like a link: it must name
a tracked file or folder, at the root or under `aimeat/`, or a local file git ignores (such as
`aimeat/.env`). A path to a private note under `docs/internal/` fails, because a public reader
cannot open it. A path is left alone when it is clearly a placeholder: it holds `<`, `{`, `*`
or `...`, one of its names starts with `my-`, `your-` or `example-`, or it has no file extension.
The rules are in `aimeat/scripts/lib/doc-rules.mjs`.

Every catalog row says how it stays true. A row that says "checked YYYY-MM-DD" and names a source
file is listed as a warning when that file's last commit is newer than the date, with a count at
the end of the output. Read the guide against the change, then move the date. For 30 days after the
reading this is a warning. A source that changes later than that fails the check until somebody reads
the guide, so the commit that changes a source after a long time also reads its guide. The days are
counted from the reading to the change and never to today, so no guide fails by itself. CI fetches no
history and cannot compare; `pnpm check:fast` and `pnpm ready` can. Name the narrowest source that decides what the guide says, so a warning means that
something the guide describes changed. A row that says "held by <check>" names a test, a check
script or a ledger under `aimeat/test/`, `aimeat/scripts/` or `aimeat/security/` as its source and
has no date (a runtime asset's loader test, the it-adoption ledger). The check refuses a holder
whose text does not name the file: its path, its file name, or a folder above it that the holder
loads as a whole. A folder is not enough for a Markdown file, because a loader reads the yaml and the
scripts in a folder and not the README beside them, so a `.md` file also needs its own name in the
holder. The check does not prove that the holder fails when the file goes wrong; whoever writes
"held by" answers for that. A row with neither fails the check, unless the file is historical, and
so does a row that is both dated and held.

`pnpm check:doc-links` refuses a string the node serves (in `aimeat/src` and
`aimeat/public`) that links a repository `docs/` file the node does not serve. A source
comment may cite one; a string an AI or a person receives may not.

A published edition of AIMEAT Core keeps its requirements (Core §0.2). `aimeat/security/core-editions.json`
holds the number of each edition's requirements and one hash over their text, and the check refuses an
edition that differs. A new or changed requirement is written in `docs/AIMEAT-Core-proposal-<topic>.md`,
as the Post-quantum profile was, and the next dated edition takes it from there. A correction goes into
the edition's errata file. The new edition gets its row in the ledger, and the one before it becomes
historical in the catalog (Jouni, 2026-12-28).

The root `README.md` has rules of its own, in `aimeat/scripts/lib/readme-rules.mjs`, because it links
with absolute URLs. A link or a picture of this repository must name a tracked file and an existing
heading, every file in `assets/screenshots/` must be shown, and the Node.js version must be the one
`aimeat/package.json` asks for. A new area in the feature list fails the check until the README links
it or `LEFT_OUT_SECTIONS` names it with the reason. The README's catalog row names `server.json`
as its source, the file whose version a node release changes, so a release after the date is a warning:
read the README, then move the date.

It does not contact external URLs, run example integrations, verify Markdown
heading anchors in other files, certify security or legal compliance, or prove that every prose
statement matches code. A passing check is a structural check, not a content review.

## Review triggers

- API or token changes: agent/ecosystem guides, help prompt and relevant Core/Platform sections.
- Configuration changes: configuration reference, deployment examples and affected operator guides.
- Frontend changes: frontend guidance and any documented user steps.
- Parser or loader changes: CSM/MSM/extension manuals and runtime examples.
- Provider changes: the setup table `aimeat/src/services/ai/tool-setup.ts`, checked against the provider's own documentation.
- A release: check user entry points against that release and remove stale fixed counts.
- Anything an operator configures, a default, a sign-in method, an outbound connection, a security
  control or a limit: the page of the [IT adoption package](it-adoption/README.md) that states it.
  `pnpm check:it-adoption` fails when a file a page watches changes after the page was read, when a
  setting or MCP tool a page names no longer exists, and when a page is more than 180 days old.
  Read the page against the change, correct it, then `pnpm check:it-adoption --record <page>`. The
  watched files are listed per page in `aimeat/security/it-adoption-reviews.json`.

Use live discovery for tool counts and configuration for limits. Keep a fixed
number only when it explains a dated measurement or an explicit versioned contract.
