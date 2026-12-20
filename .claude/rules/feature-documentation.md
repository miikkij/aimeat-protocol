---
paths:
  - "**/aimeat/src/**"
  - "**/aimeat/public/**"
  - "**/docs/AIMEAT-Feature-List.md"
---

# A new feature is recorded in more than one place

A user-visible platform capability is not finished when the code works. Each place below is read by
someone different, and a place left out is a person who never learns the feature exists. Go through
the list in the change that ships the feature; for each row, either do it or say in the change
description why it does not apply. Written 2026-09-19, when shipping AIMEAT.decide touched fourteen
of these and no single page said so.

| # | Place | Who reads it | Gate that notices a miss |
|---|---|---|---|
| 1 | `openapi.yaml`, then `pnpm generate:types` | integrators, the typed client | `check:openapi-routes` |
| 2 | MCP tools on all three surfaces (`src/mcp/`, `src/cli/connect/mcp/tools/`, `tool-call-defs-*.ts`) and their catalog entry in `src/tool-catalog/definitions/`, which holds the input schema both MCP surfaces register (`zodShapeFor(name)`), the annotations, the scope and the v2 surfaces | every AI connected over MCP | `check:mcp-tools`, `check:mcp-schemas`, `check:field-reach` |
| 3 | The surface handbooks (`src/services/handbooks/*.ts`) | an agent's first call, `aimeat_handbook_get` | `check:prompt-refs` (only that named tools exist) |
| 4 | A served library's registry entry (`src/data/library-packs/`), its `aiDoc` and `promptLine` | the app-building prompt, `GET /v1/libs`, bootstrap, llms.txt | `check:sdk` (bundle only) |
| 5 | `docs/AIMEAT-Feature-List.md`, then `pnpm build:everything`: the one list of what the node can do, which an AI reads through `aimeat_handbook_get { tier: "features" }` | anyone reading `/v1/everything`, and every AI choosing what to offer a person | `check:feature-reach` (every MCP tool, served library and seeded package is named in a row), `check:everything` (freshness) |
| 6 | `aimeat/public/changelog.json`, newest first | people on the landing page | `check:changelog` (shape only). A question, never a silence: see below the table |
| 7 | Settings: `src/services/config/schema.ts` row, `.env.example`, a Config-tab group in `public/views/admin/config-layout.js` `DOMAINS` (and a part in `GROUP_PARTS` when its group is shown in parts) | the operator | `check:config-coverage`, `check:config-tab` |
| 8 | Locales `en`, `fi`, `es`, and a row in the language context for any new term (skill `aimeat-writing`); a new setting a person cannot read from its label gets `help` and `explain.<term>.*` (`.claude/rules/frontend.md`) | people in their language, and an AI through `aimeat_handbook_get { tier: "settings/<term>" }` | `check:locales` |
| 9 | A skill: node-wide (`src/data/builtin-skills*.ts`) or the owner's registry (`aimeat_skill_publish`) | an AI using the feature | `check:skill-reviews` (for skills that already watch the code) |
| 10 | The appdev pitfalls (`aimeat_appdev_pitfall_report`) when app builders can get it wrong | an AI building an app | none |
| 11 | `docs/catalog.md` for every new file under `docs/` | the documentation check | `check:docs` |
| 12 | A Platform Development Notes document (what shipped, what it cost, what is open) | the next session | none |
| 13 | The TARGET record or the wish: closed in the session that shipped it | Jouni, the wish bucket | none |
| 14 | A decision record for any ruling made while building | every project under the goal | none |
| 15 | `docs/it-adoption/`: the page that states what the feature changes for an operator (a setting, a default, a sign-in method, an outbound connection, a security control, a limit), and its entry in `aimeat/security/it-adoption-reviews.json` when the page now makes claims about a new file | an organisation's IT and security deciding whether to run AIMEAT | `check:it-adoption` (only when a watched file changes, or a named setting or tool is gone) |

Rows 10, 12, 13 and 14 have no gate, so they are the ones that get skipped. Row 5 is never skipped: every new feature gets its feature list row. Row 6 is a question, never a silence, and for platform work only: when the work looks done and before `pnpm ready`, the session proposes the changelog entry (title and summary in en and fi) and asks whether it goes in, and the entry is written only on Jouni's yes, in the same push as the feature: a push of its own is one more CI run (Jouni, 2026-12-20). Read "ask first" as a duty to ask, not only as a limit on writing: read as a limit, it let 17 features from 2026-10-22 to 25 reach main with no entry and no question (Jouni, 2026-10-25). The `note-writer` agent
does 12 to 14 from a commit hash and a list of what was decided.

**Row 15 holds for every change, not only a new feature.** The IT adoption package (`docs/it-adoption/`) stays true to the code: an organisation's IT signs off against it, and one false line costs the whole package its trust. A change to a setting, a default, a sign-in method, an outbound connection, a security control or a limit corrects the page that states it in the same commit; `pnpm check:it-adoption` names the page when the code it watches changes (Jouni, 2026-11-01; moved from CLAUDE.md on 2026-11-15).

## The feature guide itself (row 5)

Review `docs/AIMEAT-Feature-List.md` in the same change. Update its benefit, availability,
limitations and real REST/MCP access where affected. If no guide change is needed, say why in the
change description. Individual application inventories stay in App Catalog.

The Markdown file is the content source for `/v1/everything`, its Markdown mirror,
initial HTML and JSON. Run `cd aimeat` then `pnpm build:everything` after changing it.
`pnpm check:everything` verifies generated-file freshness; it cannot detect a feature
that was never documented. Preserve existing section and feature anchors when editing.
The version and date record a source review, not the live node's configuration or uptime.
