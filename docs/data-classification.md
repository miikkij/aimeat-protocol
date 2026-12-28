# Data classification, the compliance register and the cookie banner

Three optional features an operator turns on when the node's people or the law need them: levels that
decide what an AI may read and what may leave a group, a register of how the node uses AI with the
records of processing beside it, and a cookie consent banner. All three are off on a new node. This page describes them as implemented.
Classification is also the optional profile Classification of the protocol
([AIMEAT Core 2027-01, §5.6](AIMEAT-Core-2027-01.md)), which states what every node that claims it
must do; this page describes how this node does it.

## Data classification

**What it gives.** A record, a file or a workspace row has a level, and the level decides three
things everywhere the node reads it: whether a person is shown it, whether an AI may read it, and
whether it may leave its group (to another organism, or to another node). A person sees and manages
their levels on the Data Wallet page (`/v1/profile?tab=dataWallet`); an operator sets the node's
policy on the admin Security page (`/v1/admin?tab=security`).

### The switch

`classification.mode` (environment `AIMEAT_CLASSIFICATION`) is `off`, `owner` or `all`:

- `off`: nothing is classified and no check reads anything. This is the default.
- `owner`: each person turns it on for their own content in their policy, and each organism for its
  content. Personal content of a person's agents and apps reads the person's switch.
- `all`: on for everyone.

Only an operator changes it, or an operator's agent holding `operator:admin`: on the admin Config page,
with `PUT /v1/admin/config`, or with `PUT /v1/classification/switch`. Every change writes an audit row
that names who made it.

### Levels

The node ships four levels; a node, an owner or an organism can add labels inside them (with an
audience of roles, groups or people) and detection rules:

| Level | An AI may read it | Reads are audited | May leave its group | Lowering it needs a reason |
|---|---|---|---|---|
| `julkinen` (Public) | yes | no | yes | no |
| `sisainen` (Internal) | yes | no | no | no |
| `luottamuksellinen` (Confidential) | with a warning | yes | no | yes |
| `erittain-luottamuksellinen` (Highly confidential) | with a warning | yes | no | yes |

A level's AI visibility can also be `hidden`; none of the shipped levels uses it. A level can also
refuse an outside model (`externalAi: refused`): an AI still reads its content, but only a `local`
model. A `local` provider is one on this machine (a loopback address), or one the operator configures
at an origin listed in `AIMEAT_AI_PROVIDER_EGRESS`, such as the organisation's own GPU server on its
internal network; an owner's own provider counts as local only on loopback
(`aimeat/src/services/ai/providers.ts`). An agent whose model runs elsewhere finds such content absent, an AI call with a model that is
not `local:` is refused (`CLASSIFIED`), and no exception opens it. Only an agent whose runtime report
says `llm: "local"` (`aimeat_agent_runtime_report`) reads it; the node records that claim and cannot
check it. New content gets the policy's default label (Internal).

### Audience caps

A label can have an audience cap (`maxAudience`): the widest audience its content may be given.
The levels, narrowest first, are `private`, `organism`, `signed-in`, `link` and `public`. A change that
makes content wider than its effective label's cap is refused with 409 `LABEL_CAPS_AUDIENCE`, and the
message names the label and the cap; a change that keeps or narrows the audience is never refused.
The effective label of a workspace or an organism caps everything in it. The owner, or an agent
holding `classification:decide`, can make an `audience` exception with a written reason for one item; an
app cannot (`aimeat/src/services/classification/audience-cap.ts`). On a node closed to visitors, `public` and
`link` count as `signed-in`. A consent to everyone (recipient `*`) counts as making each record, file
and board its pattern matches public, so it is refused the same way when one of them is capped; a
consent to a named reader is not (`aimeat/src/services/consent/everyone-cap.ts`).

The shipped levels have default caps: Public none, Internal `signed-in`, Confidential and Highly
confidential `organism` (`DEFAULT_LABEL_CAPS` in `aimeat/src/services/classification/defaults.ts`). A
new node takes them at its first start. A node that ran before keeps what it has: when classification
is on, the operator's Security page offers each cap as one incident, and the operator applies or keeps
each one (`aimeat/src/services/classification/default-caps.ts`).

### Agent clearance

An agent of this node can have a clearance: the highest label it may read
(`PATCH /v1/agents/:name/clearance`, or `aimeat_operator_agent_configure`). Content whose effective
label ranks above it is hidden from that agent and counted. No clearance means no limit. The owner,
or the owner's agent with `agent:permissions`, sets it; the agent never sets its own. An agent
raises or removes another's only when it also holds `agent:permissions-add`, and at most up to its
own clearance (`CLEARANCE_NOT_HELD`). A clearance whose label was deleted hides
everything that has a label. Only agents have one: a personal access token, an ecosystem app and a
visitor from another node are not limited this way
(`aimeat/src/services/classification/clearance.ts`).

### Security class packs (TL, EU and NATO)

The operator switches three packs on from the admin Security page, or with `PUT /v1/classification/packs`
(`aimeat_classification` action `pack_set`):

| Pack | Classes, lowest first | Rank |
|---|---|---|
| `tl` (Finnish security classes, laki 906/2019, VNA 1101/2019) | TL IV Käyttö rajoitettu, TL III Luottamuksellinen, TL II Salainen, TL I Erittäin salainen | 40, 50, 60, 70 |
| `eu` (EU classified information, Council Decision 2013/488/EU, laki 588/2004) | RESTREINT UE / EU RESTRICTED, CONFIDENTIEL UE / EU CONFIDENTIAL, SECRET UE / EU SECRET, TRÈS SECRET UE / EU TOP SECRET | 43, 53, 63, 73 |
| `nato` (NATO Security Policy C-M(2002)49, laki 588/2004) | NATO RESTRICTED, NATO CONFIDENTIAL, NATO SECRET, COSMIC TOP SECRET | 45, 55, 65, 75 |

An EU or NATO class sits above its TL counterpart, as the Ministry for Foreign Affairs' handling guide
for international classified information (2024) pairs them: RESTRICTED with TL IV, CONFIDENTIAL with
TL III, SECRET with TL II, and TOP SECRET with TL I.

Every class: an AI sees it with a warning and only a `local` model (above) reads it, every use is
audited, it never leaves its organism, lowering needs a reason, and it is shown to at most the
organism's members. The need to know is the label's reader list (a group of cleared people). A pack's
rules recognise its markings in upper case ("TL III", "ST II", "KÄYTTÖ RAJOITETTU", "BEGRÄNSAD
TILLGÅNG", "YTTERST HEMLIG", "SECRET UE", "EU SECRET", "S-UE", "EU-S", "NATO SECRET", "COSMIC TOP
SECRET"), never the bare words LUOTTAMUKSELLINEN, SALAINEN, KONFIDENTIELL or HEMLIG. Switching a pack
on copies its rules into the node policy, so a later change to a pack's markings reaches a node whose
pack is already on only when the operator switches it off and on again. "LIMITE" (EU) and "NATO UNCLASSIFIED" are distribution markings, not
classes, and raise content to Internal only. A pack is switched on up to a class (`upTo`); a marking
above it raises content to the highest class that is on. The two highest classes of each pack need
the operator's acknowledgement that this node is not an accredited system (Katakri, Traficom
approval, EU or NATO accreditation), and the compliance report warns for as long as they
are on. Switching a pack off retires its classes with every field kept, so labelled content stays as
protected as it was. Source: `aimeat/src/data/classification-packs.ts`. Policies are kept at three levels, node, owner and organism, and a
lower level can only make the node's policy stricter (`aimeat/src/services/classification/levels.ts`).
Defaults and limits: `aimeat/src/services/classification/defaults.ts`.

### How content gets a level

1. **Detection rules, no model.** The shipped rules raise a record that holds a Finnish personal
   identity code, an API key or a password to Highly confidential, and one that holds an IBAN or an
   email address to Confidential. Rules are keywords or patterns.
2. **A model, only when allowed.** Then, if the policy's AI mode allows it, the current label lets an
   AI read the content, and the daily limits allow, a model judges it: the node's decision model or the
   person's own text model. Personal data is removed before anything leaves the node.

On a write, the rules always run, and the model runs only for the kinds of content the policy names.
On request (`POST /v1/classification/scan`) a few keys are judged at once and larger sets are queued
for the hourly job `core:classification-queue`.

**What an AI may change.** A label a person set is locked. A rule or an AI never lowers a label. The
policy's AI mode decides the rest: `off` refuses, `suggest` (the default) leaves a suggestion for a
person (`POST /v1/classification/label/review`), and `auto` applies a raise at or above the confidence
threshold. An AI that relays the person's own words (`human_said`) counts as the person for a raise; a
lowering still waits for the person.

### The review rule

A person's change to their policy applies at once. An AI's change applies at once only when it makes
the policy stricter. A change that gives anything away waits as a proposal until the person accepts it
(`POST /v1/classification/policy/review`). The policy keeps its recent history.

The owner may let one of their agents decide on its own with the permission `classification:decide`,
which "Full access" does not include. That agent then loosens the owner's policy, accepts or rejects a
proposal or a suggestion, lowers a label, and makes or withdraws an exception, each in the audit log
under its own name and on the owner's account feed. The node's policy needs `operator:admin` as well.
An agent without the permission is answered `SCOPE_DENIED` with the address where the owner allows it.
A detection rule and the node's own classifier never decide.

### Exceptions

A person can allow one thing the policy refuses: content leaving a group, or being sent to an AI, with a
reason and an optional end date (`POST /v1/classification/exceptions`). An agent makes
one only when it holds `classification:decide`. What an app does under the person's credential that gives something away is
recorded as an exception automatically. Exceptions are withdrawn with
`DELETE /v1/classification/exceptions/{id}`, from the Data Wallet or the admin Security page.

### Audit

Shown, used by an AI, refused, changed and excepted reads are written to the classification audit
(`GET /v1/classification/audit`), kept for the policy's audit retention and pruned by a scheduled job.

### Where it is enforced

One component answers every check (`aimeat/src/services/classification/reader.ts`): show, use for an AI
(refused with `CLASSIFIED`), and leave. An anonymous reader is treated as an AI. Federation exits ask
`aimeat/src/services/classification/egress.ts`. Exports leave records under an organism's
classification behind and list them under `left_out`; the account export includes them
([data ownership](data-ownership.md)).

Beside the levels, whoever manages an organism can record which AI may use its material, who allowed it
and until when, for the whole organism or one workspace (`aimeat_ai_permission`,
`/v1/organisms/{id}/ai-permission`). Every AI read of that material follows it, also while classification is
off.

### For an AI

`aimeat_classification` takes every act as an `action`: read and set a label, review a suggestion,
read and set the policy, the audit, a scan, the explorer, the switch, the packs, and exceptions (an AI
lists them, and makes or withdraws one only with `classification:decide`). Routes: `/v1/classification/*` in [openapi.yaml](../openapi.yaml).

## The compliance register

**What it gives.** A record of how the node uses AI: use cases, the systems and models behind each,
its purpose, whose data it touches, and a risk class from a questionnaire (prohibited, high, limited,
minimal; an unanswered use case reads unclassified). A report joins the register to what the node
logged about AI use and names the gaps. Beside it, the records of processing below.

## Records of processing and the documents beside them

**What it gives.** The GDPR record of processing activities (art. 30) and what goes with it, kept by
whoever is the controller: the node's own by the operator, an organism's by its creator or an admin,
an app's by its owner. The operator reads all of them; an organism's members read its own.

| Document | What it holds | Scopes |
|---|---|---|
| `registers` | one register each: type (personal, pseudonymised, anonymised, none), purpose, role, legal basis (art. 6, and art. 9(2) for special data), subjects, data categories, data domains, recipients, processors, transfers, retention, the containers it covers, review date | node, organism, app |
| `processors` | the contract, country, transfer basis, HIPAA BAA and ITAR eligibility the operator adds to each processor; the node lists the AI providers whose prompts leave the machine, mail and hosting itself | node |
| `requests` | data subject requests with their one-month deadline; an account export and an erasure log themselves | node, organism, app |
| `breaches` | personal data breaches with the 72-hour clock (GDPR) and the 60-day one (HIPAA) | node, organism, app |
| `dpias` | data protection impact assessments (art. 35); an item may name an AI use case (`usecaseId`) and carry its fundamental rights impact assessment (`fria`, EU AI Act art. 27) | node, organism, app |
| `tias` | transfer impact assessments of transfers outside the EU and the EEA on standard contractual clauses or binding corporate rules (chapter V) | node, organism, app |
| `anonymisations` | anonymisation assessments of registers typed anonymised: singling out, linkability and inference rated (recital 26) | node, organism, app |
| `lias` | balancing tests: the legitimate interests assessment (art. 6(1)(f)) of a register that names that basis, drafted from the app or the node's register and approved by the app's owner or the operator, or their agent; `AIMEAT_COMPLIANCE_BALANCING_TEST` (`required`, `optional` default, `off`) decides whether a missing one is a gap | node, app |
| `trial` | an app's trial mark, with its end date; a shared trial with no regulated data is asked no balancing test | app |
| `contact` | an organism's privacy contact, who hears when a balancing test of an app shared with it is approved | organism |
| `intermediation` | the marketplace provider's record as a data intermediary (EU 2022/868); `AIMEAT_DATA_INTERMEDIATION` says who the provider is | node, organism |
| `aml` | the declaration of an obliged entity under the EU anti-money-laundering rules (EU 2024/1624); `AIMEAT_AML_MODE` says who is one | node, organism |
| `frameworks` | answers to GDPR, NIS2, DORA, CRA, EAA, DSA, HIPAA and export-control question sets; an unanswered one reads unclassified, never "does not apply" | node, organism |

**Data domains.** A register names the law its data falls under: health, other special categories,
biometric and genetic, children, criminal, employment, payments, public authority, defence and
security-classified, export-controlled, legal privilege and trade secrets
(`aimeat/src/data/compliance-domains.ts`). Each has a floor label, and writing a register raises the
classification of every workspace, organism or app it names to that floor, never lower; a label a
person set lower waits for them as a suggestion. A domain that needs an impact assessment makes a
missing one a gap. What an AI model outside this server gets of a domain's content is the
operator's mode for that domain, in the next section; the floor alone refuses no model.

**Regulated data and outside AI models.** Content is regulated when a register names a domain and
the content is in a container the register names (an organism, a workspace, an app). The
operator's setting `compliance.regulated_ai_modes` (`AIMEAT_COMPLIANCE_REGULATED_AI_MODES`) gives
each domain a mode, as `domain=mode` entries such as `health=local,export-controlled=block`. A domain
no entry names is `notify`, and the setting is empty by default.

| Mode | What an AI model outside this server gets |
|---|---|
| `notify` (default) | the content, as before; each send writes a `regulated` row to the classification audit |
| `protect` | the content with names in name fields (`name`, `firstName`, `etunimi`, `sukunimi` and the like), Finnish personal identity codes, phone numbers, e-mail and street addresses and IBANs replaced by stand-ins such as `[phone-3f9a2c1b]`: an HMAC under a key the server keeps, the same for the same value in the same container. The audit row counts what was replaced. An AI call path that cannot replace the details first is refused |
| `drop` | the content with the same details removed: a detail in a text becomes `[removed phone]` (the kind is named), and a name field is left out of its record. Nothing links two records to one person, and no key is used. The audit row counts what was removed. An AI call path that cannot remove the details first is refused |
| `local` | nothing: only a `local:` model, or an agent whose runtime report says its model is local, reads it |
| `block` | nothing, and a local model neither; a person still reads it on their own screen |

A register can set its own `aiMode`, and the stricter of the operator's and the register's mode
holds, so a register can tighten and never loosen. An `ai-send` exception in the Data Wallet
(`POST /v1/classification/exceptions`) opens `protect` and `drop` (the item goes with its identifying details) and `local`
for its item, and its use is recorded. It does not open `block`: an attempt on block content while an
exception is in force is written as an `exception` row. The modes hold whether classification is on
or off. The operator changes the setting, or an operator's agent holding `operator:admin`. Section 14 of the compliance report (`regulated_ai`) shows the mode per domain,
suggests `local` for health, biometric and genetic, defence-classified and export-controlled data
while their mode is more open, and counts the period's marks: sent, held back and exceptional. The
rows read with `GET /v1/classification/audit?action=regulated` or `aimeat_classification`
(`action: "audit"`, `audit_action: "regulated"`).

Limits: a name inside free text is not found; an app's data is covered in its own namespace
(`eco:<app>#<owner>@<node>`), not what a hosted app writes into its owner's namespace, the same reach
as the floor; a stored file sent to an AI under `protect` or `drop` is refused, not protected; a local model an
agent reports is the agent's claim, which the server cannot check.

**What an app's users see.** An app's data map read (`GET /v1/datamap/apps/{owner}/{filename}`,
`aimeat_datamap_get`) includes `records_of_processing`, each register's title, type, purpose, legal
basis, data and retention, and `privacy_notice`, for the same readers as the map. The App Catalog's
"Where this app puts what" shows them as "Personal data this app keeps".

**Every place, and one entry at a time.** `GET /v1/compliance/docs/{kind}?scope=all` (operator
only; `aimeat_compliance_register_read` with `scope: "all"`) answers every place that keeps that
kind: the installation, each organism and each app, each with its name, `may_write` and its
entries. `PATCH /v1/compliance/docs/{kind}/{id}` with `{ set: {...} }` (`aimeat_compliance_register_write`
with `item_id` and `set`) changes the fields of one entry in one conditional write and keeps the
rest: a register reviewed, a request done or refused (closedAt is filled), a breach reported. A
field set to null is removed and "now" in a date field is the node's clock. The admin Compliance
page opens each row of its records section into that list, and its status actions use the same
PATCH. A processor's `agreement` ({ agreementId, version, status, signedAt }) is the slot the
processing agreements fill. When the agreement with a processor has ended or expired and no newer one is
in force, the processor is a gap again (`processor-without-dpa`), whatever `dpaSignedAt` says about the old
contract; a contract signed after that end closes it.

**Drafts and gaps.** `GET /v1/compliance/draft` returns a filled draft: the node's own registers
(accounts, the sign-in and security log, the consent ledger, the AI usage ledger), an organism's member
register, or an app's register read from its data map. `GET /v1/compliance/gaps` lists what a scope
leaves open, and the operator's report lists every scope's gaps under `processing`.

**Where.** `GET /v1/compliance/catalog`, `GET`/`PUT /v1/compliance/docs/{kind}`, `/draft` and `/gaps`,
with `scope=node|organism|app`, `organism_id`, `app` and `app_owner`. Something acting for a person
needs `compliance:read` or `compliance:write`. An AI uses `aimeat_compliance_register_read` and
`aimeat_compliance_register_write` with the same parts and scope. Not legal advice: the node checks
the documents against its own records and cannot check them against the world.

**Where.** The admin Compliance tab (`/v1/admin?tab=compliance`). Routes, operator only:
`GET /v1/admin/compliance/report`, `GET /v1/admin/compliance/reports`,
`POST /v1/admin/compliance/snapshot`, `GET /v1/admin/compliance/draft`, and
`GET`/`PUT /v1/admin/compliance/usecases` and `/v1/admin/compliance/questionnaire`, and
`PATCH /v1/admin/compliance/usecases/{id}` for one use case. They need
`compliance:read` or `compliance:write`. The operator can also have the report mailed weekly or
monthly to chosen addresses (`/v1/admin/compliance/report-mail`). A person reads their own part with
`GET /v1/compliance/report/mine`. An operator's AI uses `aimeat_compliance_report`,
`aimeat_compliance_register_read`, `aimeat_compliance_register_write` and
`aimeat_compliance_snapshot`.

A monthly job stores the previous month's report and tells the operators. A stored report is kept five
years from its own date by default (`AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS`, 0 is no end), then
deleted, and an erased account's name in it is replaced with the erasure's pseudonym. The public AI transparency
statement (`GET /v1/ai-transparency`) is separate: see [AI transparency](ai-transparency.md).

## The cookie consent banner

**What it gives.** Visitors to the node's own pages choose which cookie categories they allow, and the
analytics tags a person adds to their pages wait for that choice.

| Setting | Environment | What it does |
|---|---|---|
| `cookies.consent_enabled` | `AIMEAT_COOKIE_CONSENT_ENABLED` | turns the banner on (off by default) |
| `cookies.consent_categories` | `AIMEAT_COOKIE_CONSENT_CATEGORIES` | the categories offered; with `necessary` alone no banner is shown |
| `cookies.consent_policy_url` | `AIMEAT_COOKIE_CONSENT_POLICY_URL` | the privacy notice the banner links to |

All three change live on the admin Config page, group Cookies. The banner is the vendored
vanilla-cookieconsent library with English, Finnish and Spanish texts
(`aimeat/src/middleware/cookie-consent.ts`). `necessary` cannot be turned off. Withdrawing analytics
consent clears the listed cookies and reloads the page. A small mark lets the visitor reopen the
choices. The library keeps the choice in its own cookie. A page outside the node's own HTML can load the
banner from `GET /v1/portal/cookie-consent.js`, which answers 404 while the banner is off.

**Analytics.** A person can add Microsoft Clarity or Google Analytics 4 to their public pages
(`PUT /v1/visibility/settings`, or `aimeat_visibility_settings_set`), where the node allows it
(`AIMEAT_ANALYTICS_TAGS`, allowed by default, `aimeat/src/config/visibility.ts`). The banner is off by
default (`AIMEAT_COOKIE_CONSENT_ENABLED`), so on a new node a tag a person adds loads without consent
until the operator turns the banner on or sets `AIMEAT_ANALYTICS_TAGS=false`. With the banner on, the tags wait for consent to `analytics`, and advertising
storage is always denied. With the banner off, the tags load at once and the person is warned. A
browser that sends Global Privacy Control gets no tag at all.
