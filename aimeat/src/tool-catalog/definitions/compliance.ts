/**
 * @file compliance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for the operator's compliance tools: the node-wide report, and the
 *   use-case register and question set behind it.
 *
 *   FOUR TOOL NAMES, NOT EIGHT. `part` and `action` carry which document is meant, because every name here has
 *   to stay in step across three surfaces — the node MCP, the connector MCP and the CLI dispatch a
 *   fleet daemon actually calls. The smaller the surface, the fewer places parity can quietly break,
 *   and it has broken three times in one week before.
 *
 *   VISIBLE EVERYWHERE, ON PURPOSE. Its nearest sibling, aimeat_admin_organism_ownership, is node-MCP
 *   only — a break-glass a person reaches for once. Keeping the register current is the opposite: a
 *   standing job, and the kind of job an agent should be doing. Locking it to one surface would make
 *   the register a thing you maintain by clicking, which is the failure this whole feature is meant
 *   to avoid on the reporting side.
 * @structure complianceTools — the four definitions
 * @usage imported by catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-05 — aimeat_compliance_report takes `section` ("ai_act"): the node's AI Act status alone
 *     (services/compliance/ai-act-status.ts).
 *   2026-12-05 — aimeat_compliance_report takes organism_id with approvals_export start: one organism of the whole node's export.
 *   2026-12-05 — aimeat_compliance_report takes approvals_export, from, to, max_rows and lang: the whole
 *     node's approvals export (services/approvals-export/ops.ts).
 *   2026-11-21 — A register's `aiMode` (with drop) and the report's `regulated_ai` section (feature audit item 1.3).
 *   2026-11-20 — `app` is the app's name without `.html` (services/app/app-ref.ts).
 *   2026-11-14 — The server's balancing test mode, and an agent approves a test unless its owner keeps the approval.
 *   2026-11-13 — An app's balancing test: the read's part `lia_draft` with `lang`, and the document
 *     kinds `lias`, `trial` (the app's trial mark) and `contact` (an organism's privacy contact).
 *   2026-11-19 — The part `aml` (an obliged entity's declaration and the reviews of the report's aml
 *     findings; services/aml/).
 *   2026-11-01 — The part `intermediation` (the data intermediation notification and the reviews of its
 *     findings), and the report's `data_intermediation` section is named (plan doc-mvwxcas3dom3, D7).
 *   2026-10-29 — The report's `processing.apps` (who can see each app's personal data) and `risk.notAsked` are named.
 *   2026-10-28 — The report names an app that uses AI and no use case names, with its Annex III area; the register draft has an entry for every app that uses AI, its area marked proposed.
 *   2026-10-24 — scope "all" on the read (operator: every place that keeps a part); item_id and set
 *     on the write, one entry changed in place, so value is no longer required (C7.7).
 *   2026-10-23 — The register read and write tools carry the records of processing and the documents
 *     beside them, of the node, an organism or an app (part, scope, organism_id, app, app_owner; plan
 *     doc-mvlftkh9zmc9 C7.1), so caller is owner: an organism's admin and an app's owner use them too.
 *   2026-10-16 — aimeat_compliance_snapshot's description says what the node MCP registration does:
 *     the tool is offered on compliance:write, so listing there takes both words (QA audit F17-01).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.1.0 — 2026-08-23 — aimeat_compliance_snapshot: what the installation has kept, and keeping
 *     one now. The schedule was writing reports nothing could read back.
 *   v1.0.0 — 2026-08-23 — BR-02, ring 1 (node-wide).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

/**
 * The scoped compliance documents, as services/compliance/docs-schemas.ts COMPLIANCE_DOC_KINDS names
 * them. Written here because the catalog imports nothing above utils/ (.dependency-cruiser.cjs,
 * tool-catalog-is-a-bottom-layer); test/unit/compliance-docs.test.ts holds the two lists equal.
 */
export const COMPLIANCE_DOC_KINDS = ['registers', 'processors', 'requests', 'breaches', 'dpias', 'frameworks', 'intermediation', 'aml', 'lias', 'trial', 'contact'] as const;

/** The scope of a records-of-processing document, on the register read and write tools. */
const SCOPE_INPUT = {
    scope: { type: 'string', enum: ['node', 'organism', 'app', 'all'], description: 'Whose document: node (default, the operator\'s), organism (with organism_id), app (with app). "all" is for reading only, by the operator: every place that keeps this part (the installation, each organism, each app), each with its name and may_write. Not for the AI Act parts.' },
    organism_id: { type: 'string', description: 'scope "organism": the organism.' },
    app: { type: 'string', description: 'scope "app": the app\'s name, e.g. crm (its file name crm.html works too).' },
    app_owner: { type: 'string', description: 'scope "app": the app owner\'s account name, when the operator reads another owner\'s app. Absent: your own owner\'s app.' },
} as const;

export const complianceTools = [
    {
        name: 'aimeat_compliance_report',
        description: 'The compliance report: AI activity joined to the written record of what AI is used for, and the difference between them. Defaults to scope="mine" — your owner\'s own slice, which an agent reads with the permission "wallet:read" (the owner in person needs none). scope="node" is the whole installation across every account, and needs the exact permission "compliance:read" plus an account that runs the installation; no wildcard includes that scope. Read `gaps` first — each entry is a model used and mentioned in no entry, an entry with unanswered questions and so no risk class, public content published without a label, an app that says it generates content while the publish check found a disclosure gap, or an app that uses AI by its own statements (its ai:use permission, a declared generation, or its data map) and that no use case names, with `annex3` set to "employment" or "biometrics" when its data map holds such data, a candidate for the high-risk class. Read `not_covered` second, and note the two scopes state DIFFERENT limits: a total without its population reads as coverage. scope="node" also has `processing`: the records of processing of the node, its organisms and its apps, the regulated data domains in use, the framework verdicts, the processors and transfers, the security class packs, and `processing.gaps`, what those leave open; `processing.apps` lists every app with `reach`, who can see its personal data ("none": not kept on the node, "self": only its user, "shared": named people or an organism, "exposed": anyone, its maker or an outside service, "unknown": the data map cannot say), and whether it uses AI. Only "shared" and "exposed" apps, and an app that keeps regulated data (its `domains`: employment, health and the rest) whoever sees it, need a record of processing and a privacy notice of their own. Each use case\'s `risk.notAsked` lists the questions not asked of it: outside an Annex III area only the area and the transparency questions are. Use aimeat_compliance_register_read to see the written record raw, and aimeat_compliance_register_write to change it. Both scopes also have `data_intermediation` (the EU Data Governance Act 2022/868 section): `mode` (the node\'s setting: report, none, node or owners), the provider\'s `notification` record, `findings` (data offerings listed to everyone, contracts with outside buyers, organisms anyone may join that hold data packages, each with a proposal to require approval, priced named shares, outside parties that are persons whose contact the account holds) each with its reason, the regulation it cites and `source` "proposed" until a person reviews it, and `art12`, the Article 12 conditions each with what in this node proves it and a status evidence, check or missing. Your owner\'s slice holds only your owner\'s own findings. Both scopes also have `aml` (section 13, the EU anti-money-laundering regulation 2024/1624): `mode` (the node\'s setting: report refuses nothing, none refuses an organism\'s obliged-entity declaration, owners lets a declared organism do obliged work, node makes the operator an obliged entity), `declarations` (the obliged entities with their compliance officer, manager, deputy and registrations), `findings` (organisms that declared themselves obliged, a missing declaration, incomplete roles, missing registrations, a stale risk assessment, revenue splits that pay others, stablecoin payouts to beneficiaries, agents that may spend money, sellers nobody screened against sanctions, agent work sold for money, accounts selling to everyone) each with its reason, the regulation it cites and `source` "proposed" until a person reviews it, and `obligations`, each with evidence, check, missing or not_applicable; a missing row names what this server does not do yet. When a finding proposes a mode, only the operator changes it: tell the person to ask them. Tell the person a finding is a reading of the regulation, not a legal opinion. Both scopes also have `regulated_ai` (section 14): what an AI model outside this server gets of each regulated data domain (`setting.modes`, notify by default; `setting.suggestions` names a domain whose law suggests only a local model while its mode is more open) and the marks of the period: `marks.sent` (content that went to an outside model), `marks.held` (held back) and `marks.exceptional` (an attempt on block content while an exception was in force: an exception does not open block, and the attempt is marked as exceptional). THE AI ACT STATUS: scope="node" also has `ai_act` (ask for it alone with section "ai_act" when the person asks "what is our AI Act status and what is missing"): one row per obligation of Regulation (EU) 2024/1689, each with `ref.article` (Art. 4 AI literacy, Art. 26(2) human oversight, Art. 26(6) keeping logs, Art. 50 transparency, and the classification of uses and the apps\' own statements), `ref.text` (what the article asks and since when), `status` (evidence, check, missing or not_applicable), `text` (the evidence this node holds), `gap` (what is missing) and `fix` (where it is fixed). The figures are counts: no row names a person. Say what the node holds and what is missing. Never say the organisation complies or is compliant, and tell the person the table is a list of evidence and no legal advice (`note`). One company\'s status for its owner is aimeat_company_list with ai_act. THE APPROVALS EXPORT OF THE WHOLE NODE: with `approvals_export` this tool answers no report; it makes the file an auditor asks for, one ZIP of CSV files that shows where a person approved or declined an agent\'s act on this server: who, when, the verdict and under which rule, for every account and organism, with the subject and the decider\'s note left empty, because the operator reads who decided and not what it was about. "start" queues it (operator account plus "compliance:write"), "status" reads its state and "cancel" stops or removes it ("compliance:read" to read). from and to narrow the rows\' time. It holds at most the node\'s row limit (max_rows names a smaller one): when it is reached the state says so in limit_reached and gives next.to, the `to` to ask the rest with. The node signs the export\'s checksum; checksum.verify_url checks it. The download link goes to the operator in person only. A person\'s own export and an organism\'s are aimeat_trail_list with export.',
        caller: 'agent',
        visibility: agentEverywhere,
        // Not read-only since 2026-12-05: approvals_export "start" queues a file and "cancel" removes one.
        annotations: { title: 'Compliance: Node Report', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // On `admin`: The node-wide compliance report and the two documents behind it. On this surface rather
        // than 'service' because it is the node's own governance rather than anything the node
        // sells, and because the only caller it will ever have is the operator's own agent.
        surfaces: ['admin'],
        input: {
            scope: { type: 'string', enum: ['mine', 'node'], description: 'Whose report. "mine" (the default) is your owner\'s own slice; "node" is the whole installation and is operator-only.' },
            since_days: { type: 'number', description: 'Rolling window in days (default 30). Ignored when month is given.', zod: z.number().int().min(1).max(3650) },
            month: { type: 'string', description: 'A whole calendar month, YYYY-MM. Wins over since_days — a rolling window filed under a month\'s name is wrong in an archive somebody reads later.' },
            section: { type: 'string', enum: ['ai_act'], description: 'With scope "node": answer one section only. "ai_act" is the AI Act status of the whole node: one row per obligation with its article, the evidence the node holds, the gap, and where the gap is fixed.' },
            approvals_export: { type: 'string', enum: ['start', 'status', 'cancel'], description: 'The whole node\'s approvals export instead of the report: start queues it, status reads its state, cancel stops it or removes a finished one. Operator only.' },
            from: { type: 'string', description: 'With approvals_export start: only rows at or after this ISO time.' },
            to: { type: 'string', description: 'With approvals_export start: only rows before this ISO time; the next.to of an export that reached its row limit.' },
            max_rows: { type: 'number', description: 'With approvals_export start: the most rows the export holds, at most the node\'s limit (the default).', zod: z.number().int().min(1) },
            lang: { type: 'string', enum: ['en', 'fi', 'es'], description: 'With approvals_export start: the language of the export\'s summary (default en).' },
            organism_id: { type: 'string', description: 'With approvals_export start: narrow the whole node\'s export to this one organism (its approvals and its decision log). The columns subject and reason stay empty, as in every export the operator makes.' },
        },
    },
    {
        name: 'aimeat_compliance_register_read',
        description: 'Read the compliance documents. TWO GROUPS. (1) The node\'s EU AI Act register, operator-only: part="draft" is the one to start with: the node composes a first draft of the register out of what actually ran, grouped by which agent or app called the model rather than by the model, with each agent\'s own name and description as the entry, and every app that uses AI as its own entry described by its data map, with the models its own calls ran on. Answers read from the record are marked evidence (whether its generated content is public, for an app whether the app is publicly served at all, and for a publisher whether a person reviewed it); an app\'s Annex III area is filled and marked proposed when its data map holds employment or biometric data, with the reason in `proposals`, and a person decides. Entries the stored register already names are not proposed again. Nothing in a draft is stored. part="usecases" is the register as stored; part="questionnaire" is the risk-classification question set — the classes, and each question with the answers that imply each class. The question set is DATA and can be edited without a release. (2) The records of processing and the documents beside them, of a SCOPE: scope="node" (the operator), scope="organism" with organism_id (its members read, its creator and admins keep it; the operator reads every organism\'s), scope="app" with app (the app\'s filename; its owner keeps it, the operator reads it, and the operator names another owner\'s app with app_owner). part="catalog" first: the regulated data domains (health, special categories, biometric, children, criminal, employment, payments, public authority, defence, export control, secrets), each with the classification it raises its containers to; the frameworks (GDPR, NIS2, DORA, CRA, EAA, DSA, HIPAA, export control) with their questions; the label packs; and which scope keeps which document. part="registers_draft" is the node\'s draft of a scope\'s records of processing (the node\'s own registers, an organism\'s member register, an app\'s register from its data map), stored nowhere. part="registers" (GDPR art. 30: type personal/pseudonymised/anonymised/none, purpose, legal basis, data categories, domains, containers, retention, review date), "processors" (node only: the AI providers, mail and hosting the configuration names, merged with the contract, country and transfer basis the operator wrote; with `transfers`), "requests" (data subject requests; an export and an account erasure log themselves), "breaches", "dpias" (impact assessments) and "frameworks" (the answers, with each framework\'s verdict and its obligations) and "intermediation" (node or organism: the data intermediation notification record and a person\'s review of each data intermediation finding of the report) and "aml" (node or organism: an anti-money-laundering obliged entity\'s declaration and a person\'s review of each finding of the report\'s aml section) are the documents as stored. part="gaps" lists what the scope leaves open. (3) An app\'s balancing test (the legitimate interests assessment of GDPR art. 6(1)(f)), scope app: part="lia_draft" says whether the app needs one (and `mode`, the server\'s setting: required makes a missing test a gap, optional asks for nothing, off drafts nothing) and returns the draft of each, with `facts` the server filled from the app\'s register and data map, the question set (in `lang`), and which questions are still open; an app whose data only its user sees, or that is a running trial, needs none and gets none. part="lias" is the tests as stored, each with `standing` (draft, approved, reopened when more people see the data or the app holds new regulated data, review-due) and the addresses of its PDF and Excel file. part="trial" is the app\'s trial mark with its state (none, active, expired, ended). part="contact" (scope organism) is the organism\'s privacy contact. Read before writing, because a write replaces the whole document. Needs the exact permission "compliance:read"; no wildcard includes it.',
        caller: 'owner',
        visibility: agentEverywhere,
        annotations: { title: 'Compliance: Read Register', readOnlyHint: true },
        // The node-wide compliance report and the register behind it. The handler resolves the caller's
        // OWNER and refuses a non-operator, so the word alone gets nobody in; it is here as well because
        // a tool is REGISTERED according to this table, and neither word is carried by any wildcard
        // (SCOPES_OUTSIDE_WILDCARD). Read and write are separate words because they fail differently:
        // reading discloses every account's AI activity, writing changes what the report says.
        scope: 'compliance:read',
        // On `agent` too since 2026-10-23: an organism's creator or admin and an app's owner keep their
        // records of processing through their own agent (plan doc-mvlftkh9zmc9).
        surfaces: ['agent', 'admin'],
        input: {
            part: { type: 'string', required: true, enum: ['draft', 'usecases', 'questionnaire', 'catalog', 'registers_draft', 'gaps', 'lia_draft', ...COMPLIANCE_DOC_KINDS], description: 'Which document to read. The AI Act register: start with "draft". The records of processing: start with "catalog", then "registers_draft".' },
            since_days: { type: 'number', description: 'For "draft": how far back to look for activity (default 30).', zod: z.number().int().min(1).max(3650) },
            lang: { type: 'string', enum: ['en', 'fi', 'es'], description: 'For "lia_draft": the language of the questions and of the sentences the server writes into the draft (default en).' },
            ...SCOPE_INPUT,
        },
    },
    {
        name: 'aimeat_compliance_register_write',
        description: 'Replace one stored compliance document. REPLACES, does not merge: send every entry you want to keep, so read first. To change ONE entry of the records documents (a status, a review date, a notice date) without resending the rest, pass item_id and set instead of value. The records of processing and the documents beside them (part registers, processors, requests, breaches, dpias, frameworks) belong to a scope: scope="node" for the operator, scope="organism" with organism_id for its creator or an admin, scope="app" with app (the filename) for its owner. value is { items: [...] }, except frameworks: { answers: { <framework id>: { <question id>: answer } }, answerSources }. part="intermediation" (scope node, or organism for an organism that runs its own marketplace) holds the data intermediation notification, an item { id, type: "notification", legalName, businessId, notifiedAt?, authorityRef?, euRegisterUrl?, confirmedAt?, scope }, and a person\'s review of a finding of the report\'s data_intermediation section, an item { id: <the finding\'s id>, type: "review", decision: "accepted" or "dismissed", note? }; write a review only after the person decided. "aml" (scope node for the operator\'s own, or organism) holds an obliged entity\'s declaration under the EU anti-money-laundering regulation, an item { id, type: "declaration", legalName, businessId, sector (credit-institution, payment-or-emoney, crypto-assets, investment, insurance, accounting, audit, tax-advice, legal, trust-or-company-service, real-estate, high-value-goods, gambling, crowdfunding or other), complianceOfficer, complianceManager?, deputy?, supervisorRegisteredAt?, supervisorRef?, fiuRegisteredAt?, riskAssessmentAt?, riskAssessmentRef?, scope }, and reviews of the report\'s aml findings in the same shape as above; on a server whose AIMEAT_AML_MODE is none an organism\'s new declaration is refused with AML_NOT_OFFERED, and the person asks the operator. A register with domains raises the classification of the containers it names to the domain\'s floor (only up; a label a person set lower waits for them as a suggestion), and the answer lists each one under `floors`. A register\'s optional `aiMode` (notify, protect, drop, local or block) is what an AI model outside this server gets of its containers\' content when that is stricter than the operator\'s setting compliance.regulated_ai_modes for its domains: protect replaces identifying details first, drop removes them first, local lets only a model on this server read it, block lets no model read it. The stricter of the two holds, so a register cannot open what the operator closed. Mark each answer the node or an AI produced in answerSources as "evidence" or "ai", and the person\'s own as "human". part="lias" (scope app) saves the app\'s balancing tests: value { items: [{ id, registerId, language?: "en"|"fi"|"es", answers: { <question id>: "yes"|"no" }, notes: { <section id or question id>: reasoning }, outcome?: { result: "suitable"|"not-suitable", summary } }] }, starting from part "lia_draft" of the read tool. Leave a question out when the person has not answered it; never answer one for them. The server writes `facts` and the sources itself and saves every test as a draft. To approve, send item_id with set { "status": "approved" } (optionally "review_months") when the person says the test is right: it is approved at once and the record names you as an agent. When the owner keeps the approval for themselves (`ownerApproves` on the test, which only they set), the same call asks the owner instead, and they allow it signed in: tell them the address in the answer. The outcome is the person\'s conclusion, not yours. A register with special category data gets no test (409). On a server whose setting compliance.balancing_test is off, every write of a test answers 409 BALANCING_TEST_OFF. part="trial" (scope app): value { "days": 60, "note": "..." } marks the app a trial from now (1 to 180 days), value { "end": true } says it goes into use; while a trial runs, a shared app with no regulated data is asked no balancing test. part="contact" (scope organism): value { "privacyContact": "<a member\'s account name>", "notifyApprovedLia": true }, who hears when a balancing test of an app shared with the organism is approved. The EU AI Act register is operator-only, and it is two documents. Pass dry_run=true to get back exactly what WOULD be stored, validated, without storing it — show that to the person and let them approve it before the real write. part="usecases" expects { usecases: [...] }; part="questionnaire" expects the whole set with version, classes, defaultClass and questions. Mark each answer in answerSources as "human", "ai" or "evidence": an auditor\'s question is which of the three, and answers that all read as considered would answer it wrongly. A question set naming a class it does not define, a choice question with no options, or a duplicate id is refused rather than stored. Adding a question takes effect on the next report with no release. Saving re-classifies everything: an entry whose answers no longer cover every question becomes unclassified and appears in the gap list. Needs the exact permission "compliance:write" — "compliance:read" is refused here, and no wildcard includes either.',
        caller: 'owner',
        visibility: agentEverywhere,
        // destructiveHint: it REPLACES the document rather than merging into it, so a partial write
        // silently drops every entry the caller did not resend.
        annotations: { title: 'Compliance: Replace Register', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'compliance:write',
        surfaces: ['agent', 'admin'],
        input: {
            part: { type: 'string', required: true, enum: ['usecases', 'questionnaire', ...COMPLIANCE_DOC_KINDS], description: 'Which document to replace.' },
            value: { type: 'object', description: 'The whole document. For "usecases", { usecases: [...] }. For "questionnaire", { version, note, classes, defaultClass, questions }. For registers, processors, requests, breaches, dpias and lias, { items: [...] }. For frameworks, { answers, answerSources }. For trial, { days, note } or { end: true }. For contact, { privacyContact, notifyApprovedLia }. Leave it out when you change one entry with item_id and set.' },
            item_id: { type: 'string', description: 'Change ONE entry instead of replacing the document: the id of the register, processor, request, breach or impact assessment. Use with set. For part "lias" it names the balancing test that set { "status": "approved" } approves (the owner in person may also send set { "ownerApproves": true | false }).' },
            set: { type: 'object', description: 'With item_id: the fields to change, merged into that entry; the rest of the document stays as stored. A field set to null is removed; "now" in a date field (one ending in At) is the node\'s clock. Examples: { "reviewedAt": "now" } marks a register reviewed; { "status": "done" } closes a request (closedAt is filled); { "authorityNotifiedAt": "now" } records a breach notice.' },
            dry_run: { type: 'boolean', description: 'Validate and return what would be stored, storing nothing. Use this to show somebody the result before it goes in.' },
            ...SCOPE_INPUT,
        },
    },
    {
        name: 'aimeat_compliance_snapshot',
        description: 'Operator-only. The reports this installation has KEPT, as opposed to the live one aimeat_compliance_report builds each time it is asked. action="list" is the index, newest first: each entry has an id, a generated_at, and a kind — "monthly" for the one the schedule writes on the first of each month, "manual" for a moment somebody chose to keep. action="read" with that id returns that report exactly as it was stored, which is the point of it: the numbers in it will never change again. action="save" keeps the report as it stands right now and returns its new id; use since_days to say what window it should cover, because a snapshot describes its own period and will be read a year later by somebody who was not there. Reading needs "compliance:read"; saving needs "compliance:write", since it adds a node-wide document to what the installation keeps. On the node MCP this tool is offered only to an agent holding "compliance:write", so an agent that lists or reads kept reports there holds both scopes.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Not readOnly, because action="save" adds a record; not destructive, because it only ever adds
        // one, and a second save in the same minute writes a new version of that minute rather than
        // replacing anything a person would miss.
        annotations: { title: 'Compliance: Kept Reports', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The write word, because its save action adds a node-wide document to what the installation
        // keeps. The handler asks for the read word instead when the action only looks at the shelf.
        scope: 'compliance:write',
        surfaces: ['admin'],
        input: {
            action: { type: 'string', required: true, enum: ['list', 'read', 'save'], description: 'What to do. Start with "list".' },
            id: { type: 'string', description: 'For "read": which stored report, e.g. 2026-08 for a month or 2026-08-23-1930 for a saved moment.' },
            since_days: { type: 'number', description: 'For "save": the window the snapshot covers (default 30).', zod: z.number().int().min(1).max(3650) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
