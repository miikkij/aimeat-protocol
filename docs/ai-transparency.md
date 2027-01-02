# AI transparency on an AIMEAT node

**Audience:** anyone running a node (the project itself runs `aimeat.io`), and any authority who ever
reads this repository. This is an engineering description of who is on the hook and what the software does
about it. It is not legal advice.

From **2 August 2026**, Article 50 of the EU AI Act asks two things of anyone publishing what a model
wrote: tell a person, and mark it so a machine can tell. This node does both at the platform level,
so every app, agent and self-hosted copy inherits the mechanism. **Running the node does not make you
compliant. It makes the compliant path the default path.**

The live statement for a given node is machine-readable at `GET /v1/ai-transparency` (with a `.md`
mirror). This document explains what is behind it.

---

## 1. What this node does for you

### Two marking layers, deliberately

Picking only one is the expensive mistake, so there are two and they fail independently:

| Layer | What it is | Survives |
|---|---|---|
| **Attached** | the mark goes with the document: an `AI-Disclosure` header, a `<meta name="ai-disclosure">`, an `ai-disclosure` attribute on the document element, schema.org JSON-LD, YAML frontmatter on a markdown face | the record being unreachable |
| **Addressable** | a provenance record at its own URL, joined to the content by a SHA-256 of the exact bytes | the served document being stripped |

### The record

Content generated through the node has an `aimeat.provenance/v1` document: which model, which
provider, which principal, which node, when, how much a human was involved, which sources, and the
hash of the exact bytes the statement is about. The published JSON Schema is served per version at
`/v1/schemas/ai-provenance/v1.json`.

Four fields are required (`spec`, `level`, `humanInvolvement`, `generatedAt`), so a caller can
always produce a valid record. The field that decides whether a label is owed is `humanInvolvement`,
and only a step where a person **reads the substance and can reject it** raises it above `none`.
Clicking publish is not that step.

It is served on every plane the node serves that content on: the JSON envelope (`meta.provenance`),
HTTP headers, HTML, markdown, and the MCP and WebMCP tool surfaces.

### Detection, with no account

```
GET /v1/provenance/by-hash/{sha256}   # did this node produce these exact bytes?
GET /v1/provenance/{id}               # resolve a record a label pointed at
```

Public, unauthenticated, rate-limited. This is the Code of Practice's detection access point.

**The scope rule matters as much as the endpoint.** These answer for content that is *publicly
readable on this node right now*. Visibility follows the content, so a record stops resolving
anonymously the moment the thing it describes stops being public. An empty answer is therefore never
an acquittal. **Absence means unstated, never "a human wrote it".**

**The answer lists what the node saw before what somebody declared.** A record of an AI call the node
watched comes first, then the declarations, and one account's records do not fill the page. The
answer says how many records there are (`total`) and whether some are left out (`truncated`). A copy of
public content on this node keeps what its source says and names the source's record.

**And the hash only helps where the node served you the bytes it hashed.** For a memory record, the
value you receive is the value that was hashed, and the lookup works. For a document the node
re-serialises on the way out (a knowledge-package manifest, for instance), you cannot reconstruct
the hashed bytes from the response, so `by-hash` will not find it and you must use the record id from
the `Link` header instead. This is a real limit, not a bug you should keep retrying.

**Several records about the same bytes are an ordinary answer.** Anyone who holds a file can state
something about it. The records of generations this node ran and observed come first, then the
account that stated first before the others, with a few records of each account. `records` shows at
most 20, and `total` says how many there are.

### Files: a clip, a picture, a document you store

A stored file has the record of its bytes. When the node made the bytes (`POST /v1/ai/speak`,
`POST /v1/ai/image`), the file it stores names the record it minted while it watched them, so a
picture stored public or a clip made public in place
(`PATCH /v1/storage/{key}/visibility`, folder paths included) is served from `/v1/pub` with the
`AI-Disclosure` and `Link` headers, and its record resolves for anyone by id and by the SHA-256 of
the file. When you store the bytes yourself, pass the record's id as `ai_provenance_id` (or declare
with `ai_provenance`) on `POST /v1/storage`, a presigned or a chunked upload, or
`aimeat_storage_upload`. The record must describe these exact bytes: an id whose content hash names
other bytes is refused with `PROVENANCE_HASH_MISMATCH`. An agent's upload that says nothing is
stamped by the node, as every other agent write is.

A PNG, JPEG, PDF or CBZ file that leaves the node can take its mark with it:
`POST /v1/provenance/embed` (`aimeat_provenance_embed`) stores a copy with the IPTC digital source type
and the addresses of its records written inside. It is not a signed C2PA manifest.

### The visible label

Where a person reads it, they see the official **EU AI Office icon** plus plain-language text in
English, Finnish or Spanish, at first exposure, and, on the node's own surfaces, a "How this was
made" link to the record. Whether a label is owed is decided on the server when the content is
served: against the content's visibility at that moment and the record's medium. A record keeps the
block decided when it was minted, so content made public later is served with the label it now
owes. The words follow the medium the record states (`mediaKind`: text, image, audio, video, code,
data): a speech clip reads "AI made this audio", never "This text". A surface renders the block it
is served; it never decides it.

### For an app builder, one call

```js
const { content, provenance } = await AIMEAT.ai.complete({ prompt });
AIMEAT.ai.disclose(provenance);   // renders the EU icon + label, both themes, every language of the node
```

The field is `content`. An app that ignores `provenance` keeps working exactly as before.

---

## 2. What it cannot do for you

Read this section before you quote anything from section 1.

- **It does not watermark text.** The node does not sample the tokens; that layer belongs to whoever
  runs the model. What the node does is record how content was made, attributably, and show it.
- **A text mark can be stripped by copying.** Anyone can paste the words somewhere else and the
  in-band mark is gone. The addressable record survives that, which is why both layers exist, but
  nothing here makes text tamper-proof, and we do not pretend otherwise.
- **It marks what it observes or what someone declares.** Content that existed before the node
  started recording has no record, and will not acquire one: a statement about bytes nobody
  witnessed would be a fabrication. Expect a mixed corpus for as long as your node has history.
- **It does not label what other people publish through you and do not declare.** An agent that says
  nothing is recorded as model-written (that default is deliberate), but a principal that lies to the
  node is recorded as having said what it said, attributed to it.
- **Running it does not make you compliant.** See section 3.

---

## 3. Which hat are you wearing?

Three distinct legal persons commonly touch one piece of content here.

**You are a deployer, by default.** You run the systems on your node. Article 50(4) (deepfakes and
text on matters of public interest) applies to the account that publishes, which on a multi-tenant node
is often an owner rather than you. Autonomous publishing (a scheduled agent job that writes and
publishes with nobody reading the substance) is precisely the case the editorial-control carve-out
does *not* cover.

**You become a provider** when you put your own name on a generative system: a published app whose
function is to generate text or images, a masthead that publishes generated articles, or a node
feature you brand as your own. **Plugging in a local model does not change who the deployer is, but it
does move the Art. 50(2) marking duty for the raw generation onto you**. With a hosted model that
duty is the vendor's.

**The model vendor** owns the marking duty for the raw generation when you reach a hosted model. That
is why `generator.upstreamMarks` exists in the record: a downstream provider may rely on an upstream
mark while staying responsible for it.

**The open-source project itself is not an AI system.** Publishing infrastructure code creates no
Article 50 duty. The duty attaches to whoever *runs* a node and *publishes* with it.

---

## 4. Your own supervisor

The AI Act market-surveillance authority follows from where the **operator** is established. There is
no safe default to ship, so the node reports it as unstated rather than guessing.

For `aimeat.io`, whose operator is established in Finland, it is **Traficom** (Liikenne- ja
viestintävirasto). Yours depends on where you are established, and the node does not guess it.

This is **not** the data protection authority. Naming that one here would put a false statement into a
compliance artefact, which is why the two are in two different config fields:

```bash
AIMEAT_AI_SUPERVISORY_NAME="Liikenne- ja viestintävirasto Traficom"   # AI Act market surveillance
AIMEAT_AI_SUPERVISORY_URL="https://www.traficom.fi"

AIMEAT_OPERATOR_SUPERVISORY_NAME="Office of the Data Protection Ombudsman"   # GDPR: a different regulator
AIMEAT_OPERATOR_SUPERVISORY_URL="https://tietosuoja.fi"
```

**Name the right legal person while you are here.** `AIMEAT_OPERATOR_NAME` appears in the transparency
statement and the privacy pages. If a company runs the node, that company's name and business ID
belong there. A limited company's identifiers are not personal data, and a natural person's home
address in a public compliance artefact is both the wrong legal person and unnecessary personal data.

---

## 5. Configuration

Every knob has a safe public default. All are documented in `.env.example`.

| Variable | Values | What it governs |
|---|---|---|
| `AIMEAT_AI_PROVENANCE` | `true` (default) · `false` | Whether records are minted at all. `false` is a local-dev convenience, **not** a compliance option: a node that generates and publishes owes the marking whether or not it kept a record. Since 4.0.0 a node on the `public` security profile records provenance whatever this says; only a local node can switch it off (`aimeat/src/config/ai-label.ts`, Core 2027-02 PROV-07). |
| `AIMEAT_AI_PROVENANCE_DETAIL` | `full` (default) · `minimal` | What a **public** surface *serves*. It never reduces what is stored, and the owner always sees the whole record. `minimal` serves the four required fields plus the disclosure block, for when a pipeline name or a source list would reveal something commercial. |
| `AIMEAT_AI_LABEL_PUBLIC` | `strict` (default) · `light` · `off` | How eagerly a **visible** label is shown. Presentation only: the record, the headers and the machine planes are unaffected. `off` is refused on a node on the `public` security profile and becomes `strict`; an unknown value is `strict` too. |
| `AIMEAT_AI_COP_SECTIONS` | empty (default) · `2` · `1,2` | Which sections of the Code of Practice **your organisation** signed. Empty means the statement reports you as not a signatory. Set it only once the AI Office has confirmed your signature: it is a public compliance claim, not a feature flag. |
| `AIMEAT_AI_COP_SIGNED_ON` | ISO date | When it was signed. A signature without a date is the part a reader cannot check, so `aimeat validate` warns when sections are set without one. |

**Minting is maximal, unconditionally.** At the point of generation the node already knows the model,
the provider, the principal, the node id, the timestamp and the content hash, so it always records
them. Never store less; sometimes serve less. That split is what keeps a completeness score
comparable between nodes.

**`strict` deliberately over-labels.** It also labels what Article 50 exempts (content a person held
editorial control over, or a publisher declared not to be of public interest), and the record's
`disclosure.reason` then reads `policy` rather than an article. Under-labelling is the violation;
over-labelling costs an icon.

**`off` is refused on a public node.** A node whose resolved security profile is `public` runs
`strict` regardless and says so in the startup posture warnings. Quieting a compliance mark is a
localhost convenience and the software will not let it leave localhost.

---

## 6. Do not strip the markings

This section exists because of a specific requirement, and saying so is the point.

The EU **Code of Practice on Transparency of AI-generated Content**, Measure 1.2(b), asks a provider
to discourage downstream removal of markings. Because AIMEAT is **MIT-licensed**, we cannot and will
not add a licence term restricting what you do with the code, and the Code accepts **alerting users
in the documentation** instead. **This paragraph is that alert, and it is the reason this file has to
exist.**

So, plainly: if you fork or run this node, **do not remove the marking or labelling code, and do not
configure it away on a public deployment.** The markings are what let a reader find out how something
was made. Stripping them does not make your content compliant; it makes it unattributable.

If you deliberately run without them, say so on your own node. Silence reads as a claim.

---

## 7. If someone reports unlabelled AI content

Anyone with an account on the node can report content that should have a label and does not
(`POST /v1/flags` needs a sign-in and the `social:write` permission). Where the operator set
`AIMEAT_PUBLIC_REPORTS=true`, a person with no account can report it too, on the page `/v1/report` or
with `POST /v1/reports`. A visible label links to its own provenance record, and that record id is
what to report.

```
POST /v1/flags
{ "targetType": "ai_provenance", "targetId": "<record id>", "reason": "undisclosed_ai" }

POST /v1/flags/{flagId}/appeal      # appeal a decision
```

`targetType` also accepts, among others, `app` (`owner/filename`) and `memory` (`gaii::key`). Reports reach the node
operator's moderation queue (the one that already has reviewers, an auto-hide threshold and an
appeal path), and an organism admin for organism content. It is deliberately not a second inbox: a
new address would look like a procedure without being one.

An operator can see the shape of their own node's corpus, including public content that has no
label, at `GET /v1/admin/ai-transparency-report`. An account can see its own at
`GET /v1/ai-transparency/mine`.

---

## 8. What we do not claim

Discipline for this repository, the project's marketing and its listings, and worth adopting for
yours:

| Do not say | Say instead |
|---|---|
| "AIMEAT is EU AI Act compliant" | "AIMEAT implements the Article 50 transparency mechanisms on the node's own surfaces, and gives builders the primitives to meet their own obligations." |
| "All AI content on AIMEAT is watermarked" | "Content generated through the node has a machine-readable provenance record and a visible label at first exposure." |
| "We are certified" | "We follow the Code of Practice's layered-marking approach." |
| "Your app is compliant because it runs on AIMEAT" | "Your app inherits the marking and labelling primitives; the deployer duties for what you publish remain yours." |

One trap the Commission states explicitly: **using the EU icons says nothing about being a signatory**
of the Code of Practice, and must never be presented as if it did.

`aimeat.io` **is** a signatory, as of 1 August 2026 (confirmed by the AI Office on 5 August 2026), and
of **Section 2 only**: labelling deep fakes and AI-generated and manipulated published text, the
deployer commitment. **Section 1 is deliberately not signed**: the node does not run the generative
models, so imperceptible marking of model output is not a layer it is in a position to provide, and
`marking.text_watermarking` says so on the same document.

Two things follow, and both are load-bearing:

- **Say "Section 2", never "the Code of Practice".** A bare "we signed the Code" lets a reader infer
  the watermarking commitment we explicitly declined. `/v1/ai-transparency` publishes `sections`,
  `signed_on` and `not_signed` with the reason, in that spirit. Copy it in marketing and listings.
- **This is configuration, not a property of the software.** The signature belongs to *Overscale
  Solutions Oy*, not to the code, and this repository is MIT-licensed. So the value is in
  `AIMEAT_AI_COP_SECTIONS` / `AIMEAT_AI_COP_SIGNED_ON`, empty by default: a node someone else runs
  reports `signatory: false` until its own operator signs and sets it. A `true` written into a source
  file would publish our compliance claim from their node.

```bash
AIMEAT_AI_COP_SECTIONS="2"          # empty (the default) = not a signatory
AIMEAT_AI_COP_SIGNED_ON="2026-08-01"
```

---

## See also

- `GET /v1/ai-transparency`: the live, machine-readable statement for a running node
- [AIMEAT Core 2027-02 §10](AIMEAT-Core-2027-02.md) (unchanged since 2026-11): the normative description of the record, its carriers, detection and the posture, normative since node 4.0.0 (before it, [RFC v4.0 Platform §3.6](AIMEAT-RFC-v4.0-Platform-full.md))
- [`openapi.yaml`](../openapi.yaml): the canonical API contract
