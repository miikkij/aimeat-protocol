# AIMEAT Platform reference

**Node version:** 5.0.1. Every cluster was read against the code and the [Feature List](AIMEAT-Feature-List.md) on 2027-01-02. That review added three clusters: shared work, rules and records, and between nodes. The version line follows the node at every release.
**Replaces:** the AIMEAT.IO Platform & Ecosystem Specification v4.0 ([AIMEAT-RFC-v4.0-Platform-full.md](AIMEAT-RFC-v4.0-Platform-full.md)), since node 4.0.0.
**Normative base:** [AIMEAT Core 2027-02](AIMEAT-Core-2027-02.md), whose §0.4 lists what it changed from the earlier edition 2027-01. Nothing in this note is normative.

## Answer first

The Platform reference is four parts. Three of them exist already and have their own checks; this note is the fourth.

| Part | Answers | Where it is |
|---|---|---|
| Feature list | What does the node do, and how finished is each part? | [AIMEAT-Feature-List.md](AIMEAT-Feature-List.md), with status markers; it feeds `/v1/everything` |
| API contract | What does each operation take and return? | [openapi.yaml](../openapi.yaml) |
| Tool catalog | Which MCP tools exist, on which surfaces, with which scopes? | the node's tool catalog, served over MCP |
| Architecture note | How is the platform put together on top of Core, and why? | this file |

The v4.0 Platform document went stale in at least ten places in three months, because most of it was a feature inventory written as a specification. The feature list does that job and is kept current. This note keeps only what the feature list cannot say.

## 1. What the platform is

The platform is a node built on Core that adds the product a person uses. A person's own AI does their work through the node, over MCP or with a prompt the person runs in their own chat. The web shows what happened and holds the controls that need a screen. The person owns the data, and every agent and application acts under their consent.

On top of Core the reference node adds these clusters. The last column names the sections of the Feature List that list what each one contains.

| Cluster | What it adds | Core it rests on | Feature List |
|---|---|---|---|
| Hosted applications | Single-file apps served on their own origins, reaching the owner's data only through app grants; a space of the app's own that its users share; an app on a domain of its owner; the served browser libraries and the Design Book | §4.6 app grants, §5 authorization, SEC-06 host-only cookies | §10, §11 |
| Agent fleet | Onboarding steps for each kind of agent, tasks and goals, connectors on the owner's computers, crews, stop and start, refusal reporting | §3.3 agents, §4.3 device authorization, §4.5 agent keys, §9.7 tunnels | §3, §7 |
| Shared work | Teams set up in one call, live documents, HTML pages, groups, intake forms for visitors, calendars and workflows in a workspace | §7 collaboration, §6.4 rows | §6, §8, §13 |
| Compute and AI | Sandboxed server-side extensions, cortex, AI routing across providers with roles and fallback, named AI functions, pictures and speech, the scheduler, workflows, the decision model | §8.4 usage ledger, §8.5 AI resource, §10 provenance | §8, §9 |
| Skills, capabilities and packages | The skill registry, the capability registry with invoke and vouch, install packages and install sets, a package repository for other nodes | §6 records, §5.1 scopes | §6, §8, §14 |
| Commerce | The marketplace (offerings, needs, bids, contracts), checkout, subscriptions, seller payouts, the protocols AI buyers use, invoices and bookkeeping, the pacing pack | §8.2 offers, §8.6 payment interface | §14, §15 |
| Public presence and outside accounts | Portfolio, company addresses, site layout, mail, calendar and social accounts, mail turned into records, attached MCP servers as a gateway | §6.3 visibility, §11.4 MCP | §1, §12, §16 |
| Data out | Data packages read by outside parties that have no account, shared by name, sold on the marketplace, and offered to data spaces over the Eclipse Dataspace Protocol 2025-1 | §5 authorization, §6 records, §8.2 offers | §4, §15 |
| Rules and records | The classifier and the rules that set a classification, the register of AI use, records of processing and agreements the node drafts, regulated data domains, signed proofs of where data is | §5.6 classification, §10 provenance | §17, §24 |
| Between nodes | An account of a partner node's person on this node, one AI connection that works on every linked node, a home computer joined to a node on the internet, folders shared from it, publications to partners | §9 federation | §18 |

### Data out, and data spaces

Every way data leaves the node ends in one of two grants that already exist: a named share (a consent whose recipient is an outside party) or a marketplace contract. The Dataspace Protocol adds no third kind. A data space participant becomes an outside party of the package owner, identified by its DID; an agreement it negotiates is a named share to that party, or for a priced offer a contract the owner approves, because the protocol moves no money. The data plane is the node's own OData and CSV reads, and the token a transfer gives is the party's purpose token, bound to that one share, so ending the agreement, the share or the transfer ends the next read. The protocol endpoints take a participant's credential and never a node session; the owner's side of a negotiation is an agent tool like every other decision.

## 2. The shared living surface

A workspace is a place that people, agents and applications read and change at the same time. Change events keep every open copy current (Core DATA-28), so no participant polls and none of them waits for another. An application generated for a purpose takes the place of a purpose-built protocol feature: a tracker, a board or a booking page is an app over workspace records, not a new part of the protocol. That is why Core stays small and the platform grows in applications.

## 3. Three trust boundaries

- **An application runs on its own origin.** A compromised app never reaches the signed-in page, because session cookies are host-only (Core SEC-06) and an app reaches data only through its grant (Core §4.6). A workspace's HTML page has less: it runs in a sandbox with no origin of its own, on the node's page host, with no network and no grant, inside a frame whose strip it cannot draw over ([runbook](operations/production-deployment.md#the-page-host)).
- **Each layer trusts only the one below it.** An extension owns its storage; cortex trusts the extension interface; an app trusts cortex. No layer goes around the one below.
- **Everything the server fetches passes the outbound check** (Core SEC-04), including what an extension asks for and what the headless browser opens.

## 4. What left Core, and where it is described now

These parts of Core v4.0 are not in Core 2027-02 or in the earlier editions 2027-01, 2026-12 and 2026-11, because a second implementation does not need them to work with an AIMEAT node. The reference node still has them.

| Topic | Where it is described |
|---|---|
| Identity assurance: the EU Digital Identity Wallet, verifiable credentials, the Finnish Trust Network | Feature list §2; [EUDIW status](aimeat-eudiw-integration.md), [credential format](aimeat-vc-spec.md). It may return to Core as an optional profile once the wallet path has been tested with a production wallet. |
| Knowledge packages and links; the librarian | Feature list §5 and §6 |
| Catalogue, directory, discover and invoke | Feature list §14 and §16 |
| Actions, the work queue, agent tasks, disputes, trust scoring and capability verification | Feature list §7 and §14 |
| Service manifests (CSM and MSM) | Feature list §14; [CSM](csm-spec.md) |
| Observability and statistics | Feature list §19; [observability guide](../aimeat/docs/observability-guide.md) |
| CORS inheritance; moderation appeals | Feature list §19 and §13 |

## 5. What moved from the Platform document into Core

| Platform v4.0 | Core 2027-02 (the same sections in 2026-11, 2026-12 and 2027-01) |
|---|---|
| §1.2 App grants | §4.6 |
| §1.3 The host-only cookie rule behind origin isolation | §12 SEC-06 |
| §2 Agent v2 keys, cards and key sets | §4.5, FED-19 |
| §3.3 The metered AI resource (the model, not the provider) | §8.5 |
| §3.6 AI provenance and transparency | §10 |
| §5 Ecosystem application onboarding | §4.4 |
| §8 The payment principles | §8.6 |
| §9 Deprecations | Appendix B |

The rest of the Platform document was inventory, coding advice, screens or product status. Its facts are now in the feature list, the coding guidelines, the skills on the node and the changelog.

## 6. Where to look next

- **What a cluster contains:** the feature list, by section.
- **An exact operation:** `openapi.yaml`, by tag.
- **What an AI can call:** the tool catalog, by surface.
- **Building an agent or an outside application:** the [agent guide](building-an-aimeat-compatible-agent.md) and the [ecosystem application guide](building-an-aimeat-compatible-ecosystem-app.md).
- **Operating one capability:** the skills on the node (`aimeat_skill_list`, `aimeat_skill_get`).
- **Whether the node conforms to Core:** the [conformance evidence](AIMEAT-Core-2027-02-evidence.md).

## 7. How this note stays true

It names no counts, no endpoint paths beyond the feature list's own entry point, no configuration variables, no screens and no release states. Those are in the feature list, `openapi.yaml` and the [configuration reference](b-config.md), which have their own checks. This note is reviewed when a cluster is added or removed, and its version line is updated at every node release.
