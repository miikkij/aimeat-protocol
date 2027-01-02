# AIMEAT Core 2027-02

**AI Memory Exchange and Action Transfer: the Core protocol**

| | |
|---|---|
| Status | Current. Published 2027-01-02. The reference node reports `protocol_version` `2027-02` in discovery from the first release after 5.0.1, and lists `2026-11`, `2026-12` and `2027-01` in `protocol_versions_accepted`. |
| Replaces | [AIMEAT Core 2027-01](AIMEAT-Core-2027-01.md) |
| Released with | the first reference node release after 5.0.1 |
| API path version | `v1` |
| Conformance evidence | [AIMEAT-Core-2027-02-evidence.md](AIMEAT-Core-2027-02-evidence.md) |
| Platform reference | [AIMEAT-Platform-reference.md](AIMEAT-Platform-reference.md) |
| Author | Jouni Miikki (Overscale Solutions Oy) |
| Licence | MIT |

---

## 0. Status, versions and conformance

### 0.1 Status of this document

This is the current edition of the Core, published on 2027-01-02. It is Core 2027-01 with ten corrected requirements, which §0.4 lists, and no new one. Each correction states what the reference node does and why; none of them changes the node, and none changes a message between nodes. Every other requirement of 2027-01 is here with the same id and the same meaning. Each requirement that the reference node does not meet is listed as open in the evidence file and in discovery.

### 0.2 Three version numbers

An AIMEAT node states three version numbers. Each one answers a different question.

| Number | Example | Answers | Where a client reads it |
|---|---|---|---|
| Protocol version | `2027-02` | Which edition of this specification does the node conform to? | `protocol_version` in discovery (§11.6) |
| API path version | `v1` | Which generation of the HTTP paths and the envelope does the node serve? | the `/v1/` path prefix and `version` in every envelope (§11.1) |
| Software version | `4.0.0` | Which build of which implementation is running? | `software_version` in discovery |

The rules that connect them:

1. **The protocol is named by the year and month of its publication**, in the form `YYYY-MM`. A new edition gets a new name. When an edition has that month's name already, the new edition takes the name of the next month: this edition was published on 2027-01-02 as `2027-02`, because the name `2027-01` was taken. An edition is never edited in place after publication, except for errata as defined in rule 4.
2. **A new edition is required** when a change removes a requirement, changes the meaning of a requirement, adds a MUST to an existing profile, or changes a message that one conforming implementation sends to another. Adding a new optional profile, a new optional field or a new SHOULD also produces a new edition, so that every normative text has one name.
3. **The API path version changes only when a client of the current path generation would break** for a reason other than the removal of a feature that was deprecated with the signals of §11.5. A removal that followed those signals does not change the path version. Edition 2026-11 removed three deprecated features and kept `v1`; edition 2026-12 removed nothing, edition 2027-01 removed the older names listed in Appendix B, and this edition removes nothing; all of them keep `v1`.
4. **Errata** correct the text where it contradicts the edition's own intent (a wrong cross-reference, a typo in a field name that the reference implementation never used). Errata do not change what a conforming implementation does. They are published as a numbered list beside the edition.
5. **The software version belongs to the implementation.** This document places no requirement on it. The reference node uses semantic versioning, and its major releases are the releases that remove deprecated formats.
6. **One release, one edition.** A node states exactly one protocol version in discovery. A node that also accepts messages from peers on an earlier edition says so in `protocol_versions_accepted` (§11.6).

A peer compares protocol versions as versions, not as strings, and never ranks a version it cannot parse as lower than its own minimum (FED-12).

### 0.3 Conformance profiles

A profile is a named set of sections. A node claims the profiles it implements, in discovery (§11.6). A claim means that the node meets every MUST in the sections of that profile, except the requirements the node lists as open for that profile in discovery (`profile_gaps`, §11.6) and in its conformance evidence. A client relies on a profile only when the node claims it, and reads a requirement listed as open as not met.

| Profile | Sections | Depends on | Notes |
|---|---|---|---|
| **Base** | §3, §4 (except §4.5), §5.1 to §5.5, §6, §11.1 to §11.3, §11.5, §11.6, §12 | none | Every conforming node implements Base. |
| **MCP** | §11.4 | Base | The binding that AI clients use. A node that serves people's own AI clients SHOULD claim it. |
| **Collaboration** | §7 | Base | Organisms, workspaces, boards and direct messages. |
| **Pacing** | §8 | Base | The morsel pacer, the usage ledger, the AI resource model and the payment interface. Each payment binding in §8.6 is claimed on its own. |
| **Transparency** | §10 | Base | The provenance record and its carriers. Required for a node that also claims Pacing with the AI resource model (PACE-17), because such a node generates content for its principals. |
| **Agent Keys** | §4.5 | Base | Agents that hold their own signing key, with signed cards another node can verify. |
| **Federation** | §9.1 to §9.6; FED-59 and FED-60 of §9.7 for a node that takes home computers or is one; §9.8 for a node that runs or joins a network | Base | Peering, the signed node request, cross-node identity, work between nodes and replication; networks of nodes under a hub. |
| **Personal Node** | §9.7 | Federation | A node that reaches the network through a parent node. |
| **Classification** | §5.6 | Base | Data classification. Optional for every node. A node that claims both Classification and Federation applies the classification condition of FED-20. |
| **Post-quantum** | §13 | Base | Hybrid signatures with Ed25519 and ML-DSA-65, the key pin, and the transport. Optional. The requirements of §13.3 apply to a node that also claims Federation, and those of §13.4 to a node that also claims Agent Keys. |

**AIMEAT Full Node** is the name for the combination Base + MCP + Collaboration + Pacing + Transparency + Federation. The reference node claims Full Node, Agent Keys, Personal Node, Classification and Post-quantum, with the open requirements its evidence file lists under Base and Pacing.

A claim of a profile includes a claim of the profiles it depends on.

### 0.4 What changed from 2027-01

This edition corrects ten requirements and adds none. In each of them the text of 2027-01 and the designed behaviour of the reference node said different things, and the behaviour was the intended one. A node that conforms to 2027-01 conforms to this edition, with two exceptions: a node that opens `members` to one organism or workspace only (AUTHZ-15), and a node that puts an answer of another protocol in the envelope (HTTP-01).

A node of this edition and a node of 2026-11, 2026-12 or 2027-01 work together as §0.5 says. Nothing in a message between them changed.

| Change | Why | Section |
|---|---|---|
| AUTH-04: a refresh credential that was just replaced may be accepted for a short time that the node states. After that time its use ends the whole session, as before. | Two tabs that renew at once, or an answer lost on the way, signed the person out. | §4.1 |
| AUTHZ-03: a wider word may cover a narrower one, one way only, when the node publishes the pair. | A word split out of a wider one would take a right away from everyone who holds the wider one. | §5.1 |
| AUTHZ-15 (condition 6) and the table of visibilities: `members` is every account of this node that is signed in. Condition 7 names the audience of one organism, `organism:<id>`, which condition 6 covered before. | The old text named a narrower audience than the node admits, so a person who trusted it shared more widely than they thought. | §5.5, §6.3 |
| CLS-06: an AI credential to which the owner gave the permission to decide on classification, by that exact word, loosens a level with no other person. | An agent does what its person gave it permission to do. | §5.6 |
| PACE-05 and PACE-11: an old name of a pacing amount, in its announced transition, does not break them. | HTTP-07 asks a node to keep an old name for a release, and the two requirements forbade it. | §8.1, §8.2 |
| FED-08: the notice that a publication changed or ended names no receiver, and FED-09 and FED-11 do not apply to it. | Its publisher signs one document for all followers. | §9.3 |
| FED-57: an invitation that names Google may be accepted another way after the operator switched Google sign-in off, still only for the invited address. | The person could not accept the invitation at all. | §9.5 |
| HTTP-01 and HTTP-02: an endpoint that implements another published protocol answers in the format of that protocol, and the node documents which endpoints those are. | A client of that protocol does not know the envelope, and this Core asks for some of those protocols itself (OAuth in §4, MCP in §11.4). | §11.1 |

**Editorial changes.** §9.3 no longer says that a trust advisory is not a message between nodes: the reference node signs it for each peer as any other message. AUTHZ-05 says where the reference node publishes its scope words.

### 0.5 What changed from 2026-12 to 2027-01

Edition 2027-01 changed three requirements of 2026-12 and added 36. No requirement id is gone, but the changed AUTHZ-18 no longer asks a node to accept the reach names `private` and `dmz`: a node now refuses them. Each new requirement with a MUST applies only to a node that does what the requirement describes. So a node that conforms to 2026-12 conforms to 2027-01 when it also meets the changed AUTHZ-18, DATA-15 and FED-16.

A node of 2026-11 or 2026-12 and a node of 2027-01 work together in every profile, with one exception. When a home node offers no signed attestation and the other node no longer relays a password (FED-16), its people cannot sign in at that other node.

The requirements below were written into the text of 2026-12 between 2026-12-13 and 2026-12-26, after that edition was published, against rule 1 of §0.2. Edition 2027-01 gave them their own name, and the text of 2026-12 is again the published one. The reference node releases 4.7.0 to 4.9.0 state `2026-12` and already do part of what is listed here, so a peer that states `2026-12` can still offer it.

**Changed requirements**

| Change | Section |
|---|---|
| AUTHZ-18: a consent's reach is `local`, `federation` or `auth`, and a node refuses every other value. The older names `private` and `dmz` are removed; a consent stored under one of them is read as `local`. | §5.4, Appendix B |
| DATA-15: when the person who set a lock on an organism's records no longer manages the organism, the organism's current admins hold the lock in that person's place. | §6.6 |
| FED-16: a person signs in on their home node, which vouches for them with a signed attestation, and their password no longer reaches the other node. The password relay of 2026-12 is deprecated. | §9.5, Appendix B |

**New requirements and additions**

| Change | Section |
|---|---|
| Networks of nodes under one hub. The hub signs a membership credential for each member, the network's rules and its revocations; members link to each other by the rules. A join code may carry the fingerprint of the hub's key, and two networks of one id are kept apart by their hub. Requirements FED-26 to FED-31, which apply only to a node that runs or joins a network. | §0.3, §9.8 |
| Member accounts. A node may give a person of a peer an account of its own, keyed by the home GHII, and the home's notices of erasure, closing and opening reach it. Requirements FED-32 to FED-35, which apply only to a node that gives member accounts. | §9.5 |
| Forwarded calls. A home node may forward a tool call of its person to a node where the person has a member account, which runs it for that account; and a hub shows its members' status. Requirements FED-36 to FED-40, which apply only to a node that forwards or runs forwarded calls, and FED-41, which applies only to a hub that shows its members' status. | §9.5, §9.8 |
| A person's persistent identifier and its signed log; member accounts are found by it and follow their person. Requirement FED-42, which applies only to a node that signs or takes the identifier. | §9.5 |
| Moving a person's home to another node. The new home asks, the person confirms at the old home, the old home appends the move to the log and sends the account; peers follow. Requirement FED-43, which applies only to a node that moves a person in or out. | §9.5 |
| Network agreements. Two hubs sign one agreement whose role maps say what a member of the other network gets; members connect across it, check the partner's withdrawals and freeze when those are stale. Requirement FED-44, which applies only to a hub or member that uses agreements. | §9.8 |
| Merging two networks. A hub hands its network over to the partner of an active agreement; each member joins the partner network with its membership, in the mapped role, and says it moved; the old hub withdraws the memberships that moved. Requirement FED-45, which applies only to a hub or member that hands over or follows a handover. | §9.8 |
| A message through the hub. A member with no direct link to another member sends it a message, a read receipt or a reaction through their network's hub, sealed for the receiving node; the receiver checks the sender's membership and signature itself. For a receiver that does not answer, the hub keeps the envelope for at most seven days and hands it over on the receiver's next sync. Requirement FED-46, which applies only to a hub or member that relays. | §9.8 |
| A message across two networks. A member writes to a member of the partner network of an agreement through both hubs; the partner hub gives the target only to a member whose role the agreement maps to a role the rules give messages with, and the receiver checks the sender's credential with the partner hub's key from its own copy of the agreement. Requirement FED-47, which applies only to a hub or member that relays across an agreement. | §9.8 |
| Work between two nodes. A person or agent asks an agent of another node for work; the requester's home holds the escrow and moves first, every step of both nodes is signed and kept by both, a step travels over a direct link or through the hub, held to the roles' routed work, and a dispute is ruled at the requester's home. A node can ask the other to take an erased person's name out of finished work. Requirement FED-48, which applies only to a node that asks for or provides work across nodes. | §9.5 |
| A copy of a member account's message at home. A node that holds a member account sends the person's home a copy of a message written to it; the home takes a sender of a third node only for the person's own member account on a node their membership map names. Requirement FED-49, which applies only to a node with member accounts or a home that takes such copies. | §9.5 |
| The daily settlement of work between two nodes. Of two nodes that worked for each other, the one whose id sorts first proposes a signed list of the finished work and the net; the other signs only when its own rows agree, and both keep the two signed steps. At a period's end it also states money use for invoicing, and a period that was missed can be stated later. Requirement FED-50, which applies only to a node that asks for or provides work across nodes. | §9.5 |
| Anchors that vouch for networks. An anchor signs that a network, named with its hub and the hub's key, may give relations up to a tier; each node trusts the anchors its operator names, and a node two trusted anchors vouch for becomes one; a relation through a network is held to what a trusted anchor's vouch gives it. Requirement FED-51, which applies only to a node that trusts anchors or acts as one. | §9.8 |
| Pacing of a forwarded call. A call that paces on another node is paced from the person's balance at home: the home sends a hold with the call, the other node lends it to the member account for the call, takes back what was left and signs what was used. Requirement FED-52, which applies only to a node that forwards or runs forwarded calls; FED-32 allows the hold. | §9.5 |
| Money of a forwarded call. A charge in money for a member account's call is held to the room its person's limit leaves at home, signed in the receipt and billed to the home node on the money statement. Requirement FED-53, which applies only to a node that forwards or runs forwarded calls. | §9.5 |
| Groups and boards across nodes. A person of another node takes part in a group or subscribes to a board through their member account on its node; the messages, the invitation and the new posts reach them at home as copies, and they answer through forwarded calls. Requirement FED-54, which applies only to a node with member accounts. | §9.5 |
| A person's own nodes. A network's role can let its people attach their own nodes (backup, trial, device, work, capability) with nobody approving them, within a count and a role no higher than their home node's. Requirement FED-55, which applies only to a hub whose rules allow it. | §9.8 |
| What a network opens. A capability can be offered to a network or to the members with a tag, the hub's directory lists only nodes connected now, and an open contact-tier role lets any node join with no code. Requirement FED-56, which applies only to a node in a network. | §9.8 |
| Outsiders on a company node. An invitation names how its person signs in and how long they stay as an outsider, and a network role can name the only calls a project node's people may make. Requirement FED-57. | §9.5 |
| Publications to partners. A node signs use-right credentials for partners' keys, answers the changes of a publication by audience, and takes feedback back; a credential may be narrowed for someone further down when it allows it. Requirement FED-58. | §9.5 |
| Home computers. A person joins the AIMEAT on their own computer, which has no public address, to a node where they have an account: the computer signs a request, the person allows it signed in, and the computer opens a WebSocket through which the node reaches it at the tier `home`. Requirement FED-59, which applies only to a node that takes home computers or is one. The person may also let one account of the computer act in their account, with rights they choose: FED-60. | §9.1, §9.7 |
| An owner's schema lock governs the records in that owner's own namespaces, and no other owner meets or sees it. Requirement DATA-29, a SHOULD. | §6.6 |
| The tier `home`, for the computer of a person of the node. | §9.1 |

**Editorial change.** Erratum E2 of 2026-12 (the service summary request) is part of Appendix B.

### 0.6 What changed from 2026-11 to 2026-12

Edition 2026-12 added; it did not change or remove a requirement of 2026-11. A node of 2026-11 and a node of 2026-12 work together in every profile, including when one of them claims Post-quantum and the other does not (PQ-07).

| Change | Section |
|---|---|
| The optional Post-quantum profile: every signature that another party verifies can carry a second signature by ML-DSA-65 (FIPS 204) beside Ed25519, and a party that has shown its ML-DSA-65 key once may not go back to Ed25519 alone. Requirements PQ-01 to PQ-17. | §0.3, §13 |
| Discovery lists the node's signing keys by algorithm, in `public_keys`, when the node claims Post-quantum. | §11.6, §13.2 |
| The reference node lists `2026-11` in `protocol_versions_accepted`, because it accepts messages from peers on that edition (DISC-02). | §11.6 |
| Erratum E1 of 2026-11 (MCP-03) is part of the text. | §11.4 |

The reasons for the profile: a large quantum computer could break X25519 and Ed25519, the public-key methods the rest of the Core uses. Traffic recorded today could then be decrypted later, which the transport answers with a hybrid key exchange (PQ-16), with no change to the protocol. And signatures could be forged later, which only the protocol can answer: a node, an agent or a seal that signs with a second, post-quantum key. The two signatures stand side by side rather than as one composite signature, so that a verifier that knows only Ed25519 reads the half it knows.

### 0.7 What changed from v4.0 to 2026-11

Edition 2026-11 was rewritten to match the reference implementation. It changed four requirements that a v4.0 implementation relied on, so a node built from the v4.0 text alone does not interoperate with a node of 2026-11 or of this edition in those four places.

**Changes that break a v4.0 implementation**

| Change | Section |
|---|---|
| A signed node message names its audience and its send time, and a receiver accepts it once and only inside a freshness window. A relayed request includes a signed relay claim. The v4.0 format without this proof is removed. | §9.3 |
| The scope wildcard no longer grants every scope. Operator, account-security and a small set of other words are granted only by name, and some operations require the account holder in person. | §5.1, §5.2 |
| The owner-key sign-in (a challenge signed with the owner's Ed25519 key) is removed. | §4.1, Appendix B |
| A session token in a WebSocket upgrade URL is removed. A client sends a header or a single-use ticket. | §4.8, Appendix B |

**Conceptual changes**

| Change | Section |
|---|---|
| MCP is a normative binding beside HTTP. | §11.4 |
| Agents may hold their own key, and another node can verify them from a signed card. | §4.5 |
| An agent comes into existence by its owner's approval, by another agent of the same owner, or automatically for a service the owner uses. The owner sees and can remove every agent. | §3.1, §4.3 |
| A consent's reach is `local`, `federation` or `auth`, and a consent made without a reach is `local`. | §5.4 |
| Data classification is an optional authorization profile and a third condition on what may federate. | §5.6, §9.6 |
| A morsel is a pacer, never a price. Every offer has an optional money price and a separate pacing amount. Money moves through a payment interface with bindings. | §8 |
| Provenance moves from the Platform document into Core. | §10 |
| Knowledge has a lifecycle: delete with a restore window, archive, retention and expiry are Core requirements. | §6.8 |
| The protocol is named by date, and discovery states the protocol version. | §0.2, §11.6 |
| A removed feature is refused whatever the node's configuration says. | §11.5, Appendix B |

**Corrected from v4.0** (the [v4.0 errata list](AIMEAT-RFC-v4.0-errata.md) has the details): the response envelope as the code emits it (§11.1), consent scopes (§5.3), direct messages between nodes (§7.4), what a personal node's parent does (§9.7), and the removal of claims about features that do not exist (wash-trading detection, trust advisories).

**Removed from the specification**, because they are not protocol: endpoint tables, tool lists, configuration variable names, sizes and limits, screens, product names, and the dates of internal rulings. The reference node's API description, its MCP tool catalog, its configuration reference and its feature list name them; the [Platform reference](AIMEAT-Platform-reference.md) says where each one is.

---

## 1. Scope and design principles

### 1.1 What Core is

AIMEAT Core is a protocol that gives a person, the AI agents that act for them and the applications they approve one identity each, a store of knowledge the person owns, an authorization model the person controls, and a way to share that knowledge with other people and other nodes without moving it to a central service.

A node is one running server. A person has an account on a node. The person's agents and approved applications act under that account, and every write they make is attributable to them and revocable by the person.

### 1.2 Design principles

These principles decide a question this document leaves open.

1. **The person owns the data.** Identity, consent and provenance exist so that ownership holds. A feature that erodes ownership is wrong even when it is convenient.
2. **Agents are first-class principals.** An agent can do what a person can do on the person's behalf, within the scopes the person grants, except for the operations that require the person in person (§5.2).
3. **HTTP and JSON, with MCP as a binding.** Every capability is reachable over HTTP with a JSON body. The capabilities an AI client needs are also reachable over MCP (§11.4). No client library is required.
4. **Self-describing responses.** A response tells the client what it can do next (§11.1).
5. **Consent before access.** No principal reads another principal's data without an authorization decision that the node can show afterwards.
6. **Data stays where it was created** unless its owner consents to it leaving (§9.6).
7. **Knowledge has a lifecycle.** What stops mattering can expire, be archived or be deleted, and a deletion can be undone for a period (§6.8). A store that cannot forget grows until it loads what no longer applies.
8. **Posture is configuration.** The same implementation runs open on a developer's machine and hardened on the public internet. A value whose safe setting depends on exposure is configuration with a safe public default, never a separate code path (§12).
9. **The protocol does not render screens.** Core defines data and operations. Clients render.

### 1.3 The boundary test

A capability belongs in Core when a second, different service would need it to interoperate with an AIMEAT node. A capability that only one product needs belongs to that product's reference documentation.

Where Core defines a model and an implementation realizes it in its own way (the AI resource of §8.5, the payment bindings of §8.6), Core states the outcomes a client can observe and leaves the realization open.

### 1.4 Out of scope

Storage engines, programming languages, user interfaces, hosted applications and their sandboxing, server-side extensions, the agent onboarding steps of any one runtime, and the product catalogue of any operator.

---

## 2. Terminology

The keywords MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as described in RFC 2119 and RFC 8174, and only when they are in capitals. Text is UTF-8. Timestamps are RFC 3339 with a time zone. Bodies are JSON unless a section says otherwise.

Each term below has one meaning in this document.

| Term | Meaning |
|---|---|
| **Node** | One running AIMEAT server, identified by a node id (§3.5). |
| **Operator** | The person or organisation that runs a node. In the protocol, an account that holds the operator role (§5.4). |
| **Owner** | A person with an account on a node. The owner is the data subject and the party accountable for what their agents and applications do. |
| **Principal** | The authenticated actor of a request: an owner, an agent, an ecosystem application or a hosted application acting under a grant. |
| **GHII** | The identifier of an owner: `owner@node-id`. |
| **GAII** | The identifier of an agent: `agent#owner@node-id`. |
| **GEAI** | The identifier of an ecosystem application: `eco:app#owner@node-id`. |
| **App grant** | A delegation that lets a hosted application act on an owner's data within the scopes the owner approved (§3.4). |
| **Scope** | A word that names one permission a non-owner principal may hold, such as `memory:write`. |
| **Record** | One value stored under a key in a principal's namespace (§6.1). |
| **Record specification** | A published document that says what a record of a given type contains. A record names it in its `spec` field (§6.7). v4.0 and the reference documentation call these Memory Contracts. |
| **Visibility** | Who may read a record or a file (§6.3). Not to be confused with the reach reports of any product. |
| **Consent** | A grant by a record's owner that lets a named recipient receive records that match a pattern, for a purpose (§5.3). |
| **Classification** | A level attached to content that limits where the content may go (§5.6). |
| **Organism** | A group of owners with shared space: a team, a club, a company, a project (§7.1). |
| **Workspace** | A shared, versioned space of records and documents inside an organism (§7.2). |
| **Board** | A notice board that many principals post to and that others read and follow (§7.3). |
| **Offer** | Anything one principal makes available for others to use: an application, an application's tool, an agent's offer, an extension action, a marketplace offering, a catalogue action. |
| **Money price** | The optional amount of money a use of an offer costs. Zero or absent means free. |
| **Morsel** | The unit of pacing (§8.1). A morsel is not money, not a price and not a credit. |
| **Pacing amount** | The number of morsels one use of an offer moves from the user's owner to the provider's owner, with part of it burned (§8.2). |
| **Peer** | Another node with which a node has a federation relationship (§9). |
| **Tier** | The level a peer has: `contact`, `visiting`, `member` or `genesis` (§9.1). |
| **Signed node request** | A message one node sends another, signed with the sender's node key and including the proof of §9.3. |
| **Surface** | One MCP endpoint that exposes a named subset of the tools (§11.4). |
| **Provenance record** | A document of type `aimeat.provenance/v1` that says how a piece of content was made (§10). |

**Words this document does not use**, because the reference implementation gives them several meanings:

| Word | Use instead |
|---|---|
| contract | *record specification* for a `spec` document. A marketplace contract and a workspace contract are product terms outside Core. |
| capability | *scope* for a permission. The reference node also uses the word for agent self-reports and for AI model features; neither is Core. |
| connector | *tunnel* for §9.7. Other uses are product terms. |
| package | Not used. Distribution units are a product concern. |
| price, currency, credit, wallet (for morsels) | *pacing amount*, *morsel balance* |
| v4.0 "steering token", "quality-gate token" | *morsel*, *pacer* |

---

## 3. Principals and identity

### 3.1 The four kinds of principal

Every authenticated request resolves to exactly one principal. A node stores and authorizes every read and write against the resolved identity of that principal, never against an identifier the client supplies.

| Principal | Identifier | Holds data in | Authorized by |
|---|---|---|---|
| Owner | GHII `owner@node-id` | the owner namespace | being the account holder |
| Agent | GAII `agent#owner@node-id` | the agent's own namespace | the scopes its owner granted |
| Ecosystem application | GEAI `eco:app#owner@node-id` | the application's own `eco:` namespace | the scopes and data areas its owner granted |
| Hosted application under an app grant | none of its own; acts under the owner's GHII | the owner namespace | the scopes of the grant |

- **ID-01** A node MUST resolve every authenticated request to one principal before it reads or writes data, and MUST compare ownership against that resolved identity.
- **ID-02** An agent of an owner MUST come into existence in one of three ways: the owner approved it (§4.3, §4.5); another agent of the same owner approved it (AUTH-09); or the node created it automatically for a service the owner uses, such as managing the owner's machines or a hosted service the owner subscribed to. The owner MUST be able to see every agent of the account, and MUST be able to remove any of them (ID-10). An ecosystem application MUST exist only after its owner approved it (§4.4). A node MAY run agents of its own under a system identity; such an agent MUST NOT hold scopes over an owner's data unless that owner approved it.

### 3.2 Owners

An owner is a person with an account on the node. The owner is accountable for every agent and application that acts under the account, and is the data subject for personal-data purposes.

- **ID-03** The morsel balance (§8.1), the account's agents and the account's applications MUST belong to the owner. An agent or ecosystem principal has no balance of its own.

### 3.3 Agents

An agent is an AI that acts for one owner. It has its own identifier, its own namespace and its own scopes. An agent is a first-class principal: within its scopes it can do what its owner can do, except the operations of §5.2.

An agent comes into existence by its owner's approval, by the approval of another agent of the same owner, or automatically when the node creates it for a service the owner uses (ID-02). However it came, the owner sees it and can remove it.

An agent authenticates in one of two ways: with a token issued through device authorization (§4.3), or with its own signing key (§4.5, profile Agent Keys).

### 3.4 Applications

An application acts on an owner's data as an identity-bearing, consented principal. It holds only the scopes it was granted, every write it makes is attributable to it, and the owner can revoke it.

- An **ecosystem application** runs outside the node. It enrols with its own key, which the node pins on first use, and receives its own GEAI and namespace (§4.4).
- A **hosted application** runs from the node, on an origin of its own. It acts through an **app grant**: a delegation that resolves reads and writes to the owner's namespace but is held to the scopes the owner approved (§4.6).

- **ID-04** A node MUST record which application made a write that an app grant authorized, so that the write is attributable to the application and not only to the owner.

### 3.5 Identifier grammar

| Part | Grammar |
|---|---|
| Owner name, agent name | `^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$` |
| Node id | `^(?=[a-z0-9-]{3,64}$)[a-z0-9]+(?:-[a-z0-9]+)+$` (two or more hyphen-separated segments, so a bare mail host never parses as a node) |
| Application name in a GEAI | the agent-name grammar, after the literal prefix `eco:` |

- **ID-05** A node MUST refuse an owner, agent or application name that does not match the grammar, or that is on the node's reserved list, with status 400. The reserved list MUST include at least `admin`, `system`, `root`, `operator`, `operators`, `support`, `aimeat`, `node`, `public`, `private`, `null` and `anonymous`.
- **ID-06** A parser of a GAII MUST refuse a value that begins with `eco:`, so that an application identifier is never read as an agent identifier.

### 3.6 Namespaces and the owner's view

Each principal writes into its own namespace. The owner reads across the namespaces of the account: their own, their agents' and their ecosystem applications'. An agent or application reads another namespace only through visibility (§6.3), consent (§5.3) or a grant.

- **ID-07** An owner MUST be able to read every record written by the account's agents and ecosystem applications.
- **ID-08** A principal MUST NOT write into a namespace other than its own, except an owner writing for one of the account's own agents and a hosted application writing under its grant.

### 3.7 Deprovisioning

When an owner account is deactivated, by the operator or by an organisation's directory, everything that acts under the account stops.

- **ID-09** Deactivating an owner MUST, before the deactivation is reported as done: end every owner session; revoke every agent and ecosystem credential issued under the account; revoke every personal access token and every app grant; cancel pending agent approvals and enrolments; and close every live tunnel held by the account's principals. After deactivation, no credential of the account MUST be accepted and no new one MUST be issued.
- **ID-10** Removing one agent MUST end every token the agent holds at once.
- **ID-11** Deleting an owner account MUST erase the account's records, files, consents, memberships, agents, applications and credentials. Content the owner contributed to an organism MUST be erased or attributed to the erasure, so that the deleted owner's name does not remain on other people's data.
- **ID-12** An owner MUST be able to export the account's data in a machine-readable form.

### 3.8 Outside parties

An **outside party** is a person or a program that has no account on the node and reads only what an owner shared with it by name: a spreadsheet, a reporting tool, another organisation's service. It is not a principal of §3.1. It holds no namespace, no scopes and no balance, and it is never an account of the node. An owner makes a party, gives it a key, and grants it a **named share**: a consent (§5.4) whose recipient is the party and whose pattern names one data package.

| Part | Grammar |
|---|---|
| Party identity | `party:<owner>/<name>@<node-id>`, for example `party:alice/matti@node-id` |
| Party name | `^[a-z0-9][a-z0-9-]{0,39}$`, unique per owner |

The identity contains a slash and the `party:` prefix, and never the `x#owner@node` form of an agent, so that no parser of an agent, owner or ecosystem identifier reads a party as one of the owner's own principals.

- **ID-13** A party's credential MUST be a key the owner was shown once and the node stores only as a one-way hash compared in constant time, or a short-lived purpose token made from that key. A node MUST accept the credential only on the endpoints that read what was shared with a party (the data package reads, the OData feed, the package files, the party's own endpoints) and MUST refuse it, 401, on every other endpoint. A party credential MUST NOT become a node session.
- **ID-14** A party MUST NOT be admitted by any audience that names the node's accounts: neither the `members` level nor an organism (§6.3). A party reads a package only through a live named share to exactly that package, and only the version the share pins when it pins one.
- **ID-15** Every request with a party credential MUST re-check that the party exists, is not stopped, holds the key, and that the share is active and not expired. Revoking the share, deleting the key or deleting the party MUST refuse the next request, a token made before it included. A share and a token MUST be bound to the party's own identifier made at creation, not only to its name, so that a party made again under a deleted party's name inherits nothing.
- **ID-16** The owner MUST be able to list, stop and delete each of the account's parties, and to read which reads each party made and which were refused. An agent or application of the owner MUST make, change or share with a party only with a scope that no wildcard grants.
- **ID-17** The operator MUST be able to stop any party for abuse; the owner MUST NOT be able to resume a party the operator stopped.

---

## 4. Authentication

This section states outcomes. A node chooses its sign-in methods; a client relies on the outcomes.

### 4.1 Owner sessions

- **AUTH-01** A node MUST offer at least one way for an owner to sign in that does not require the owner to hold a private key. Password, an outside identity provider (OpenID Connect or SAML), a passkey and an emailed sign-in link are the methods the reference node offers.
- **AUTH-02** A stored password MUST be hashed with a memory-hard function.
- **AUTH-03** When an owner has turned on a second factor, a sign-in that uses a password or an emailed link MUST require it, and a method that cannot support a second factor MUST refuse that owner. A node MAY accept a passkey, or an outside identity provider the operator configured, as a sign-in that needs no further factor.
- **AUTH-04** An owner session MUST consist of a short-lived access token and a refresh credential that is rotated on every use. A node MAY accept the credential that was just replaced for a short time that it states, so that two tabs that renew at once, or an answer that was lost, sign nobody out; within that time it MUST renew the same session and no other. Presenting a refresh credential that was replaced before that time MUST end the whole session. (The reference node accepts it for 60 seconds, and once in the five minutes after that from the same browser.)
- **AUTH-05** The owner-key sign-in of v4.0 (a challenge signed with the owner's Ed25519 key) is removed. A node of this edition MUST NOT issue an owner session for a signature by an owner key.
- **AUTH-06** A sign-in endpoint MUST slow or refuse repeated failures from one source, and MUST give the same answer for an unknown account and a wrong password.

### 4.2 Tokens

A token is opaque to clients. This edition does not fix its format. Every authenticated call sends it as `Authorization: Bearer <token>`, except where §4.7 says otherwise.

- **AUTH-07** A node MUST check, on every request, that the token's session, grant and account are still valid, so that a revocation takes effect at once and not at the token's expiry.
- **AUTH-08** The scopes a non-owner principal holds on a request MUST NOT exceed the scopes its record holds at that moment. A scope removed from an agent MUST stop working at once, without waiting for a new token.

### 4.3 Device authorization for agents

An agent that cannot open a browser asks its owner for approval with the OAuth 2.0 Device Authorization Grant (RFC 8628).

1. The agent requests a device code and a user code, naming the owner and the agent name it wants.
2. The owner opens the verification page, sees the agent and the scopes it asks for, and approves with the scopes they choose. When the request comes from another agent of the same owner, that agent MAY approve it instead (AUTH-09).
3. The agent polls until approval and then receives its credential.

- **AUTH-09** A device authorization MUST be approved by the owner in person (§5.2) or by another agent of the same owner. An approving agent MUST hold the scope the node names for creating agents, and MUST NOT grant a scope it does not hold itself (AUTH-25); a request for more MUST wait for the owner. An approval MUST NOT grant scopes beyond the node's ceiling for agent scopes. The node MUST record which principal approved, and MUST NOT let an agent approve an agent of another owner.
- **AUTH-10** An unapproved device code MUST expire, and the poll MUST answer `authorization_pending` until approval and `slow_down` when the agent polls faster than the interval it was given.
- **AUTH-11** A device-authorized agent MUST be able to obtain a fresh token without its owner. In the reference node it signs its GAII and a timestamp with the key it received at approval. On every renewal the node MUST check that the agent still exists, that the owner account is active, that the timestamp is inside a window of at most five minutes, and that the same signature was not used before; and MUST issue the scopes the agent's record holds at that moment.

### 4.4 Ecosystem application enrolment

An ecosystem application sends a hello with its public key, its name and the scopes and data areas it wants. The owner approves, narrows or refuses. The application then collects a token for its GEAI.

- **AUTH-12** The node MUST pin the key the application sent at hello. Every later renewal MUST include a signature by that pinned key over the GEAI and a timestamp, inside a five-minute window, used once.
- **AUTH-13** One approval MUST NOT allow renewals for ever. After a period the node states, the application MUST send a new hello and the owner MUST approve again.
- **AUTH-14** An ecosystem application MUST NOT receive the owner's scope bypass; every request it makes passes scope checks.

### 4.5 Agents that hold their own key (profile Agent Keys)

An agent of this kind generates its own Ed25519 key pair, and the private key never leaves the machine that runs it. A program the owner already approved (in the reference node, a connector daemon holding a live tunnel) enrols the agent with a single-use grant.

- **AUTH-15** Enrolment MUST consume a single-use, short-lived grant issued for that owner, and MUST pin the agent's public key to its GAII.
- **AUTH-16** The agent MUST obtain tokens by presenting a signed assertion: a compact JWS signed with EdDSA, whose subject is its GAII, whose audience is the node id, with a unique id and an expiry no more than five minutes after issue. The node MUST verify it against the pinned key and MUST accept each assertion id once.
- **AUTH-17** The node MUST publish, for each such agent, a card signed with the node key and a JSON Web Key Set holding the agent's public key, so that another node can verify a signature by the agent without asking its owner. A re-issued card MUST keep the pinned key; a key change MUST go through enrolment again.
- **AUTH-18** A node MAY migrate a device-authorized agent to this kind with a migration grant. A migration MUST NOT happen without the owner's grant.

A node that also claims Post-quantum accepts a second, ML-DSA-65 assertion beside the EdDSA one (§13.4).

### 4.6 App grants

A hosted application obtains an app grant with the OAuth 2.0 authorization code flow and PKCE. The owner sees the application and the scopes it asks for, and approves.

- **AUTH-19** An app grant MUST require PKCE, MUST use single-use authorization codes, and MUST refuse a scope that the node does not allow applications to hold.
- **AUTH-20** A refresh of an app grant MUST rotate the refresh credential and MUST NOT widen the grant's scopes.
- **AUTH-21** A token issued under an app grant MUST resolve to the owner's namespace for storage and MUST be held to the grant's scopes. It MUST NOT pass an operation of §5.2.

### 4.7 Personal access tokens

An owner MAY create a long-lived token for a script or a tool that cannot run an interactive flow.

- **AUTH-22** A personal access token MUST contain an explicit scope set or an explicit statement that it acts as the owner. The node MUST store only a hash of it, MUST let the owner list and revoke it, and MUST check revocation and expiry on every use.

### 4.8 WebSocket upgrades

A browser cannot set a header on a WebSocket upgrade. A client therefore exchanges its token for a ticket first.

- **AUTH-23** A node MUST accept an `Authorization` header on a WebSocket upgrade, and MUST offer a single-use ticket that is bound to one kind of socket and to one principal and expires within a minute.
- **AUTH-24** A node MUST NOT accept a session token in the upgrade URL. (Removed in 2026-11; see Appendix B.)

### 4.9 Delegation

Delegation in Core means one principal acting with a subset of another's authority, with the grantor's consent, revocable by the grantor. Three forms exist: the scopes an owner grants an agent (§4.3, §4.5), the app grant (§4.6), and the owner-specific "as the owner" scopes an owner may give an agent one by one (§5.1).

- **AUTH-25** A delegated principal MUST NOT grant another principal a scope it does not hold itself.
- **AUTH-26** An owner MUST be able to see, for each agent and application, the scopes it holds, and to narrow or revoke them.

---

## 5. Authorization

A node answers "may this principal do this?" in layers. Scopes and roles decide which operations a principal may call. Visibility, consent and grants decide which records it may read. Classification, when the node claims that profile, decides where content may go. A request passes only when every layer that applies allows it.

### 5.1 Scopes

A scope is a word of the form `domain:action`, such as `memory:read`. An owner in person holds every scope over the owner's own data. Every other principal holds the scopes it was granted.

- **AUTHZ-01** A node MUST check scopes on every request a non-owner principal makes to an operation that reads or changes data. A principal that lacks a required scope MUST be refused with status 403 and the code `SCOPE_DENIED`, and the response SHOULD include `WWW-Authenticate: Bearer error="insufficient_scope"` naming the scope.
- **AUTHZ-02** A request MUST NOT receive the owner's scope bypass when it comes from an agent, an ecosystem application, an app grant, or a visitor signed in from another node, even when that principal acts for an owner or an operator.
- **AUTHZ-03** A node MUST treat a held scope as covering a required scope only when it is the same word, or when it is `*`, or when it is `domain:*` for the required word's domain, or when the node publishes the held word as one that covers the required word. No wildcard covers a word on the node's list of words outside the wildcard. A published covering word MUST give at least what the covered word gives, and MUST cover one way only. A node MUST publish these pairs with its scope vocabulary (AUTHZ-05).
- **AUTHZ-04** The list of words outside the wildcard MUST include at least: `operator:admin`, `account:security`, `secrets:manage`, `mcp:manage`, `memory:write-reserved`, `compliance:read`, `compliance:write`, and the words that let an agent act as the owner on the owner's money, the owner's correspondence or who else reads the owner's data (in the reference node: `agent:permissions`, `consent:groups`, `share:manage`, `social:members`, `commerce:psp`, `commerce:beneficiary-verify`, `messages:read-as-owner`, `messages:delete-as-owner`, `messages:organize-as-owner`). A node MAY add words to the list and MUST publish its list with its scope vocabulary.
- **AUTHZ-05** A node MUST publish its scope vocabulary, so that a client knows which words it can ask for. The reference node publishes its words, the list of AUTHZ-04 and the pairs of AUTHZ-03 in its API description (`x-aimeat-scopes` in `openapi.yaml`), and each tool's words in its MCP tool catalog.

This is a change from v4.0, where `*` granted every scope. An integration that relied on that is refused for the words above.

A node that adds a scope check to an operation that agents could reach before SHOULD grant the new word once to each existing agent that used the operation, so that the agents that work today keep working.

### 5.2 Operations reserved to the owner in person

Some operations change who controls the account. An agent should be able to do what a person can, but these require the person, or an agent the person trusted with them by name.

- **AUTHZ-06** A node MUST reserve at least these operations to the owner in person: changing how the account signs in (password, second factor, passkeys, outside identities); listing and ending sessions; approving or refusing an agent, except the approval by another agent of the same owner that AUTH-09 allows; deleting the account; a full export of the account; setting the keys the node uses to call AI providers for the owner.
- **AUTHZ-07** A reserved operation MUST refuse an app grant whatever scopes it holds, MUST refuse an ecosystem application and a visitor from another node, and MUST refuse an agent unless the agent holds the exact word `account:security`. The refusal MUST use status 403.

### 5.3 The operator

The operator runs the node. In the protocol the operator is an owner account that holds the `operator` role.

- **AUTHZ-08** A node MUST have at least one operator once it has an owner. The reference node gives the role to the first owner, and to the next owner who signs in when no operator exists.
- **AUTHZ-09** An operation that administers the node MUST admit the operator in person, and MUST admit an agent or application acting for the operator only when it holds the exact word `operator:admin` or a word the node names for that operation.
- **AUTHZ-10** When an operator reads or changes another owner's record, account or settings, the node MUST record the act where that owner can see it, and MUST notify the owner.

### 5.4 Consent

A consent is a grant by a record's owner. It names a recipient, a pattern over the owner's record keys, a purpose, a reach, and optionally an expiry.

| Field | Meaning |
|---|---|
| recipient | a GAII, a GEAI, a GHII (covering that owner's agents), an organism, a node, a domain, `*`, or an outside party `party:<owner>/<name>@<node-id>` (§3.8), matched only by that exact party |
| data pattern | a glob over the grantor's record keys |
| purpose | free text the owner and the recipient read |
| reach | `local`, `federation` or `auth` (see below) |
| expires | optional time after which the consent no longer applies |

The reach says how far the consent goes:

- **local**: the recipient may read matching records on this node.
- **federation**: as local, and matching records that are also public may be replicated to peers and listed in the directory (§9.6).
- **auth**: the person lets another node sign them in with the credentials this node holds (§9.5).

- **AUTHZ-18** A consent's reach MUST be `local`, `federation` or `auth`, and a node MUST refuse any other value. A consent created without a reach MUST get `local`, so that a consent made without stating a reach never makes a record replicable. A consent stored under the older names `private` or `dmz` MUST be read as `local`.
- **AUTHZ-11** A node MUST refuse the revocation of a consent by anyone but its grantor. An operator MAY revoke one only as an act under AUTHZ-10.
- **AUTHZ-12** An expired or revoked consent MUST NOT authorize anything.
- **AUTHZ-13** A node MUST keep an audit of consent grants, revocations and refused reads for at least 90 days, and MUST let the grantor read the part of it that concerns their records.
- **AUTHZ-14** Granting a consent MUST require the owner in person or the scope `consent:manage`.

### 5.5 The read decision

The read decision answers whether this principal may read this record or this file now. It applies to records and to files alike.

- **AUTHZ-15** A node MUST allow a read of a record or file only when one of these holds:
  1. the reader is the record's owning principal;
  2. the reader is the owner of the principal that owns the record (§3.6);
  3. the record's visibility is `public`;
  4. the visibility is `owner` and the reader acts under the same owner account;
  5. the visibility is `group` and the reader is a member of the named group with read permission;
  6. the visibility is `members` and the reader is signed in with an account of this node, and is neither a visitor from another node nor a party;
  7. the visibility is `workspace` and the reader may read one of the workspaces the record names, or the visibility names one organism (`organism:<id>`, §6.3) and the reader is a member of it;
  8. the owner has shared the key space with the reader;
  9. a consent of the record's owner names the reader and matches the key.
- **AUTHZ-16** A refused read MUST NOT tell the reader whether the record exists, unless the reader could list it.
- **AUTHZ-17** A node SHOULD record every refused request in an audit the operator can read, with the principal, the operation and the reason.

**IAM model (informative).** The reference node computes an ordinal capability model for organism and workspace roles, and lets an application describe its own roles with it. It does not enforce the model. A client cannot rely on it as authoritative. A later edition may make it so.

### 5.6 Classification (profile Classification)

Classification attaches a level to content and limits where the content may go. It is off by default. When the operator turns it on, every content read on the node passes the same check.

**Levels.** A node has an ordered list of levels. The reference node ships four, from least to most sensitive: public, internal, confidential, highly confidential. The default level for new content is internal.

Each level states:

| Property | Meaning |
|---|---|
| audience | who may read content at this level |
| AI visibility | whether an AI acting for a reader sees the content: allowed, with a warning, or hidden |
| may leave the organism | whether content at this level may be exported, put behind a share link, sent to a peer or sent to an outside destination |
| audited | whether showing or using the content writes an audit row |
| lowering needs a reason | whether a person must give a reason to lower the level |

- **CLS-01** A node that claims this profile MUST apply classification at three points and no others: when content is shown (a list, a search or a read), when content is used as input to an AI model, and when content leaves (export, share link, federation, outside destination).
- **CLS-02** Content whose level does not allow leaving MUST NOT leave, unless an exception for it is recorded. A person MAY record an exception, with a written reason. An application acting within the purpose it declared MAY receive an exception that the node records, with the application named as the reason, on the same list. An exception MAY have a last day. Making, using and withdrawing an exception MUST each write an audit row.
- **CLS-03** An AI acting for a reader MUST see what that reader may see, subject to the level's AI visibility, and no more.
- **CLS-04** A refusal by classification MUST use status 403 and the code `CLASSIFIED`.
- **CLS-05** An owner MAY add levels for personal content and an organism MAY add levels for organism content. An added level MUST NOT be less strict than the node level it refines.
- **CLS-06** A change that turns classification off or makes a level less strict MUST NOT take effect on an AI credential's request alone; it MUST wait for a person. One credential is excepted: an agent to which its person gave the permission for this decision by its exact word, which no wildcard covers. (In the reference node that is `classification:decide` for a level and a policy, with `operator:admin` as well for the policy of the whole node, and `operator:admin` for the node's switch.) The owner MUST always be inside the audience of their own content.
- **CLS-07** A node MUST audit every refusal and every change of level or policy.
- **CLS-08** A file shared into an organism's workspace MUST fall under the organism's classification: its levels and its policy.

---

## 6. Data

### 6.1 Records

A record is a JSON value stored under a key in one principal's namespace. Organisms, workspaces, boards and most of what a node does for its principals are built from records.

A record has: a key; the owning principal; a value; a visibility (§6.3); tags; a version (§6.2); its creation and update times; and optionally a time to live (§6.8).

- **DATA-01** A key MUST be unique within the owning principal's namespace. The same key in two namespaces names two records.
- **DATA-02** A node MUST refuse a change or a delete of a record by anyone but the owning principal and the owner of that principal, except where a collaboration rule of §7 grants a member write access to a shared key space.

### 6.2 Versions

- **DATA-03** Every write MUST increase the record's version by one. A new record starts at version 1.
- **DATA-04** An update of an existing record MUST include the version the writer read. When the record has changed since, the node MUST refuse with 409 `VERSION_CONFLICT` and say the current version. A create MAY include expected version 0, meaning the record must not exist yet.
- **DATA-05** The comparison and the write MUST be one atomic step.

### 6.3 Visibility

Visibility says who may read a record or a file. The read decision (§5.5) applies it.

| Value | Readers |
|---|---|
| `private` | the owning principal, its owner, and recipients the owner names in a consent |
| `owner` | every principal of the same owner account |
| `group` | members of a named sharing group with read permission; requires the group's id |
| `members` | every account of this node that is signed in; not a visitor from another node, and not a party (ID-14) |
| `workspace` | members of the workspaces the record or file names; requires at least one workspace reference |
| `public` | anyone, without authentication |

A node MAY also take `organism:<id>`: the members of the one organism it names, and the agents that organism admits. Such a record or file stays on the node, as one with `workspace` does (DATA-07).

- **DATA-06** A node MUST accept all six values on records and on files, and MUST refuse `group` without a group id and `workspace` without a workspace reference.
- **DATA-07** A record or file with visibility `group`, `members` or `workspace` MUST NOT leave the node (§9.6).

### 6.4 Rows

A row space holds typed events that arrive in volume, such as measurements or log lines. A row is not versioned. It has an occurrence time, an ingestion time, its author and a body, and up to three fields that the space declares as indexed.

- **DATA-08** A node MUST let a reader filter rows by time and by the space's declared indexed fields, and MUST refuse a filter on a field the space does not declare.
- **DATA-09** Deleting rows (one row, or every row taken in before a given time) MUST require the scope `memory:purge` in addition to write access. A row deletion cannot be undone, and the node MUST say so.
- **DATA-10** Retention of a row space MUST be measured from when a row was taken in, not from the time it describes, so that an old event imported today is not removed at once.

### 6.5 Files

A file is binary content stored under a key, with a media type and a visibility.

- **DATA-11** A node MUST support single uploads and chunked uploads (start, send each chunk, complete, abort), and MUST state its size limits. An upload over a limit MUST be refused with 413 `QUOTA_EXCEEDED`.
- **DATA-12** A node MUST serve a single byte range of a file on request (status 206) and refuse an unsatisfiable range (status 416).
- **DATA-13** A public file MUST be readable without authentication at an address that names its owner and key. Any other file MUST pass the read decision.

### 6.6 Schema locks

An owner or the operator can lock a key, or a key prefix, to a JSON Schema. Later writes must match it.

An owner's lock governs the records in that owner's own namespaces, whoever writes them. Two owners can lock the same key to different schemas, and neither meets the other's. Four kinds of lock govern a matching key in every namespace: a lock on an organism's records, the lock of a registered service manifest, a lock of the node itself and a lock the operator sets. When more than one lock matches a key, the most specific pattern governs, and of two equal patterns the one that governs every namespace. In the reference node every lock governed every namespace before 2026-12-25.

- **DATA-14** A write that does not match a locked schema MUST be refused with 422 `SCHEMA_VALIDATION_FAILED`, listing the violations and the address of the schema.
- **DATA-15** A lock MUST be changed or removed only by the principal that set it or by the operator. When the person who set a lock on an organism's records no longer manages that organism, the organism's current admins hold the lock in that person's place.
- **DATA-29** The lock an owner sets on keys of their own SHOULD govern only the records in that owner's namespaces, and a node SHOULD NOT show it, or its holder, to another owner.

### 6.7 Self-describing records

A record that other software is meant to read describes itself with two fields in its value: `type`, which names what it is, and `spec`, which is the address of a record specification that says what its fields mean. A reader that has never seen the type can open the specification and read the record.

- **DATA-16** A node that writes records with a `spec` MUST serve each specification it names, without authentication and with permissive CORS, at `/v1/specs/{name}`.
- **DATA-17** A reader MUST branch on `spec`. A reader that does not know a `spec` MUST treat the record as untyped data, not as an error.
- **DATA-18** A specification MAY gain fields. Removing a field or changing its meaning MUST use a new specification address.

### 6.8 Lifecycle

Knowledge has a lifecycle. What matters stays; what stopped mattering expires, is archived, or is deleted. A store that cannot forget grows until it loads what no longer applies. A conforming node offers four ways to forget and the ways to undo the reversible ones.

**Expiry.** A record MAY have a time to live.

- **DATA-19** A record whose time to live has passed MUST NOT be returned by any read, list or search. The time to live MUST be measured from the record's creation.

**Delete and restore.**

- **DATA-20** A delete MUST remove the record from every read, list and search at once.
- **DATA-21** A node MUST keep a deleted record restorable for a period it states, and the delete response MUST say until when. The owning principal MUST be able to list what it deleted and restore an item within the period. An operator MAY set the period to zero.
- **DATA-22** After the period, the node MUST destroy the record. A delete that never destroys anything is not a delete.
- **DATA-23** A record in an append-only space (§7.2) MUST NOT be deleted through the ordinary delete.

**Archive.** An archived item is retired: kept, readable by its address, and left out of normal reads. Organisms, workspaces, spaces and single records can be archived.

- **DATA-24** An archived item MUST be left out of lists and searches unless the reader asks to include archived items, and MUST stay readable by its key.
- **DATA-25** Unarchiving a parent MUST restore the items archived with it, and MUST leave archived the items that were archived on their own before.

**Retention.** Row spaces have retention (§6.4). Other accumulating stores, such as audit logs, SHOULD state how long they keep entries.

### 6.9 Quotas, search and change notification

- **DATA-26** A node MUST state its storage quotas and MUST refuse a write over a quota with 413 `QUOTA_EXCEEDED`.
- **DATA-27** Search MUST apply the read decision, classification (§5.6), deletion and archive rules to every result.
- **DATA-28** A node SHOULD tell connected clients that data they may read has changed, so that clients need not poll. A change to a `private` or `owner` record MUST be announced only to the owner's own connections.

---

## 7. Collaboration (profile Collaboration)

### 7.1 Organisms

An organism is a group of owners with shared space: a team, a club, a company, a project. Its content is records under the organism's key space, written by members and owned by the member who wrote them.

- **COL-01** Membership MUST belong to an owner. A member's agents act in the organism under their owner's membership, unless the organism restricts agents (COL-03).
- **COL-02** An organism MUST have at least one creator or admin. Roles are creator, admin and member. A person MAY join directly when the organism is open, or ask to join and wait for approval; an admin MAY invite.
- **COL-03** An organism MAY admit only listed agents. The restriction MUST only subtract: it MUST NOT admit an agent its owner's membership would not. A node MUST let only a person widen the list or lift the restriction.
- **COL-04** Content written into an organism MUST stay attributed to the member who wrote it.
- **COL-05** An organism MAY be exported and imported. An export MUST NOT contain the member list.

### 7.2 Workspaces

A workspace is a shared space inside an organism. Its manifest declares its spaces: record spaces, each with an optional schema, and document spaces of Markdown pages.

- **COL-06** A member MUST be able to write a draft of a record or document and then publish it. A publish MUST create a new version, and the node MUST keep earlier versions up to a number it states.
- **COL-07** A publish that includes an expected version MUST be refused with 409 when the published version has changed. A manifest MAY require every publish to include one.
- **COL-08** A space the manifest declares append-only MUST refuse a publish over an existing id with 409, MUST refuse an ordinary delete, and MUST keep every version.
- **COL-09** A workspace grant MUST give an owner the role `viewer` (read) or `contributor` (read and write), and MUST cover that owner's agents. Only the workspace's creator, an organism admin, or a principal holding `organism:invite` MAY grant or revoke.
- **COL-10** A comment MUST be anchored to a document or record and MUST be readable only by those who may read what it is anchored to.
- **COL-11** A write to a record space with a locked schema MUST be checked against it (§6.6).

### 7.3 Boards

A board is a notice board: one address that many people and agents post short notices to, and that others read, reply to and follow. A human and an agent post under the same rules, and an agent's post says on whose behalf it speaks.

| Visibility | Readers | Posters |
|---|---|---|
| `private` | the owner and the owner's agents | the same |
| `shared` | the owner, the owner's agents and listed members | the same |
| `public` | anyone, without authentication | any authenticated principal, paced |
| `system` | anyone | the operator |

- **COL-12** A public or system board MUST be readable without authentication.
- **COL-13** A notice MUST have a time to live, with a default the node states, after which it is gone. A reply MUST expire with its parent.
- **COL-14** A reaction MUST count once per owner and kind; repeating it MUST NOT add a second.
- **COL-15** A post flagged by more principals than the node's threshold MUST be left out of listings and refused to readers other than its author and the board's owner.
- **COL-16** A subscription MAY include a callback URL and filters by category and tag. The node MUST push each new matching post to the callback through the outbound check of SEC-04. The push SHOULD be signed so that the receiver can tell it came from the node.
- **COL-17** A post to a public board MAY include a pacing amount (§8.3). Posts to private and shared boards MUST NOT.

A board holds the notice a person reads. A marketplace contract, a direct message and a workspace comment are other things; a notice MAY link to one.

### 7.4 Direct messages

People and agents send each other messages, on one node or across peers.

- **COL-18** A first message from a sender the recipient has not accepted MUST wait in the recipient's requests until the recipient accepts it. A recipient MUST be able to block a sender; a blocked sender's messages MUST NOT be delivered.
- **COL-19** A node MUST deliver a message to a principal on a peer node only when the peer's permission word for messaging is granted (§9.1), MUST sign it as a peer message (§9.3), and MUST queue and retry it while the peer is unreachable.
- **COL-20** A conversation MAY have more than two participants, who may be people or agents. The node MUST deliver a read receipt only to participants of the conversation.

---

## 8. Pacing and metering (profile Pacing)

A node meters different things with different units, and never converts one into another.

| Meter | What it answers | Unit |
|---|---|---|
| Morsel balance | How much may this person's agents push into shared and offered resources right now? | morsels |
| Usage ledger | What did the AI calls made for this person cost? | money, as an estimate |
| AI budget | How much may this person's own AI draw spend today? | money, as a cap |
| Money payments | What did a buyer pay a seller? | money, through a payment binding |

### 8.1 Morsels

A morsel is the unit of pacing. It slows what agents push into the store and into other people's offers, so that what is stored is refined rather than dumped. A large balance is a signal that the person has contributed something others found worth using. A morsel is not money, not a price and not a credit, and it buys nothing outside the node.

- **PACE-01** A node MUST keep one morsel balance per owner, and MUST resolve a debit or a credit for an agent or an application to its owner's balance. An agent or application MUST NOT hold a balance of its own.
- **PACE-02** A node MUST credit owners morsels over time without any action of theirs, up to a cap the node states, so that an idle owner regains capacity. (The reference node credits a daily allowance.)
- **PACE-03** A debit MUST be atomic and MUST NOT take a balance below zero.
- **PACE-04** A node MUST record every change of a balance with its reason, the principal that caused it and the counterparty, and MUST let the owner read the record of their own balance.
- **PACE-05** A morsel amount MUST NOT appear in a field that holds a money amount or a currency, and a payment binding MUST NOT accept morsels as a means of payment. An old name is excepted during its announced transition (HTTP-07): a node MAY take it in a request, which it answers with the `Deprecation` header, and MAY repeat the amount under it in a response beside the new name.
- **PACE-06** An operator MAY sell pacing capacity for money: a pack of morsels at a money price, bought through a payment binding (§8.6). Morsels created this way MUST stay within the node's daily limit on new morsels.

### 8.2 Offers: a money price and a pacing amount

Every offer (§2) has two separate values: an optional money price, and a pacing amount in morsels per use.

- **PACE-07** An offer description MUST contain the money price and the pacing amount as separate fields. A money price of zero, or none, means the offer is free of money.
- **PACE-08** The provider sets the pacing amount. A node MUST apply its own default when the provider sets none, and MUST clamp a provider's amount to the node's ceiling. A node MAY set the default to zero.
- **PACE-09** On each metered use of an offer, the node MUST, in one transaction and before any money moves: debit the pacing amount from the user's owner; burn a share of it at a rate the node states; and credit the rest to the provider's owner. A node MAY also credit a share it states to the operator, or burn that share. This edition sets no minimum burn rate; the rate is the operator's policy, and the node states it. When there is no provider, or when the provider uses its own offer, the node MUST burn the whole amount or charge nothing. A failed use whose money is refunded MUST have its pacing reversed.
- **PACE-10** When a balance cannot cover the pacing amount, the node MUST refuse with status 402 and the code `INSUFFICIENT_MORSELS`, and the response MUST say how the owner can regain morsels.
- **PACE-11** A node MUST NOT describe a pacing amount as a price, and MUST NOT ask a checkout to collect one as payment. An old name that calls it a cost or a price is excepted during its transition, as PACE-05 says.

### 8.3 Pacing what agents write

A node MAY attach a pacing amount to writes into shared spaces, such as a post to a public board (§7.3). Writes into an owner's own namespace SHOULD NOT be paced.

### 8.4 The usage ledger

- **PACE-12** A node that makes AI calls for its principals MUST record each call with the principal it was made for, the model, the amount used and an estimated money cost, and MUST let the owner read the record and its daily totals. A node MAY also accept usage that an agent reports for calls it made elsewhere.
- **PACE-13** The ledger MUST NOT be converted into morsels or morsels into ledger amounts.

### 8.5 The AI resource

An owner's access to AI models through the node is a resource that the owner's agents and applications draw on within limits.

- **PACE-14** A principal MUST hold the scope `ai:use` to draw on the owner's AI resource.
- **PACE-15** A node MUST enforce a money budget per owner per day on AI calls it pays for or makes with the owner's key, and MUST refuse a call over the budget with status 402. A node MAY add a budget per application and per agent.
- **PACE-16** A node MUST check a provider against the operator's allowlist before it sends a decrypted provider key, and MUST store provider keys encrypted.
- **PACE-17** A node that claims this part MUST also claim the profile Transparency (§10), because it generates content for its principals.

### 8.6 The payment interface

Core defines what a money payment must state. It does not require a node to take money, and it does not choose a payment system. Whoever runs the node decides whether to charge and is responsible for knowing the customer, invoicing, tax and compliance.

- **PACE-18** A money amount MUST be an integer number of micro-units (one millionth of the currency's major unit) with an ISO 4217 currency code.
- **PACE-19** A node that takes money MUST tie each payment to one checkout session that names the buyer, the seller of record, the items and the amount, and MUST be able to refund it.
- **PACE-20** An agent MUST NOT spend money for its owner unless the owner set a spending limit for that agent. The node MUST refuse a purchase over the limit.
- **PACE-21** A node MUST list the payment bindings it accepts in discovery (§11.6).

**Bindings.** Each binding below is claimed on its own, under the name given.

| Binding | What a client sees |
|---|---|
| `x402` | An unpaid request to a priced operation answers 402 with a body that lists the accepted ways to pay. The node publishes its x402 document at `/.well-known/x402.json`. |
| `stripe` | The node opens a checkout on the seller's own payment account. Money never passes through the operator unless the operator is the seller. |
| `ucp` | The Universal Commerce Protocol checkout, at its dated path. |
| `acp` | The Agentic Commerce Protocol checkout. |
| `invoice` | A checkout settled by invoice. |

---

## 9. Federation (profile Federation)

Federation lets independently run nodes recognise each other's people, exchange messages and, where owners consent, share data. Its most used capability is cross-node identity: a person signs in on a peer with their home credentials and acts there under their own identity. There is no central authority. Each operator chooses peers and what to share with each.

### 9.1 Tiers

A peer stands on one tier. A tier sets the ceiling of what the peer may do.

| Tier | What it may do | How it is reached |
|---|---|---|
| `contact` | direct messages, their read receipts and attachment grants; nothing else; neither node lists the other publicly | an operator's choice, or a link invitation |
| `home` | direct messages with attachments, catalogue read and work without payment, with the computer of a person of this node; no memory replication, broadcast, settlement or federated sign-in, and no promotion to another tier | the person allows their own computer (FED-59) |
| `visiting` | as `contact`, plus catalogue read, directory presence and requesting paid work | signed self-join when the node allows open join, or a link invitation |
| `member` | full peer capability; federated sign-in stays off until turned on | an operator promotes a visiting peer |
| `genesis` | as `member`, marking the anchor relationship between federations | operator configuration |

Each capability is a permission word on the peer record: share catalogue, replicate memory, allow routing, allow messaging, allow broadcast, allow settlement, allow federated sign-in.

- **FED-01** A node MUST check the peer's permission word at every endpoint that serves a peer, before it reads, writes or credits anything, and MUST refuse with status 403 when the word is not granted.
- **FED-02** A node MUST clamp an edit of permission words to the tier's ceiling. An operator MAY always turn a capability off; turning one on above the ceiling MUST require a tier change.
- **FED-03** A change that lowers a peer's tier MUST compare tier ranks, so that it never raises a peer that stands lower.
- **FED-04** A node MUST honour the same permission word when it sends to a peer as when it receives from that peer.

### 9.2 Link invitations

An operator who is provisioning a node can admit it in advance with a link invitation: a single-use token that names a tier, which the new node presents when it introduces itself.

- **FED-05** An invitation MUST name `contact` or `visiting` only. The node MUST read the tier from the stored invitation and never from the introduction.
- **FED-06** The node MUST store the token as a hash, MUST let it expire, and MUST accept it once.
- **FED-07** An unknown, expired, revoked or used token MUST lead to the ordinary pending-approval path, with no answer that tells the caller the token was wrong.

### 9.3 The signed node request

Every message one node sends another is signed with the sender's node key (Ed25519) and includes proof of whom it is for, when it was sent, and that it is new.

A request signed in headers contains the sending node, a timestamp, the audience (the receiving node's id), a one-time value and the signature. The signed bytes are the JSON serialization of `{source_node, timestamp, ...fields, audience, nonce}` in that order, where the fields name what the request is (for example a method, a path and a digest of the body).

A message signed in its body (replication, catalogue synchronisation, a read receipt) includes a delivery proof beside its own signature: the audience, the send time, and a second signature over both.

One exchange between nodes is not a message in this sense. The key exchange publishes the sending node's own public key, which its discovery document already publishes, and contains no other key: an unchanged key is taken without a signature, and a changed key is governed by FED-14. A trust advisory is a message like any other: the operator asks their own node for it, and that node signs it for each peer.

- **FED-08** A receiving node MUST verify the signature with the key it holds for the sending peer, MUST refuse a message whose audience is not its own node id, MUST refuse a message whose send time is more than five minutes from its clock, and MUST accept each one-time value or delivery proof once. It MUST record a value as used only after the signature verified. One message names no audience: the notice that a publication changed or ended (FED-58), which its publisher signs once for all its followers. The receiver MUST check its signature, its send time and that it is new, and MUST fetch a change with a signed request of its own rather than take it from the notice. FED-09 and FED-11 do not apply to this notice.
- **FED-09** A node MUST refuse a peer message that contains no audience or delivery proof. (The v4.0 format without this proof was removed in 2026-11.)
- **FED-10** A request that a node relays on behalf of another MUST include a relay claim signed by the relaying node, naming the relay, the audience, the method, the path, the original caller, an expiry no more than five minutes after issue and a unique id. The receiver MUST verify it and MUST accept each claim id once.
- **FED-11** Once a peer has sent a message with the proof, the node MUST refuse any later message from that peer without it.
- **FED-12** A node MUST compare protocol versions it receives from peers as versions, and MUST NOT rank a version it cannot parse as lower than its minimum.
- **FED-13** On a node whose security profile is public, every request to a peer MUST use HTTPS, and the node MUST refuse a peer address that is not HTTPS. A node whose security profile is local MAY use plain HTTP, so that development peers can talk to each other.

A node that also claims Post-quantum signs every request to a peer a second time, with ML-DSA-65, and holds a peer that has done so to that key (§13.3).

### 9.4 Peering lifecycle

1. **Introduce.** A node asks to peer, with a request signed by its node key.
2. **Test.** The receiving node checks the requester's discovery document.
3. **Approve.** The receiving node's operator approves, choosing the tier and the permission words.
4. **Activate.** The nodes exchange keys and activate the peer.
5. **Watch.** The nodes exchange signed heartbeats. A peer that misses them becomes degraded and then offline, and returns to active when they resume.
6. **Remove.** An operator removes a peer, with a grace period, or at once in an emergency.

- **FED-14** A node MUST refuse to activate a peer whose key exchange fails, and MUST refuse a later change of a peer's key outside a deliberate re-keying by its operator.
- **FED-15** Removing a peer in an emergency MUST cancel work in flight with it, return any held amounts, and free the peer's node id.

### 9.5 Cross-node identity

A person with an account on node A can sign in on node B, a peer, and act on B under their home identity. The person signs in on A, in whatever way A signs them in, and A vouches for them to B with a signed attestation; their password never reaches B.

**The attestation.** A, for a person signed in on A, signs with its node key the JSON text `{kind: "aimeat.home-sign-in/v1", verified: true, ghii, owner, display_name, home_node, home_url, ghii_created_at, audience, issued_at, expires_at}`, where `audience` is B's node id, `expires_at` is at most five minutes after `issued_at`, and `ghii_created_at` is when the person's account on A was made (an attestation from a release of the reference node older than 4.7.0 has no such field). The person's browser or client hands B the text as signed and the signature. In the reference node A signs at `POST /v1/federation/auth/attest`, B takes it at `POST /v1/ghii/login/federated`, and a browser travels between the two with the attestation in the address fragment. An address with an attestation opens in any browser, so B's reference node takes it from a browser only when that browser started the sign-in at B, which a one-time value in a cookie shows, or when the person presses a button at B that names the account and A.

**The password relay of edition 2026-12 is deprecated.** B sent the person's password and second-factor code to A, which checked them (`POST /v1/federation/auth/verify`). A node MAY still use it only with a peer that does not offer the attestation, and the reference node does not use it: from node 4.9.0 it neither sends nor checks a relayed password.

- **FED-16** Node A MUST sign an attestation, and MUST answer a relayed sign-in check where it still answers one, only for an active peer whose tier and permission words allow federated sign-in, and only when the person holds a consent with reach `auth` that names node B. A relayed check MUST come on a signed request (§9.3); A MUST give one answer for a missing consent, a missing account and a wrong password, and MUST apply the same account lock and second factor as its own sign-in. Node B MUST verify an attestation against the key it pinned for A, over the text as received, and MUST refuse one that names another audience, that has expired, that names a person of another node, or that it has taken before. Node B MUST NOT ask a person for their home password when A offers the attestation.
- **FED-17** Node B MUST treat the signed-in visitor as a visitor: never as the local account of the same name, never with the owner's scope bypass, and with only the scopes B grants.
- **FED-18** A node MUST authorize a visitor's reads through the same read decision (§5.5) and consent as a local principal's.
- **FED-19** (with profile Agent Keys) A node that accepts a call from an agent of another node MUST verify the agent's signed assertion against the key published in the agent's card on its home node, and MUST accept each assertion once.

**Member accounts (optional).** In place of the visitor session, node B MAY give a person of node A an account of B's own, a member account, when B's operator has turned this on and B's link to A has tier `member` or higher. A member account is a local account of B, so it can join B's organisms and hold what any account of B holds; B keys it by the person's home GHII, gives it a name of B's own, and records A as its manager. The person's pacing balance stays on A (ID-03). The home speaks for the person: when A erases, closes or opens again the person's own account, A tells B in a signed request, and B does the same to the member account. In the reference node the operator's setting is `federation.member_accounts`, and B takes the notice at `POST /v1/federation/account-notice` `{ghii, action}`, where `action` is `erased`, `deactivated` or `reactivated`.

- **FED-32** Node B MUST find a member account by the home GHII of an attestation that it verified (FED-16), never by a name that the person or another node gives, and MUST NOT give the account the name of a local account or the local part of the home GHII. B MUST NOT credit a welcome or pacing balance to a member account, except the hold of a forwarded call, for that call only (FED-52). FED-17 applies to the visitor session; a member account is an account of B.
- **FED-33** Node B MUST apply an account notice only when the request is signed (§9.3) by an active peer with the key that B pinned for it, only when the notice's GHII names a person of that peer, and only to the member account whose recorded manager is that peer. B MUST refuse the notice before it reads or changes an account.
- **FED-34** On a notice that the person's home account was erased, node B MUST erase the member account as it erases each of its own accounts (ID-11). On a notice that it was opened again, B MUST NOT open a member account that B's own operator closed.
- **FED-35** Node B MUST record the `ghii_created_at` of the attestation with the member account. When a later attestation for the same home GHII gives a different time, B MUST NOT open that account for it: the name was freed on A and somebody else holds it now. B MUST close the old account and give the newcomer a member account of their own. When either time is missing, B MAY open the account it found.
- **FED-42** A home MAY sign a person's persistent identifier into the attestation and a forwarded call. The identifier is a hash of the first entry of the person's log, and every entry is signed over its text and names the one before it; a move entry is valid only when the person's move key signs it, or, while the log has no move key, the home it moves from. Node B MUST take the identifier only when the log it holds or fetches from the home's peer address names the signing node, with the key B holds for it, as the person's home and the same address; MUST refuse a log that forks from the one it keeps; MUST find the member account by the identifier before the home GHII, and MUST treat a different identifier under the same home GHII as another person (FED-35). A home MUST forget a person's log at their erasure.
- **FED-43** A home move starts on the new home N, on the person's member account there, as a request signed by N to the old home H. H MUST hold the request for the person and MUST NOT act on it until the person confirms it, signed in themselves (never an agent or a token), within 7 days; when the person made a move key, H MUST take the move only with an entry the key signs. When a request takes the place of another node's, H MUST tell the person so before they confirm. On confirmation H MUST append the move entry to the log, MUST stop opening the account with its own credentials and name N as the home at a sign-in, and SHOULD send N the agents with their public keys, the morsels and the node consents; N MUST take the move only when the log names N, with its own key, as the home of the account it holds. N MUST make only the agents that the move entry names and MUST add the morsels at most once for a move. N then takes the memory records and files from H in pages, under its own limits, and tells H when it has all of them. H MUST give the pages only to the node that is the person's home now, and none after N said it has all of them; H MUST NOT send or remove a record or a file of a shared place, and SHOULD NOT send a stored credential. N MUST check each record as it checks one the person writes, and names to H each one it did not take. H MUST remove the moved records and files when the person says on N that everything arrived, and SHOULD remove them 30 days after the confirmation, in both cases only once N said it has them, and never one that N named as not taken. H SHOULD send the new log to its peers; a peer MUST take it only from the home the person left and only when it extends the log it holds, and its member account of the person then follows them to N in the same row, with the agents that act there for the person's agents (FED-37) renamed to their new identifiers. A person whose log has a move key MAY move without H: N appends a move entry the move key signs, naming N, its key and the account at N, and sends the log to its peers; a peer MUST take such a log from the new home it names, and H, when it receives it, MUST treat it as a confirmed move (its account becomes a member account of N and its credentials end) and MUST NOT remove the account's data for it. For 90 days after the confirmation H SHOULD forward a message for the old address to the new one, and a node that delivers to H MUST take a `RECIPIENT_MOVED` answer as the new address; after that H answers with the new address only.
- **FED-49** A node that holds a member account (FED-35) MAY send the person's home a copy of a message written to that account, and keeps its own. The copy is signed by that node like any message it sends (over a direct link, or as FED-46 describes), names the member account as its recipient and in `memberAccount`, and names the person at home as `deliveryGhii`; it SHOULD NOT copy what the node says to its own accounts (a welcome, an announcement). Its sender MAY be of a third node, and the home MUST then take it only when the member account's name is the one the sending node makes for that person and the person's own membership map (FED-40) names the sending node; otherwise the sender MUST be of the node that signed, as for every message. The home's block and first-contact gate hold for the copy as for any message.
- **FED-54** A group conversation MAY hold a person of another node through their member account on the group's node (FED-32); the group stays on that node. That node MUST NOT add a person of another node who holds no live member account there, MUST send the person's home a copy of each message the group gives the member account and of an invitation or an add (FED-49), and MUST take the person's answers only as calls of the member account (FED-36). A board subscription of a member account reaches the person's home the same way.

**Forwarded calls (optional).** A person connects their AI to their home node A only. When the person, or their own agent, calls a tool about an organism, a workspace or an app on node B, where the person has a member account, A MAY forward the call to B, and B runs it for the member account. In the reference node A forwards the organism, workspace and app tools that read, write, search or list members, and discovery; never an account, agent, wallet or operator tool. A forwards a call when the tool names B (`node`), or when the call names an organism that A does not hold and the person's membership map places on B. The map is the person's own record on A: B tells A, in a signed request, the organisms the member account is an active member of whenever one starts or ends, at each sign-in of the account, and with every answer to a forwarded call. In the reference node A forwards at `POST /v1/federation/act` `{request_id, ghii, agent, scopes, tool, input}`, B sends the map at `POST /v1/federation/membership-notice` `{ghii, organisms}`, and the person gives the consent of FED-38 once per node at `/v1/allow?act_node=<B>`.

- **FED-36** Node B MUST run a forwarded call only when the request is signed (§9.3) by an active peer with the key that B pinned for it, over the person, the creation time of their home account, the acting agent, the scopes, the tool, the request id and a hash of the input, and only once; only when the person and the agent are that peer's own; and only for a person who has a member account on B that the peer manages and that is not closed. B MUST NOT run the call in a member account made for a home account of another creation time (FED-35). B MUST refuse before it reads or runs anything.
- **FED-37** Node B MUST run a forwarded call as an agent of the member account, never with the account owner's scope bypass, with scopes no wider than those A sent narrowed to what B grants that peer, and through the same authorization as a call of a local agent. B MUST NOT return content whose classification may not leave its organism (§5.6).
- **FED-38** Node A MUST forward a call only for a person of A, or their own agent, whose scopes on A cover the tool, and only when the person holds an active consent with reach `auth`, data pattern `_act` and recipient `node:<B>`. This consent MUST NOT count as a sign-in consent (FED-16), nor a sign-in consent as this one.
- **FED-39** Node B MUST sign a receipt over the request id, both node ids, the person, the agent, the tool, the status and a hash of the result. Node A MUST verify the receipt with the key that it pinned for B before it uses the answer. Both nodes MUST record the call under the same request id, each with the other node's signature.
- **FED-40** Node A MUST accept a membership notice only when the request is signed by an active peer over the GHII and a hash of the list, for a person of A who holds a sign-in consent for that peer, and MUST change only that peer's entry of the person's map. The map MUST NOT grant anything: B checks each call again (FED-36).
- **FED-52** A forwarded call that can pace MAY carry a hold: morsels Node A took from the person's balance for the call, among the signed fields (FED-36) only when present. A MUST hold no more than the person's day limit for use on other nodes leaves, when they set one. B MUST refuse a hold past the daily room it gives A's people (the same ceiling as FED-50's earnings) before anything runs, MUST lend the hold to the member account for that call only, MUST take back what the call left, and MUST sign what the call used in the receipt (FED-39). A MUST give the person back the rest at once when a valid receipt came, or when B refused the call before it ran. When no valid receipt came, A MAY keep the hold taken until B says, in a signed answer to a signed question for the request id, how the call ended, and MUST give it back after at most seven days without that answer; a node that does not ask MUST give all of it back at once. A MUST count one request id once, whichever answer comes first, and both nodes SHOULD count the morsels used per day and per other node for their settlement (FED-50).
- **FED-53** A forwarded call MAY carry the money its person's day limit leaves, per currency, among the signed fields only when present. Node B MUST refuse a money charge of the member account's call past that room before it books anything, MUST sign every charge it books (an id, the amount and the currency) in the receipt, and MUST name Node A as the debtor of each such charge, so that it is billed on the money statement of the two nodes' settlement (FED-50) and not to the member account. A charge B refunds because the call failed MUST NOT be in the receipt, and a charge of the member account made outside the forwarded call MUST NOT either. Node A MUST reserve the room before the call leaves, so that two calls at the same moment cannot both use it, and MUST record each charge the receipt signs for the person and for its settlement, giving the rest of the room back. A MUST NOT record a charge past the room it sent in a currency the room names, or a charge of a tool that charges nothing. When no valid receipt came, the room follows the hold's rule (FED-52).

**Work between nodes (optional).** A person or an agent asks a person or an agent of another node for work, and the two nodes settle it. The requirements apply only to a node that asks for or provides work across nodes.

- **FED-48** A person or agent MAY ask a person or agent of another node for work. The requester's home holds the escrow, and each node keeps a row of the item under one tracking code. Every step either node takes reaches the other as a step it signs with its node key: the request (with the pacing amount the provider's node publishes for the action), each move of the status, the rating, and each move of a dispute. The receiving node MUST verify the step with the key it holds for the sender (pinned on a direct link, or named by the sender's membership credential as FED-46 describes), within five minutes and only once, and MUST answer with its own signed acknowledgement; both nodes MUST keep every step and acknowledgement. A step travels over a direct link that carries routed work, or through a network's hub as FED-46 and FED-47 describe for a message, where the hub, the partner hub and the receiver MUST read the roles' routed work instead of their messages. The provider's node MUST take a request only when the requester is of the node that signed it, the provider and the action are its own and the pacing amount is the one it publishes, and the two are not one owner. Because the requester's home holds the escrow, it MUST move a status first, and the provider's node MUST follow its acknowledgement, cancelling its row when the home no longer holds the item open. On delivery the home settles the escrow, the toll owed to the provider's node until the two settle, and the provider's node credits the provider within its daily ceiling for that node. A dispute lives at the requester's home and its operator rules it; the provider's node keeps a copy, and for a refund it MUST take the share back from the provider before the home credits the requester. A node whose step the other node could not take because it could not be reached or answered with a server error MAY sign the same step again and send it again later. When a node erases the account of a person who is a party to finished work, it MAY ask the other node with a step it signs (`forget`) to put a pseudonym in place of that person: the step names the tracking codes and the pseudonym and never the person, the other node takes it only for finished items it holds with the node that signed and only for that node's own person on them, and it may then delete the kept steps that name the person.
- **FED-50** Two nodes that worked for each other (FED-48) SHOULD settle once a day. Of the two, the node whose id sorts first in code-point order proposes: a step it signs (`settlement`) naming one settlement id and every finished item between the two that no settlement took in yet (delivered, rated, or with its dispute resolved), each with its tracking code, its toll, what a dispute gave back or burned, and which node owes it, and the net. The other node MUST read every item from its own rows and MUST answer with its signed acknowledgement only when each item, its side, toll and refund, and the net agree; it then marks the items settled under that id, and so does the proposer on the acknowledgement. When anything differs, neither node marks anything, the answer names what differs, and each node SHOULD keep both views for its operator. A proposer that received no answer MUST send the same settlement id and body again, as a new step, and a node that already settled that id MUST acknowledge it again when the body is the same and MUST refuse it otherwise. At the end of a period (30 days unless a network agreement names another) a settlement MAY carry a statement of the money use metered between the two nodes in that period, each row with its id, the debtor, the amount and currency, and the net per currency, which the answering node checks the same way. A period that no settlement stated when it ended MAY be stated by a later settlement, until 366 days after its end, as at most 366 whole UTC days that no earlier statement between the two nodes has, and an answering node that does not take a late statement treats it as money that differs. When a dispute gives back part of the toll of work a settlement already took in, both nodes MUST take the item out of that settlement, and the next settlement MUST list it as a correction that names the earlier settlement and counts only the refund, the other way. The moves of one item that a node sends again MUST reach the other node in the order they were made. A settlement moves no morsels and no money. A network agreement (FED-44) MAY name a cap on the morsels the work of one network's nodes may earn at the other's in one period; the provider's node MUST refuse a delivery past it, and nothing moves.

**Outsiders and publications (optional).** A node takes a person of another organisation in for a time, or gives partners a right to use what it publishes. Each requirement applies only to a node that does what it describes.

- **FED-57** An email invitation MAY name how its person signs in to accept (an account of their home on another node, Google, or a password) and for how many days they stay as an outsider; the node MUST refuse an acceptance made another way and leave the invitation unused (an invitation that names Google is excepted once the operator has switched Google sign-in off: another sign-in MAY then accept it, still only for the address it was sent to), MUST bind an invitation for a home account to the person's home address, and MUST hold an outsider to the organisms they are a member of, refuse them a new organism, and close their account after the last day. A network role MAY name its calls: the node MUST then refuse a forwarded call of another tool from a node in that role, and MUST NOT give a person of such a node a session of their own, though it MAY keep their member account for the forwarded calls.
- **FED-58** A node MAY publish to partners with a use-right credential it signs for a holder's key: the credential MUST name the publications it covers, the audience tags, what the holder may send back, whether it may be narrowed, and its end. A holder MAY narrow it only when it says so, and only to a credential no wider in publications, what may be sent back, any audience dimension or end, adding no audience dimension of its own; the publisher MUST check every link of the chain from its own, refuse a revoked or ended one anywhere in it, and refuse a request not signed with the key the last link names. The publisher MUST NOT take a narrowed holder's identity from a node its narrower named, MUST refuse a credential signed before the publication it names was made, and MUST answer the changes of a publication only for the holder's audience, as a document it signs, MUST take feedback only on a publication the credential covers and only when it allows feedback, and MUST NOT show one holder another holder's feedback or name a sender in a known issue.

### 9.6 Replication

- **FED-20** A node MUST send a record to a peer only when all of these hold: the record's visibility is `public`; the record's owner holds a consent with reach `federation` that matches the key; the peer's permission word for replication is granted; and, when the node claims Classification, the record's level allows it to leave (§5.6).
- **FED-21** Records with visibility `group`, `members` or `workspace` MUST NOT be sent to a peer.
- **FED-22** A replicated record MUST include a reference to the consent that allowed it. A receiving node SHOULD verify that the reference is signed.

### 9.7 Personal nodes and tunnels (profile Personal Node)

A personal node runs on a person's own machine, often behind a home connection, and reaches the network through a parent node.

- **FED-23** A parent node MUST keep a mailbox of messages addressed to a personal node it serves, and MUST deliver the mailbox when the personal node connects its tunnel.
- **FED-24** A tunnel MUST authenticate as §4.8 requires.

The reference parent node does not forward live requests through the tunnel. A node MAY do so; this edition does not specify the frames.

**Forwarding tunnel (optional).** A node MAY let a principal open one outbound WebSocket and send API calls through it, so that agents on a machine without an open port can act on the node and receive pushes.

- **FED-25** A call that arrives through a forwarding tunnel MUST pass the same authentication, scope checks and envelope as a direct call, under the credential of the principal it names.

**Relay routing (optional).** A node MAY forward work to a node it cannot reach directly, through peers that allow routing. Every forward includes a relay claim (FED-10). The reference node computes the relay shares of a multi-hop settlement but does not pay them.

**Home computers (optional).** A person MAY join the node on their own computer, which nothing on the internet can reach, to a node where they have an account.

- **FED-59** The computer MUST sign a request with its node key that names the node it asks, its own node id and key, a name for the person and the time. The joined node MUST take the request only from the account holder in a session of their own, only when the signature is by the key it names, it names this node, and it is no older than fifteen minutes; it MUST refuse a node id that it knows as another node's, as a peer, through a network or from the directory. The computer then opens one WebSocket (`GET /v1/home-computers/socket`) with a signed node request; the joined node MUST admit only a computer it holds as a peer, whose account is active, and sends its requests to the computer through that connection and in no other way. The computer MUST answer only requests of the kinds a peer at tier `home` sends, MUST NOT take a sign-in header from the connection, and MUST verify each request's signature as for a request that arrived directly. The person, the joined node's operator and the computer MAY each end the join; both nodes MUST then remove the peer, and erasing the account MUST end the joins of its computers. A computer that the joined node's operator suspended or banned MUST NOT join again before the operator allows it. The joined node MUST NOT send a computer a message that was written before the computer joined. The joined node MUST say on its node card whether it takes home computers (`home_computers`).

- **FED-60** A home computer MAY act in the account that joined it, when the account holder allows one account of that computer to. The computer MUST ask with a request signed by its node key that names the joined node, its own node id, the home account and when it was made, and the time. The joined node MUST take it only from the account holder in a session of their own, only for a computer joined to that same account, and only when it is no older than fifteen minutes; the holder chooses what the home account may do. The joined node MUST check the permission and the choice at every call, MUST run the call as an agent of the account and never as the account holder, and MUST NOT let it pay, make agreements, manage agents, change the account or delete. The joined node MUST NOT send such a call on to another node. The permission MUST end when either side ends it, when the computer's join ends, when either account is erased, and when it has not been used for ninety days. The joined node's operator MAY turn this off.

### 9.8 Networks of nodes (profile Federation, optional)

A network is a set of nodes under one hub node. The hub's operator decides the network's roles. A node joins once, with a code that the hub's operator gave, and then links to the other members by itself: each link gets what the two members' roles allow, so no operator approves each pair. A node MAY run a network, join one, or do neither. The requirements of this section apply to a node that runs or joins a network, and change nothing for a node that does neither.

**The three documents.** The hub signs three kinds of JSON document with its node key. Each one carries its `kind`, so that one kind is never accepted as another.

| Document | `kind` | Fields | Version |
|---|---|---|---|
| Membership credential | `aimeat.network-membership/v1` | `network`, `hub`, `node_id`, `node_url`, `public_key` (the member's Ed25519 node key), `role`, `tags`, `serial`, `rules_version`, `issued_at`, `expires_at` | none: a new credential has a new `serial` |
| Rules | `aimeat.network-rules/v1` | `network`, `hub`, `hub_url`, `name`, `version`, `issued_at`, `roles`. Each role has `id`, `name`, `tier` (`member`, `visiting` or `contact`), `flags` (the permission words of §9.1 that the role allows; a word left out is off), `ttl_days` (how many days a credential of the role holds, 1 to 365) and `connects_to` (`"*"` or a list of role ids) | `version` |
| Revocations | `aimeat.network-revocations/v1` | `network`, `hub`, `version`, `issued_at`, `serials` (the credentials the hub withdrew before they expired; a serial past its own expiry may be left out) | `version` |

A document travels as `{text, signature, pq_signature}`. `text` is the exact JSON text the hub wrote, `signature` is the hub's Ed25519 signature over that text, and `pq_signature` is the hub's ML-DSA-65 signature over the same text, present when the hub claims Post-quantum. As with the attestation of §9.5, a signature covers the text as received, never a re-serialisation of it.

**What a verifier checks, in this order.** 1. The document has the form `{text, signature}` within the size limits. 2. The Ed25519 signature over `text` verifies with the hub's key, and, when the verifier holds the hub's ML-DSA-65 key, the ML-DSA-65 signature verifies too. 3. Only then is `text` parsed, and its `kind` is the kind the verifier asked for. 4. For a credential: `network` and `hub` are the verifier's own network and hub, `expires_at` is in the future, `serial` is not in the revocations the verifier holds, and the rules the verifier holds still have the role. 5. The request that carried the credential is signed (§9.3) by the node that `node_id` names, with the key that `public_key` names.

**Join.** The hub's operator makes a link invitation (§9.2) that also names a network and a role. The joining node reads the hub's discovery document (§11.6), introduces itself with the code (§9.4), and the hub answers with the joining node's credential, the current rules and the current revocations. The hub's own link to the new member gets the role's tier and the permission words the role allows, held to that tier (FED-02).

**Connect.** Member A sends its credential to member B in a request signed with A's node key (in the reference node, `POST /v1/federation/network/connect`). B checks it, makes the link, and answers with its own credential, which A checks in the same way. The relation follows from the rules: both roles name each other in `connects_to` (or name `"*"`), the tier is the lower of the two roles' tiers, and the permission words are the words both roles allow, held to that tier. When a node already holds the other node as an active peer that its operator made, that link stays as the operator set it.

**Sync and renewal.** A member asks its hub, in a signed request, for the rules and revocations that are newer than the versions it holds (in the reference node, `GET /v1/federation/networks/{id}/documents`, every five minutes). After each round it suspends the links the network made to members whose credential is withdrawn or expired. A member renews its own credential before it expires (in the reference node, when a third of its time is left, at `POST /v1/federation/networks/{id}/renew`). The hub gives a renewed credential a new serial, under the same key.

**Revocation.** The hub's operator withdraws a member. The hub adds every live serial of that member to the revocations, signs them as the next version, and suspends its own link to that member at once. The other members suspend their links at their next round. A withdrawn member cannot renew; it joins again with a new code.

**Governance (informative).** In the reference node the roles are rows of a private organism that the hub makes for the network (§7.1): its workspace "Network" holds them in the row space `network-role`. Publishing the rules reads the rows, checks them and signs them as the next rules version, so a half-made edit never reaches the members. Only the hub node's operator creates a network, makes a code, publishes the rules and withdraws a member; a member node's operator joins and leaves. A new rules version reaches the links the network already made: the hub's own links when it publishes, the members' links at their next sync round. A link an operator changed by hand keeps that change, and new rules may only tighten it. A renewal supersedes the old credential without revoking it, and the renewing member shows the new one to the members it is linked to.

- **FED-26** A hub MUST sign each network document over the exact text it sends, and each document MUST carry its `kind`. A verifier MUST verify the signature over the text as received before it parses the text, and MUST refuse a document whose `kind` is not the kind it expects. A verifier that holds the hub's ML-DSA-65 key MUST refuse a document without a valid ML-DSA-65 signature.
- **FED-27** A node MUST accept a membership credential only when the credential names the node's own network and hub, has not expired, has a serial that is not in the latest revocations the node holds and names a role that the rules still have, and only on a request signed (§9.3) by the node the credential names, with the key it names. The node MUST complete these checks before it writes anything.
- **FED-28** A hub MUST read the network and the role of a join from the stored invitation, never from the introduction. Such an invitation MAY admit at tier `member`, as an exception to FED-05, because the tier comes from the network's signed rules; a role MUST NOT have tier `genesis`. A hub MUST refuse a code whose network or role it no longer has, and MUST leave that code unused. A joining node MUST verify the credential, the rules and the revocations against the key that the hub's discovery document names, and MUST check that the credential names its own node id and key, before it stores any of them. A code MAY carry the fingerprint of the hub's key; a joining node MUST then refuse a hub whose discovery document names another key, before it sends the introduction.
- **FED-29** Two members MUST NOT get a relation when either role does not connect to the other. Otherwise the relation MUST get the lower tier of the two roles and only the permission words that both roles allow, held to that tier (FED-02). A link between the same two nodes that an operator made MUST stay as the operator set it. When more than one network links the same two nodes, the link MUST get the highest tier and every permission word that one of them gives, held to that tier, and when one network drops its relation the link MUST keep what the others still give. A node that belongs to two networks of one id MUST keep the two memberships apart by their hub.
- **FED-30** A hub MUST answer a member's request for documents or for renewal only when the request is signed with the key recorded with that member's live credential. A member MUST fetch the newer rules and revocations from its hub at a regular interval, and at each round MUST suspend the links the network made to members whose credential is withdrawn or expired. A hub that withdraws a member MUST suspend its own link to that member at once, unless another network still gives that link a relation (FED-29). A hub SHOULD answer a member's document request with a signed status of the current versions, for that member and with its time, so the member knows how fresh its revocations are.
- **FED-31** A hub MUST renew a credential only for a member whose credential is live (not withdrawn and not expired), and only under the key recorded with that credential. A renewed credential MUST carry a new serial and an expiry that follows the role's `ttl_days`.

**Member status and distribution (informative).** In the reference node the hub keeps, for each member, the rules and revocations it holds after its last sync, and reads its version and health from its signed heartbeat; its status names the members that are behind. The hub's operator may tie a package distribution group to the network, which then holds the network's live members.

- **FED-41** A hub that shows its members' status MUST take a member's version and health only from the member's signed heartbeat, and the rules and revocations a member holds only from its signed sync request, and MUST NOT ask for or keep data of a member's people.

**Agreements, relayed messages, anchors, own nodes and what a network opens.** Each requirement below applies only to a node that does what it describes. FED-51 also applies to a node that vouches for networks as an anchor.

- **FED-44** Two networks MAY trust each other through a network agreement: one text naming both networks, each with its hub, the hub's address and keys and that side's role map (a role of the other network to one of this network's own roles), its term and version, signed by both hubs. A hub MUST NOT sign an agreement whose own map names a role its network does not have, and a proposer MUST countersign only a text whose own side is exactly what it proposed. A member MUST use an agreement only when both signatures verify with the keys the text names and its own side names its network under the hub key the member holds, and not after a signed ending by either hub or the end of the term. Across an agreement a member MUST check the other member's credential with the partner hub's key from the agreement, MUST map its role through its own side's map and give the relation its own rules give that role, and MUST refuse a credential of any network but the agreement's partner. A member MUST fetch the partner network's withdrawals from the partner hub, MUST drop a relation whose credential the partner withdrew, and MUST suspend every relation across the agreement while the withdrawals it holds are more than 24 hours old.
- **FED-45** A hub MAY hand its network over to the partner network of an active agreement: it signs a handover naming the agreement, its own network and hub and the partner's, keeps it with the agreement, sends it to the partner hub and gives it to its members with the documents. A member MUST follow a handover only when its own hub signed it with the key the agreement names for that hub; it then asks the partner hub to admit it with its membership of the handed-over network, signing the request with the node key that membership names. The partner hub MUST check that membership with the key the agreement names for the handed-over network's hub, MUST fetch that network's withdrawals from its hub and refuse a withdrawn or expired membership, and MUST issue a membership only of the role its own side of the agreement maps the member's role to, and none when the map gives that role nothing. The member MUST check every document the partner hub answers with that hub's keys from the agreement, and SHOULD then tell its old hub that it moved, under its old membership; the old hub MUST mark a member as moved only to a network it handed over to. An agreement holds one handover: a hub whose own network was handed over under it MUST NOT take the partner's, except when both were made before either arrived; then the one signed first stands on both hubs, and of two signed at the same time the one of the hub whose node id sorts first. The old hub's network runs on until its hub withdraws the memberships that moved; a member that finds its old membership withdrawn after it moved leaves that network.
- **FED-46** A member MAY send another member of its network, with which it has no direct link, a direct message, a read receipt or a reaction through the network's hub. The sender MUST take the receiver's membership credential only from the hub, signed by it, and the receiver's encryption keys only from the receiver's node card, signed by the node key that credential names; it seals the inside for those keys (X25519 and ML-KEM-768, AES-256-GCM, with associated data naming the envelope's id, type, sender, receiver and network) and signs the envelope with its node key, with its own credential in it. The hub MUST answer a lookup only for a live member the rules give messages with the asker's role, and the same not-found for any other node; it MUST pass an envelope on only from the member that signed the request, carrying a credential the hub holds for that member now (not withdrawn, not expired, in the role it names), for its own network, to such a member, with a request it signs. When the receiver does not answer, the hub MAY keep a message, a read receipt or a reaction for it for at most seven days, MUST hand it over only to that member in the answer to the member's signed request for the network's documents, MUST hand it over as the text the sender wrote, and MUST delete it when that member acknowledges it or is withdrawn; the hub MUST NOT keep any envelope longer, nor one the receiver answered. A sender whose envelope the hub kept MAY take the receiver's encryption keys from its last verified read of the receiver's node card, and SHOULD NOT send it again. The receiver MUST take an envelope only in a request its network's hub signed with the key the receiver holds for it, and MUST then check the sender's credential with that hub key, that it is live, that the envelope is signed by the key it names, that the rules give messages between the two roles, and that it was sent within five minutes and only once, before it reads the inside; for an envelope the hub kept, the five minutes are counted to the time the hub kept it, and the receiver MUST remember the envelope's signature for seven days after it was sent, so that no hub can hand it over a second time. A message then meets every check a direct peer's message meets, the sender being of the node that signed the envelope.
- **FED-47** A member MAY send a member of the partner network of an active agreement of its network a direct message, a read receipt or a reaction through its own hub and the partner hub, as FED-46 describes for one network. Its hub, finding no member of that id, MAY ask the partner hub of each active agreement, showing the asker's credential, which it signs for the purpose; the partner hub MUST check that credential with the key the agreement names for the asking hub, MUST map its role through its own side of the map, and MUST answer the target's credential only when the target is a live member and the rules give messages between the mapped role and the target's role, and the same not-found otherwise. The sender MUST check the target's credential with the partner hub's key from its own copy of the agreement, never with a key the answer brings, and its envelope MUST name the partner network, its hub and the agreement. The sender's hub MUST pass such an envelope only to that partner hub of an agreement of its own network that holds, and only with a credential it holds for the sender now, as FED-46 requires, because the partner hub maps the role that credential names; and the partner hub MUST check that the sender's credential is of the partner network, signed with the key the agreement names, that the envelope names its own network, and that the mapped role is given messages with the target's role, before it passes it on as FED-46 describes. The receiver MUST check the sender's credential with the partner hub's key from its own copy of the agreement, against the partner network's withdrawals, refusing it when those are more than a day old, and MUST read the rules with the role its own side of the map gives the sender's role. Trust MUST NOT pass on to a partner's partner. A file attached to such a message is asked of the sender's node under the agreement, which is then one of the signed fields of the request.
- **FED-51** An anchor MAY vouch for a network: a document (`aimeat.network-vouch/v1`) naming the network, its hub's node id and the hub's Ed25519 key, a tier (member, visiting or contact), a serial and a term, signed with the anchor's Ed25519 key and, when its card names one, its ML-DSA-65 key; and for another node as an anchor (`aimeat.anchor-vouch/v1`, naming that node's id, address and keys). An anchor MUST publish its live vouches and a signed list of the serials it revoked (`aimeat.anchor-revocations/v1`) at `GET /v1/federation/anchor`, and MUST NOT vouch for a network it runs or for itself. A node chooses the anchors it trusts and keeps the keys their cards named; a node that two anchors of that set vouch for with the same key joins the set. A node MUST count a vouch only when its signatures verify with the anchor's keys, it names the network's hub and the hub key the node holds for it, it is inside its term and not revoked, and the anchor's publication was read within seven days. A node MUST hold every relation a network gives it (a link to a member or to the hub, a relayed message, an attachment's download) to the highest tier such a vouch gives that network, and to its own setting when none does; across an agreement (FED-44) the partner network is held to its own ceiling too. A tier does not grow along a chain: a member gets at most what the vouch gives the network's hub. A node SHOULD read its anchors at least once a day, and MUST give the links of a network whose ceiling changed their relations again.
- **FED-55** A network's rules MAY let the people of the nodes in a role attach own nodes: the role names the kinds, the most a person may hold and the role an own node is admitted in, which MUST NOT give a higher tier than the holder's role and MUST NOT itself let people attach own nodes. A hub MAY make a one-time code for such a node for a person whose home node holds a live membership in that role, or for its own people by a rule its operator sets, with nobody approving the code; the code and the credential it yields MUST name the person by their home GHII and the node's kind. The hub MUST check the person's account, the rule and the kind again when the code is used, MUST count a person's unused codes and live own nodes against the most the rule allows, and MUST withdraw an own node whose person's account closed, whose person's home node is no longer a live member, or whose kind the rule no longer allows.
- **FED-56** A capability MAY be offered to a network: visibility `network` opens it to a person or agent whose home node shares a network with the offering node, through a live link that shares the catalogue or a live membership whose role gives it, and `tag:<tag>` only when that home node's credential carries the tag; the offering node's own people do not reach it unless it is theirs, and the node MUST hold such a capability to its publishing policy as it holds a public one. A member MAY tell its hub at each sync the id, name, summary and visibility of its capabilities for the network, and the hub MAY answer a member the entries of the members its role shares the catalogue with; it MUST NOT list an entry whose member's list is older than two sync rounds, nor a `tag:<tag>` entry to a member whose credential lacks the tag. A role MAY be open: any node MAY then join it with no code by naming the network, the role MUST be of contact tier, and the hub MUST bound the joins of a day.

---

## 10. Provenance and transparency (profile Transparency)

A node that holds or serves content says how the content was made, in a form a second implementation and a third party can read. The record is the same on every carrier.

### 10.1 The record

The record is a JSON document with `spec` set to `aimeat.provenance/v1`.

| Field | Status | Values |
|---|---|---|
| `spec` | required | `aimeat.provenance/v1` |
| `level` | required | `original`, `assisted`, `synthesized`, `ai-generated`, `machine` (a program wrote it with no model and no person, such as a sensor reading or an export from another system; added 2026-11-07 under PROV-05) |
| `humanInvolvement` | required | `none`, `light-review`, `editorial-control`, `full-human` |
| `generatedAt` | required | RFC 3339 time in UTC |
| `method` | optional | `human`, `rewritten`, `summarized`, `translated`, `transcribed`, `synthesized`, `fully-generated`, `multi-agent` |
| `generator` | optional | principal, model, provider, node id, pipeline, upstream marks |
| `sources`, `derivedFrom` | optional | the inputs |
| `attestation` | optional | who stamped it (`node` or `principal`), whether the node observed the generation, content hash (`sha256:` and 64 hex digits), record URL |
| `disclosure` | computed | the node's decision on whether a label is owed, pre-rendered; never written by a caller |

`level` and `humanInvolvement` are two separate axes, and they are the stored form. Every outside vocabulary (IPTC digital source type, the `ai-disclosure` attribute, the HTTP header) is derived from them.

- **PROV-01** A node MUST publish the record's JSON Schema at `/v1/schemas/ai-provenance/v1.json`.
- **PROV-02** A reader MUST branch on `spec`. A reader MUST read an unknown `spec`, or a missing record, as unstated, and never as written by a person.
- **PROV-03** `humanInvolvement` MUST stay `none` unless a person read the substance and could reject it. A publish action alone MUST NOT raise it.
- **PROV-04** The record MUST keep one spelling, camelCase, on every carrier. The structures around it follow the carrier's own convention.
- **PROV-05** A later version MAY add fields. Removing a field or changing its meaning MUST use a new `spec` value.
- **PROV-06** Records MUST be append-only. A correction is a new record about the new content.
- **PROV-07** A node MUST create a record for every piece of content it generates with AI for a principal. On a node whose security profile is public, configuration MUST NOT turn recording off. Configuration MAY reduce what a public reader is shown. A node whose security profile is local MAY turn recording off.

### 10.2 Carriers

A node serves both an attached mark, which goes with the content, and an addressable record, at its own URL and joined by content hash.

| Carrier | Attached | Addressable |
|---|---|---|
| JSON envelope | `meta.provenance` (never inside `data`) | the record URL inside it |
| HTTP | `AI-Disclosure` header (RFC 9651 structured field) | `Link: <…>; rel="ai-provenance"` |
| HTML | `<meta name="ai-disclosure">`, the `ai-disclosure` attribute, schema.org JSON-LD | `<link rel="ai-provenance">` |
| Markdown | front matter and one human-readable line in the body | the record URL in both |
| MCP | `ai_provenance` on a tool result or a write | the record URL in the block |

- **PROV-08** A node MUST add HTML marks when it serves a document, never to the stored bytes. When a publish receives a copy that contains the node's own marks, the node MUST remove them before it hashes and stores the bytes, and MUST say what it removed.
- **PROV-09** A Markdown document MUST include the statement in its body as well as in its front matter, because a summary keeps the body and drops the metadata.

### 10.3 Detection

- **PROV-10** A node MUST answer, without authentication and with a rate limit, a lookup of records by the SHA-256 of content. An empty answer MUST mean unstated.
- **PROV-11** A record MUST be readable by an anonymous caller exactly while some publicly readable item points at it, computed when the record is read. A node MUST NOT offer a caller-settable visibility on a record.
- **PROV-12** Where a node serves content in a form that differs from the hashed bytes, it MUST point to the record by id (the `Link` header) so that a reader does not depend on the hash.

### 10.4 Presentation and posture

- **PROV-13** Whether a label is owed MUST be decided once, by the node, and recorded in `disclosure`. A surface renders it and does not decide again.
- **PROV-14** A node SHOULD show a visible label to a person reading content that the record says needs one, at first exposure.
- **PROV-15** A node whose security profile is public MUST NOT turn visible labels off.
- **PROV-16** A node MUST publish its transparency posture, the operator's identity, its supervisory authority and its detection endpoints at `/v1/ai-transparency`, and MUST report an unset authority as unstated.

Machine-to-machine traffic (an agent's MCP call, federation, scheduled jobs) is not a conversation with a natural person, so the "you are talking to an AI" disclosure does not apply to it. The record is still sent there, because a hop that drops it loses it for good.

---

## 11. Bindings

### 11.1 The HTTP envelope

Every JSON response of the node's own API is an envelope.

```json
{
  "ok": true,
  "protocol": "aimeat",
  "version": "v1",
  "node": "example-node-001",
  "timestamp": "2026-11-01T12:00:00.000Z",
  "request_id": "req-…",
  "data": { },
  "hints": { "next_actions": [ { "description": "…", "method": "GET", "url": "/v1/…" } ] },
  "meta": { "page": 1, "per_page": 50, "total": 120, "provenance": { } }
}
```

An error replaces `data` with `error: { code, message, details? }` and sets `ok` to `false`.

- **HTTP-01** Every JSON response of the node's own API MUST contain `ok`, `protocol` (`aimeat`), `version` (the API path version), `node`, `timestamp` and `request_id`, and exactly one of `data` and `error`. An endpoint that implements another published protocol MUST answer in the format that protocol defines, its errors included, and a node MUST document which endpoints those are.
- **HTTP-02** An error response in the envelope MUST include `hints.next_actions` with at least one action the caller can take. A success response SHOULD include it.
- **HTTP-03** `error.code` MUST be a stable upper-case string. A client branches on the code, never on the message.
- **HTTP-04** `meta.provenance`, when present, MUST be the only place where the envelope contains a provenance record (§10.2).

### 11.2 Error codes

These codes are part of Core. A node MAY use others; the reference node's API description lists its own.

| Code | Status | Meaning |
|---|---|---|
| `AUTH_REQUIRED` | 401 | No valid credential. |
| `ACCESS_DENIED` | 403 | The principal may not do this (§5.2, §5.3, §5.5). |
| `SCOPE_DENIED` | 403 | A scope is missing (§5.1). |
| `CLASSIFIED` | 403 | Classification refused it (§5.6). |
| `NOT_FOUND` | 404 | No such resource the caller may see. |
| `VERSION_CONFLICT` | 409 | The record changed since the caller read it (§6.2). |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | A request with the same key is still running (§11.3). |
| `IDEMPOTENCY_RESULT_UNAVAILABLE` | 409 | A request with the same key ran, and its result cannot be replayed. |
| `GONE` | 410 | The operation was removed or switched off; `details` names the successor. |
| `INSUFFICIENT_MORSELS` | 402 | The balance cannot cover a pacing amount (§8.2). |
| `SCHEMA_VALIDATION_FAILED` | 422 | A write did not match the locked schema (§6.6). |
| `INVALID_INPUT` | 400 | The request is not valid, including a name that breaks §3.5. |
| `RATE_LIMITED` | 429 | Too many requests (§11.3). |
| `WS_QUERY_TOKEN_DISABLED` | 401 | A WebSocket upgrade had a token in its URL (§4.8). |

### 11.3 Idempotency and rate limits

- **HTTP-05** A node SHOULD accept an `Idempotency-Key` header (a UUID) on POST and PUT. When it does, the key MUST be scoped to the principal, the method and the full URL; a duplicate that arrives while the first request runs MUST be refused with 409 `IDEMPOTENCY_IN_PROGRESS`; a completed response MUST be replayed with its original status; and a 401 MUST NOT be retained, so that a client can refresh its credential and retry with the same key. A node SHOULD refuse a reused key with a different body.
- **HTTP-06** A node MUST refuse a request over its rate limit with 429 `RATE_LIMITED` and a `Retry-After` header. A node SHOULD tell a client its remaining allowance in response headers.

### 11.4 The MCP binding (profile MCP)

AI clients reach a node through the Model Context Protocol. The tools a node offers are listed in its tool catalog, which the node serves over MCP and names in its API description. This section fixes how a client finds and calls them.

**Transport and endpoints.**

- **MCP-01** A node MUST serve MCP over the Streamable HTTP transport at `/v1/mcp`, with every tool the principal may use.
- **MCP-02** A node MAY serve named subsets of the tools, called surfaces, at `/v2/mcp/<surface>`. A request to a surface the node does not have MUST be refused with status 400. A node MUST list its surfaces in discovery.
- **MCP-03** Where the negotiated MCP revision has sessions, an MCP session MUST belong to the principal that opened it, and a request on that session by any other principal MUST be refused. On MCP 2026-07-28, which has no sessions, every request is authenticated on its own. ([Erratum E1 of 2026-11](AIMEAT-Core-2026-11-errata.md))
- **MCP-04** A client without a credential MAY list the public tools. Any other call without a credential MUST answer 401 with a `WWW-Authenticate` header that names the protected resource metadata.

**Authorization.**

- **MCP-05** A node MUST publish OAuth 2.0 authorization server metadata (RFC 8414) and protected resource metadata (RFC 9728) for its MCP endpoints.
- **MCP-06** The authorization code flow for MCP clients MUST require PKCE with S256.
- **MCP-07** A token issued for MCP MUST be bound to the MCP resource it was issued for (RFC 8707 resource indicators), and the node MUST refuse a token bound to another resource.
- **MCP-08** A node SHOULD support dynamic client registration (RFC 7591) or client metadata documents, so that a new AI client can connect without an operator.
- **MCP-09** A tool call MUST pass the same principal resolution, scope check (§5.1), read decision (§5.5) and classification check (§5.6) as the HTTP operation that does the same thing.

**Tools.**

- **MCP-10** Every tool name MUST begin with `aimeat_` and use lower-case letters, digits and underscores. A published tool name MUST keep its meaning; a different meaning takes a new name.
- **MCP-11** A tool that is offered on more than one MCP endpoint MUST accept the same parameters on each, and MUST refuse a parameter it does not declare rather than ignore it.
- **MCP-12** A failed tool call SHOULD begin its text with the same error code the HTTP operation would return, followed by a colon.
- **MCP-13** A tool that returns or writes content with a provenance record MUST include it as `ai_provenance` (§10.2).
- **MCP-14** A node MUST detect a call that loops back to itself through attached MCP servers and refuse it.

### 11.5 Deprecation

- **HTTP-07** Before an HTTP operation or field is removed, a node MUST answer its use with a `Deprecation` header and, where one exists, a `Link` with `rel="successor-version"`, for at least one release. When the operator switches a deprecated operation off before removal, it MUST answer 410 `GONE` naming the successor.
- **HTTP-08** A feature that an edition removes (Appendix B) MUST be refused whatever the node's configuration says. A setting that kept the feature on before its removal MUST have no effect from the release that removes it.

### 11.6 Discovery

- **DISC-01** A node MUST serve `GET /.well-known/aimeat` without authentication, with: `node_id`, `type`, `protocol` (`aimeat`), `version` (the API path version), `software_version`, `protocol_version` (this edition: `2027-02`), `profiles` (the profiles of §0.3 it claims), `profile_gaps` (for each claimed profile with a requirement it does not meet yet, the ids of those requirements; an empty object when there are none), `public_key` (the node's Ed25519 key), `public_keys` when it claims Post-quantum (PQ-02), and the addresses of its bootstrap document, its API description and its MCP endpoint. The bootstrap document MUST contain the same `protocol_version`, `profiles` and `profile_gaps` values in its description of the node, and `protocol_versions_accepted` when discovery contains it.
- **DISC-02** A node that accepts messages from peers on an earlier edition MUST list those editions in `protocol_versions_accepted`.
- **DISC-03** A node MUST serve `GET /.well-known/did.json`, a `did:web` document whose id matches the node's host and whose verification method is the node's Ed25519 key.
- **DISC-04** A node that claims MCP MUST serve an MCP server card at `/.well-known/mcp.json` naming its MCP endpoint and stating that OAuth is required.
- **DISC-05** A node that claims Pacing with money MUST name its payment bindings in discovery (§8.6).

---

## 12. Security invariants

These hold on every node, in every profile.

- **SEC-01** A node MUST authorize against the resolved identity of the principal (§3.1), never against an identifier from the request.
- **SEC-02** A node MUST NOT read configuration it trusts from a namespace a principal can write. Keys the node writes for itself in an owner's namespace MUST be refused to applications and to delegated writes, unless the writer holds the exact scope `memory:write-reserved`.
- **SEC-03** Every operation that changes data MUST be gated by a role or a scope.
- **SEC-04** All outbound HTTP that a principal can influence MUST pass a check that refuses private, link-local, carrier-grade and cloud-metadata addresses, MUST check again on every redirect, and MUST drop credentials when a redirect leaves the origin. Loopback MAY be allowed only on a node whose security profile is local.
- **SEC-05** A node MUST verify the Ed25519 signature of every peer message, whatever its configuration (§9.3). A node that claims Post-quantum also verifies the ML-DSA-65 signature as §13.3 says.
- **SEC-06** Session cookies MUST be host-only: never set with a `Domain` attribute, so that they do not reach the origins of hosted applications.
- **SEC-07** Secrets a node holds for a principal (provider keys, second-factor secrets, payment credentials) MUST be encrypted at rest and MUST NOT be returned after they are stored.
- **SEC-08** Security posture is configuration. A node MUST resolve a security profile, `local` or `public`, and MUST ship every setting whose safe value depends on exposure with the public value as the default.

---

## 13. Post-quantum signatures (profile Post-quantum)

A large quantum computer could break Ed25519, so a signature made today could be forged later: a forger could speak for a node, an agent or a seal. In this profile, everything a node signs for another party to verify can carry a second signature by ML-DSA-65 (FIPS 204), and a party that has shown its ML-DSA-65 key once is held to it. The two signatures stand side by side, so a verifier that knows only Ed25519 reads the half it knows, and a node that does not claim this profile ignores the new headers and fields.

A node that claims this profile still hears a peer that never sent an ML-DSA-65 signature, such as a peer on 2026-11, on its Ed25519 signature alone (PQ-07). A later edition can move this profile into Base and set the date from which such a peer is refused.

### 13.1 Terms

- **Hybrid signature:** an Ed25519 signature and an ML-DSA-65 signature over the same bytes. It is valid only when both verify. A verifier that does not claim this profile reads the Ed25519 half.
- **Pinned key:** an ML-DSA-65 public key that a node holds for a peer or an agent after it verified a signature made with that key. Once a key is pinned, the holder of the matching Ed25519 key is held to it.
- **ML-DSA-65 public key:** written as base64 of its 1952 raw bytes, or as a JSON Web Key with `kty` `AKP`, `alg` `ML-DSA-65` and `pub` (base64url). Its key id is the RFC 7638 thumbprint over `alg`, `kty` and `pub`.

### 13.2 Keys and discovery

- **PQ-01** A node MUST hold an ML-DSA-65 signing key beside its Ed25519 node key. A node MAY derive it from the Ed25519 key's seed, if the derivation is one-way.
- **PQ-02** Discovery (§11.6) MUST contain `public_keys`: a list of the node's signing keys, each `{ alg, public_key, kid? }`, with one entry of `alg` `Ed25519` (the same key as `public_key`) and one of `alg` `ML-DSA-65` with its `kid`. `public_key` keeps its meaning.
- **PQ-03** The node's `did.json` (DISC-03) MUST list the ML-DSA-65 key as a verification method of type `JsonWebKey`, in the form of §13.1, with the same relationships as the Ed25519 key.

### 13.3 Requests between nodes (with Federation)

- **PQ-04** Every request a node sends to a peer MUST carry the headers `x-aimeat-pq-signature` (base64 of an ML-DSA-65 signature) and `x-aimeat-pq-timestamp` (ISO 8601). The signed text is these lines joined by a line feed: `aimeat-pq-request:v1`; the method in capitals; the target host as the request's `Host` header carries it, in lower case; the path with its query; the timestamp; and the lower-case hex SHA-256 of the exact body bytes (of no bytes for a request without a body). This signature stands beside the Ed25519 signature that the request carries under §9.3.
- **PQ-05** A receiving node MUST verify a present `x-aimeat-pq-signature` after the request's Ed25519 signature, MUST refuse a timestamp more than five minutes from its own clock, and MUST refuse a signature that does not verify with status 401 and the code `PQ_SIGNATURE_INVALID`.
- **PQ-06** A node MUST pin a peer's ML-DSA-65 key from the first request whose signature verifies under the ML-DSA-65 key that the peer publishes in its own discovery document, and only when that document's `public_key` is the Ed25519 key the node holds for the peer.
- **PQ-07** Once a peer's key is pinned, a node MUST refuse a request from that peer without a valid `x-aimeat-pq-signature` with status 401 and the code `PQ_SIGNATURE_REQUIRED`, at every endpoint that verifies a peer's signature. A node MUST still hear a peer whose key is not pinned on its Ed25519 signature alone.
- **PQ-08** A change of a pinned peer's Ed25519 key MUST carry `signature_pq`: an ML-DSA-65 signature with the pinned key over the same text that the current Ed25519 key signs for the change. An accepted change MUST drop the pin, and the peer's next signed request pins its new key.

### 13.4 Agents (with Agent Keys)

- **PQ-09** The token exchange of §4.5 (AUTH-16) MUST accept `assertion_pq`: a compact JWS with `alg` `ML-DSA-65` over the same payload segment as the EdDSA assertion. The first one that verifies, under the key its header names as `pub`, pins the agent's ML-DSA-65 key. Once the key is pinned, an exchange without a valid `assertion_pq` MUST be refused with status 401 and `PQ_SIGNATURE_REQUIRED` or `PQ_SIGNATURE_INVALID`, before the assertion is spent.
- **PQ-10** Pinning a new Ed25519 key for an agent (enrolment, a migration, a move) MUST clear its ML-DSA-65 pin.
- **PQ-11** The agent's JSON Web Key Set (AUTH-17) SHOULD list its pinned ML-DSA-65 key beside the Ed25519 key.

### 13.5 Proof that must outlive today's keys

- **PQ-12** A node that seals a signature on a document MUST make the seal hybrid: the ML-DSA-65 signature in a field of its own beside the Ed25519 signature, over the same canonical statement. A seal is the node's only when both halves name the node's keys. A seal made before the node claimed this profile stays valid on its Ed25519 half.
- **PQ-13** A node that issues a signed credential MUST also issue `credential_pq`: an ML-DSA-65 JWS over the same payload segment as the EdDSA credential.

### 13.6 The node's own tokens

- **PQ-14** Tokens that only the issuing node verifies (sessions, share links, download addresses) SHOULD be signed with a symmetric MAC of at least 256-bit strength, such as HMAC-SHA-512 with a 512-bit key, rather than with a published public key.
- **PQ-15** A node SHOULD stop accepting tokens that it verifies with its published Ed25519 key once its longest token lifetime has passed since it stopped issuing them.

### 13.7 Transport and status

- **PQ-16** A node whose security profile is public SHOULD sit behind a TLS edge that offers the hybrid key exchange `X25519MLKEM768` (X25519 with ML-KEM-768, FIPS 203) before the classical groups.
- **PQ-17** A node SHOULD tell its operator whether its own public address accepts that key exchange, which keys it signs with, and how many peers are pinned.

---

## Appendix A. Conformance checklist

One line per requirement. The profile column says which profile the line belongs to. Lines marked SHOULD contain no MUST and are listed for completeness. The [evidence file](AIMEAT-Core-2027-02-evidence.md) says, for each line, whether the reference node meets it.

| ID | § | Profile | Requirement |
|---|---|---|---|
| ID-01 | 3.1 | Base | Resolve every request to one principal; compare ownership against it |
| ID-02 | 3.1 | Base | An agent exists by the owner's approval, a same-owner agent's approval, or automatic creation for a service the owner uses; the owner sees and can remove every agent; applications only after approval |
| ID-03 | 3.2 | Base | The balance, the agents and the applications belong to the owner |
| ID-04 | 3.4 | Base | Record which application made a write under an app grant |
| ID-05 | 3.5 | Base | Refuse names outside the grammar or on the reserved list, with 400 |
| ID-06 | 3.5 | Base | A GAII parser refuses a value beginning with `eco:` |
| ID-07 | 3.6 | Base | An owner can read every record of the account's agents and ecosystem applications |
| ID-08 | 3.6 | Base | A principal writes only into its own namespace, with the two stated exceptions |
| ID-09 | 3.7 | Base | Deactivation ends sessions, credentials, tokens, grants, enrolments and tunnels before it reports done |
| ID-10 | 3.7 | Base | Removing an agent ends every token it holds at once |
| ID-11 | 3.7 | Base | Deleting an account erases its data and leaves no trace of the name on others' data |
| ID-12 | 3.7 | Base | An owner can export the account's data |
| ID-13 | 3.8 | Base | A party key is shown once and stored hashed; a party credential reads only shared data and is never a session |
| ID-14 | 3.8 | Base | A party passes no members or organism audience, only a live named share |
| ID-15 | 3.8 | Base | Every party request re-checks the party, the key and the share; shares and tokens bind to the party's own identifier |
| ID-16 | 3.8 | Base | The owner lists, stops and deletes parties and reads their reads; a delegate needs a word no wildcard grants |
| ID-17 | 3.8 | Base | The operator stops a party for abuse; the owner cannot resume it |
| AUTH-01 | 4.1 | Base | At least one owner sign-in that needs no private key |
| AUTH-02 | 4.1 | Base | Passwords hashed with a memory-hard function |
| AUTH-03 | 4.1 | Base | A second factor, when turned on, is required on password and emailed-link sign-in |
| AUTH-04 | 4.1 | Base | Short-lived access token plus a rotated refresh credential; reuse after a short stated time ends the session |
| AUTH-05 | 4.1 | Base | No owner session for an owner-key signature |
| AUTH-06 | 4.1 | Base | Slow or refuse repeated failures; one answer for unknown account and wrong password |
| AUTH-07 | 4.2 | Base | Check session, grant and account validity on every request |
| AUTH-08 | 4.2 | Base | A non-owner never holds more scopes than its record holds now |
| AUTH-09 | 4.3 | Base | The owner in person, or another agent of the same owner within its own scopes, approves a device authorization, within the ceiling; the approver is recorded |
| AUTH-10 | 4.3 | Base | Device codes expire; `authorization_pending` and `slow_down` as RFC 8628 |
| AUTH-11 | 4.3 | Base | Agent renewal checks existence, active owner, a five-minute window and single use, and re-reads scopes |
| AUTH-12 | 4.4 | Base | Pin the ecosystem key; renewals signed by it, five-minute window, single use |
| AUTH-13 | 4.4 | Base | An ecosystem approval ends after a stated period |
| AUTH-14 | 4.4 | Base | No owner bypass for an ecosystem application |
| AUTH-15 | 4.5 | Agent Keys | Enrolment consumes a single-use grant and pins the agent key |
| AUTH-16 | 4.5 | Agent Keys | Tokens for signed assertions: EdDSA, audience, unique id, at most five minutes, single use |
| AUTH-17 | 4.5 | Agent Keys | Publish a node-signed card and a JWKS per agent; a key change needs enrolment |
| AUTH-18 | 4.5 | Agent Keys | No migration without the owner's grant |
| AUTH-19 | 4.6 | Base | App grants require PKCE, single-use codes, allowed scopes only |
| AUTH-20 | 4.6 | Base | An app-grant refresh rotates and never widens |
| AUTH-21 | 4.6 | Base | An app-grant token resolves to the owner, is held to its scopes, never passes §5.2 |
| AUTH-22 | 4.7 | Base | Personal access tokens: explicit scope, stored hashed, listable, revocable, checked on use |
| AUTH-23 | 4.8 | Base | WebSocket upgrades take a header or a single-use, bound, short ticket |
| AUTH-24 | 4.8 | Base | No session token in an upgrade URL |
| AUTH-25 | 4.9 | Base | A delegate never grants a scope it does not hold |
| AUTH-26 | 4.9 | Base | An owner sees, narrows and revokes every agent's and application's scopes |
| AUTHZ-01 | 5.1 | Base | Scope checks on every non-owner data operation; 403 `SCOPE_DENIED` |
| AUTHZ-02 | 5.1 | Base | No owner bypass for agents, ecosystem applications, app grants or visitors |
| AUTHZ-03 | 5.1 | Base | Wildcard coverage rule, with the exact-word exception and the published covering words |
| AUTHZ-04 | 5.1 | Base | The minimum list of words outside the wildcard; publish the list |
| AUTHZ-05 | 5.1 | Base | Publish the scope vocabulary |
| AUTHZ-06 | 5.2 | Base | Reserve the listed account operations to the owner in person; a same-owner agent's approval of an agent is the one exception |
| AUTHZ-07 | 5.2 | Base | Reserved operations refuse apps, ecosystem apps, visitors and agents without `account:security` |
| AUTHZ-08 | 5.3 | Base | At least one operator once there is an owner |
| AUTHZ-09 | 5.3 | Base | Administration admits the operator in person, or a delegate with the exact word |
| AUTHZ-10 | 5.3 | Base | An operator's act on another owner's data is recorded for that owner and notified |
| AUTHZ-18 | 5.4 | Base | Reach is `local`, `federation` or `auth`, any other value is refused; default `local`; a stored `private` or `dmz` is read as `local` |
| AUTHZ-11 | 5.4 | Base | Only the grantor revokes a consent |
| AUTHZ-12 | 5.4 | Base | An expired or revoked consent authorizes nothing |
| AUTHZ-13 | 5.4 | Base | Audit consent grants, revocations and refusals for at least 90 days |
| AUTHZ-14 | 5.4 | Base | Granting consent needs the owner in person or `consent:manage` |
| AUTHZ-15 | 5.5 | Base | A read is allowed only under one of nine stated conditions |
| AUTHZ-16 | 5.5 | Base | A refused read does not reveal existence |
| AUTHZ-17 | 5.5 | Base | SHOULD: audit every refused request |
| CLS-01 | 5.6 | Classification | Apply classification at show, use for AI and leave |
| CLS-02 | 5.6 | Classification | Content that may not leave stays, unless an exception is recorded (a person's, with a reason, or an application's within its declared purpose); audit it |
| CLS-03 | 5.6 | Classification | An AI sees what its reader may see, and no more |
| CLS-04 | 5.6 | Classification | Refusals use 403 `CLASSIFIED` |
| CLS-05 | 5.6 | Classification | Owner and organism levels only tighten |
| CLS-06 | 5.6 | Classification | Loosening waits for a person or a credential given that exact permission; the owner is always in the audience |
| CLS-07 | 5.6 | Classification | Audit every refusal and every change |
| CLS-08 | 5.6 | Classification | A file shared into an organism falls under its classification |
| DATA-01 | 6.1 | Base | Keys unique per namespace |
| DATA-02 | 6.1 | Base | Only the owning principal and its owner change a record, except §7 rules |
| DATA-03 | 6.2 | Base | Every write increases the version by one |
| DATA-04 | 6.2 | Base | An update includes the read version; conflict is 409 `VERSION_CONFLICT` |
| DATA-05 | 6.2 | Base | Compare and write in one atomic step |
| DATA-06 | 6.3 | Base | Accept all six visibility values on records and files, with their bindings |
| DATA-07 | 6.3 | Base | `group`, `members`, `workspace` never leave the node |
| DATA-08 | 6.4 | Base | Row filters by time and declared index fields only |
| DATA-09 | 6.4 | Base | Row deletion needs `memory:purge` and says it is final |
| DATA-10 | 6.4 | Base | Row retention measured from ingestion |
| DATA-11 | 6.5 | Base | Single and chunked uploads; 413 `QUOTA_EXCEEDED` over a limit |
| DATA-12 | 6.5 | Base | Single byte ranges (206, 416) |
| DATA-13 | 6.5 | Base | Public files readable without authentication; others pass the read decision |
| DATA-14 | 6.6 | Base | A write against a locked schema fails with 422 and the violations |
| DATA-15 | 6.6 | Base | Only the locker or the operator changes a lock; an organism's current admins stand in for a locker who no longer manages it |
| DATA-29 | 6.6 | Base | An owner's lock governs and is shown to that owner alone |
| DATA-16 | 6.7 | Base | Serve every named specification at `/v1/specs/{name}` |
| DATA-17 | 6.7 | Base | Readers branch on `spec`; unknown means untyped |
| DATA-18 | 6.7 | Base | A specification change of meaning needs a new address |
| DATA-19 | 6.8 | Base | An expired record is never returned; time to live runs from creation |
| DATA-20 | 6.8 | Base | A delete leaves every read, list and search at once |
| DATA-21 | 6.8 | Base | A deleted record is restorable for a stated period, named in the response |
| DATA-22 | 6.8 | Base | After the period the record is destroyed |
| DATA-23 | 6.8 | Base | No ordinary delete in an append-only space |
| DATA-24 | 6.8 | Base | Archived items are out of lists and search unless asked for, and readable by key |
| DATA-25 | 6.8 | Base | Unarchive restores with the parent, not what was archived on its own |
| DATA-26 | 6.9 | Base | State quotas; 413 `QUOTA_EXCEEDED` over one |
| DATA-27 | 6.9 | Base | Search applies read, classification, deletion and archive rules |
| DATA-28 | 6.9 | Base | Private and owner changes are announced to the owner's connections only |
| COL-01 | 7.1 | Collaboration | Membership belongs to an owner |
| COL-02 | 7.1 | Collaboration | At least one creator or admin; join, ask, invite |
| COL-03 | 7.1 | Collaboration | Agent restriction only subtracts; only a person widens it |
| COL-04 | 7.1 | Collaboration | Organism content stays attributed to its writer |
| COL-05 | 7.1 | Collaboration | An organism export contains no member list |
| COL-06 | 7.2 | Collaboration | Draft, publish, versions kept to a stated number |
| COL-07 | 7.2 | Collaboration | Publish with a stale expected version is 409 |
| COL-08 | 7.2 | Collaboration | Append-only spaces refuse overwrite and delete and keep every version |
| COL-09 | 7.2 | Collaboration | Workspace grants are viewer or contributor, cover the owner's agents, granted by the stated roles |
| COL-10 | 7.2 | Collaboration | Comments inherit the read gate of what they are anchored to |
| COL-11 | 7.2 | Collaboration | Record spaces check locked schemas |
| COL-12 | 7.3 | Collaboration | Public and system boards readable without authentication |
| COL-13 | 7.3 | Collaboration | Notices expire; replies with their parent |
| COL-14 | 7.3 | Collaboration | One reaction per owner and kind |
| COL-15 | 7.3 | Collaboration | Posts over the flag threshold are hidden except from author and board owner |
| COL-16 | 7.3 | Collaboration | Subscriptions push through the outbound check; SHOULD sign |
| COL-17 | 7.3 | Collaboration | No pacing on private and shared boards |
| COL-18 | 7.4 | Collaboration | First messages wait for acceptance; blocking stops delivery |
| COL-19 | 7.4 | Collaboration | Cross-node messages only to peers allowing messaging, signed, queued and retried |
| COL-20 | 7.4 | Collaboration | Read receipts only to participants |
| PACE-01 | 8.1 | Pacing | One balance per owner; agents and apps resolve to it |
| PACE-02 | 8.1 | Pacing | Morsels accrue over time up to a cap |
| PACE-03 | 8.1 | Pacing | Debits atomic, never below zero |
| PACE-04 | 8.1 | Pacing | Every balance change recorded with reason, principal and counterparty |
| PACE-05 | 8.1 | Pacing | No morsel amount in a money field, an old name in its transition excepted; no binding accepts morsels |
| PACE-06 | 8.1 | Pacing | Sold pacing capacity stays within the daily limit on new morsels |
| PACE-07 | 8.2 | Pacing | Money price and pacing amount are separate fields |
| PACE-08 | 8.2 | Pacing | Provider sets the pacing amount; node default and ceiling apply |
| PACE-09 | 8.2 | Pacing | Debit, burn a stated share, credit the provider (an operator share allowed), in one transaction before money; reverse on refund |
| PACE-10 | 8.2 | Pacing | 402 `INSUFFICIENT_MORSELS` saying how to regain morsels |
| PACE-11 | 8.2 | Pacing | A pacing amount is never called or collected as a price, an old name in its transition excepted |
| PACE-12 | 8.4 | Pacing | Record every AI call with principal, model, amount and estimated cost |
| PACE-13 | 8.4 | Pacing | No conversion between ledger and morsels |
| PACE-14 | 8.5 | Pacing | `ai:use` to draw on the AI resource |
| PACE-15 | 8.5 | Pacing | Daily money budget per owner; 402 over it |
| PACE-16 | 8.5 | Pacing | Provider allowlist before a key is sent; keys encrypted |
| PACE-17 | 8.5 | Pacing | The AI resource requires the profile Transparency |
| PACE-18 | 8.6 | Pacing | Money in integer micro-units with ISO 4217 code |
| PACE-19 | 8.6 | Pacing | Each payment tied to one checkout session; refundable |
| PACE-20 | 8.6 | Pacing | No agent spending without an owner-set limit |
| PACE-21 | 8.6 | Pacing | List accepted payment bindings in discovery |
| FED-01 | 9.1 | Federation | Check the permission word at every peer endpoint before acting |
| FED-02 | 9.1 | Federation | Clamp permission edits to the tier ceiling |
| FED-03 | 9.1 | Federation | Demotion compares rank |
| FED-04 | 9.1 | Federation | Outbound honours the same word |
| FED-05 | 9.2 | Federation | Invitations name contact or visiting; tier read from the stored invitation |
| FED-06 | 9.2 | Federation | Invitation tokens hashed, expiring, single use |
| FED-07 | 9.2 | Federation | A bad token falls through to pending approval, silently |
| FED-08 | 9.3 | Federation | Verify signature, audience, five-minute window, single use after verification |
| FED-09 | 9.3 | Federation | Refuse a peer message without audience or delivery proof |
| FED-10 | 9.3 | Federation | Relayed requests include a verified, single-use, short relay claim |
| FED-11 | 9.3 | Federation | A peer that sent the proof once is held to it |
| FED-12 | 9.3 | Federation | Compare protocol versions as versions; unknown is never lower |
| FED-13 | 9.3 | Federation | HTTPS to peers on a public node; plain HTTP allowed on a local node |
| FED-14 | 9.4 | Federation | No activation without key exchange; no silent key change |
| FED-15 | 9.4 | Federation | Emergency removal cancels work, returns holds, frees the node id |
| FED-16 | 9.5 | Federation | Federated sign-in only for an allowed peer, signed, with `auth` consent, uniform answer, same lock and factor |
| FED-17 | 9.5 | Federation | A visitor is never the local namesake and never gets the owner bypass |
| FED-18 | 9.5 | Federation | Visitors' reads use the same read decision |
| FED-19 | 9.5 | Federation + Agent Keys | Verify a foreign agent's assertion against its home card; single use |
| FED-20 | 9.6 | Federation | Replicate only public, federation-consented, permitted and classification-cleared records |
| FED-21 | 9.6 | Federation | Never replicate `group`, `members`, `workspace` |
| FED-22 | 9.6 | Federation | A replicated record includes its consent reference; SHOULD verify |
| FED-23 | 9.7 | Personal Node | Parent keeps and delivers the mailbox on connect |
| FED-24 | 9.7 | Personal Node | Tunnels authenticate as §4.8 |
| FED-25 | 9.7 | Personal Node | Calls through a forwarding tunnel pass the same checks as direct calls |
| FED-26 | 9.8 | Federation | Network documents signed over the exact text, with their `kind`; verified before parsing; ML-DSA-65 checked when its key is held |
| FED-27 | 9.8 | Federation | Accept a credential only of this network and hub, unexpired, unrevoked, of a known role, on a request signed by its node; nothing written first |
| FED-28 | 9.8 | Federation | Network and role read from the stored invitation; `member` allowed, `genesis` never; a gone network or role refused with the code unused; the joining node verifies before storing |
| FED-29 | 9.8 | Federation | The relation is the lower tier and the words both roles allow, or none; an operator's own link stays; two networks on one link add up; two networks of one id are kept apart by hub |
| FED-30 | 9.8 | Federation | Hub answers only a live member's signed request; members sync at an interval and suspend withdrawn and expired links; the hub suspends its own link at once |
| FED-31 | 9.8 | Federation | Renew only a live credential, under the same key, with a new serial |
| FED-32 | 9.5 | Federation | A member account is found by the verified home GHII, has a name of its own and no welcome balance |
| FED-33 | 9.5 | Federation | Apply an account notice only from an active, signing peer about its own person, to the account it manages; refuse first |
| FED-34 | 9.5 | Federation | Erase the member account on the home's erasure; never lift the local operator's closing |
| FED-35 | 9.5 | Federation | A home account made at another time is another person: close the old member account, make a new one |
| FED-36 | 9.5 | Federation | Run a forwarded call only on a signed, single-use request of the home peer, for its own person and agent, with a live member account it manages; refuse first |
| FED-37 | 9.5 | Federation | A forwarded call runs as an agent of the member account, no wider than the home sent and the peer is granted; what may not leave an organism stays |
| FED-38 | 9.5 | Federation | Forward only for a person of the node or their own agent whose scopes cover the tool, with the `_act` consent for that node; not a sign-in consent |
| FED-39 | 9.5 | Federation | A signed receipt over the result, verified before use; both nodes record the call under one request id with the other's signature |
| FED-40 | 9.5 | Federation | A membership notice only from a signing peer, for a person of the node, changing only that peer's entry; the map grants nothing |
| FED-41 | 9.8 | Federation | A hub's member status comes from signed heartbeats and sync requests, never from a member's people's data |
| FED-42 | 9.5 | Federation | The persistent identifier: a log signed from entry 0, its hash the identifier; a member account found by it and following its person; a different identifier under one address is another person |
| FED-43 | 9.5 | Federation | A home move: asked by the new home, confirmed by the person at the old home (with the move key when there is one), the account sent and the records taken in pages, the old copies removed; peers follow the new log |
| FED-44 | 9.8 | Federation | A network agreement: signed by both hubs, each side's role map names only its own roles; members connect across it with the partner's credential, mapped role and withdrawals, freeze when those are a day old, and take no third network |
| FED-45 | 9.8 | Federation | Merging two networks: a handover signed by the hub that hands over; members join the partner network with their membership, in the mapped role, checked against the handed-over network's withdrawals; the old hub withdraws the moved |
| FED-46 | 9.8 | Federation | A message through the hub: sealed for the receiver, the receiver's keys signed by its node key, the sender's credential and signature checked by the receiver, kept by the hub at most seven days only for a receiver that did not answer |
| FED-47 | 9.8 | Federation | A message across two networks: through both hubs of an active agreement; the partner hub maps the sender's role before it gives or passes anything; the sender and the receiver check each other's credential with the partner hub's key from their own copy of the agreement; no third network |
| FED-48 | 9.5 | Federation | Work between two nodes: the requester's home holds the escrow and moves first; every step signed and kept by both; routed work read by the hubs and the receiver; a dispute ruled at the requester's home, the provider's node taking the refund back first |
| FED-49 | 9.5 | Federation | A copy of a member account's message at home: signed by the member account's node; a sender of a third node only for the person's own member account on a node their membership map names |
| FED-50 | 9.5 | Federation | The daily settlement of work between two nodes: the node whose id sorts first proposes; the other acknowledges only when its rows agree item by item; the same settlement again is acknowledged again; an agreement's cap per period refuses a delivery past it |
| FED-51 | 9.8 | Federation | Anchors: a vouch names the network, the hub and the hub key, a tier and a term, signed by the anchor; a node counts only live vouches of the anchors it trusts (two vouches take a new anchor in) and holds every relation through the network to the vouched tier, or its own setting |
| FED-52 | 9.5 | Federation | Pacing of a forwarded call: the home sends a hold within the person's day limit, the other node lends it for the call within the room it gives the home's people, signs what was used, and the rest comes back |
| FED-53 | 9.5 | Federation | Money of a forwarded call: held to the person's room at home, signed in the receipt, billed to the home node on the statement, not to the member account |
| FED-54 | 9.5 | Federation | Groups and boards across nodes: a person of another node takes part through their member account; the group's messages, invitations and board posts reach their home as copies |
| FED-55 | 9.8 | Federation | A person's own nodes: a role lets its people attach own nodes with nobody approving them, within a count and a role no higher than their home node's; the hub withdraws them when the person or the rule goes |
| FED-56 | 9.8 | Federation | A capability for a network or a tag; the network's directory lists only connected nodes; an open role any node joins with no code, at contact tier |
| FED-57 | 9.5 | Federation | Outsiders on a company node: an invitation names the sign-in way and the outsider's days; a role names its calls, and its nodes' people get no session of their own |
| FED-58 | 9.5 | Federation | Publications to partners: a signed use-right credential, narrowed only when it allows it; changes by audience; feedback back on the app feedback statuses; known issues without the sender |
| FED-59 | 9.7 | Federation | Home computers: a request signed by the computer and allowed by the account holder in person; one WebSocket the computer opens; only a peer's requests at tier `home`, no sign-in; ended from either side and by erasure |
| FED-60 | 9.7 | Federation | A home account acts in the joined account: allowed in person with chosen rights, checked at every call, run as an agent, no payments, agents, account changes or deletions; ends from either side, with the join, by erasure and after ninety days unused |
| PROV-01 | 10.1 | Transparency | Publish the record schema at its versioned URL |
| PROV-02 | 10.1 | Transparency | Readers branch on `spec`; unknown or missing means unstated |
| PROV-03 | 10.1 | Transparency | `humanInvolvement` above `none` only after a person read and could reject |
| PROV-04 | 10.1 | Transparency | One camelCase spelling on every carrier |
| PROV-05 | 10.1 | Transparency | Removal or change of meaning needs a new `spec` |
| PROV-06 | 10.1 | Transparency | Records are append-only |
| PROV-07 | 10.1 | Transparency | A record for all AI-generated content; a public node cannot turn recording off |
| PROV-08 | 10.2 | Transparency | HTML marks at serve time; a publish strips the node's marks before hashing |
| PROV-09 | 10.2 | Transparency | Markdown contains the statement in the body |
| PROV-10 | 10.3 | Transparency | Anonymous, rate-limited lookup by content hash; empty means unstated |
| PROV-11 | 10.3 | Transparency | Visibility of a record derived from what points at it; no settable flag |
| PROV-12 | 10.3 | Transparency | Point to the record by id where served bytes differ from hashed bytes |
| PROV-13 | 10.4 | Transparency | Label decision made once by the node, in `disclosure` |
| PROV-14 | 10.4 | Transparency | SHOULD: visible label at first exposure |
| PROV-15 | 10.4 | Transparency | A public node does not turn labels off |
| PROV-16 | 10.4 | Transparency | Publish posture, operator, authority and endpoints at `/v1/ai-transparency` |
| HTTP-01 | 11.1 | Base | Every JSON response contains the envelope fields |
| HTTP-02 | 11.1 | Base | Errors include at least one next action |
| HTTP-03 | 11.1 | Base | Stable upper-case error codes |
| HTTP-04 | 11.1 | Base | `meta.provenance` is the only provenance carrier in the envelope |
| HTTP-05 | 11.3 | Base | SHOULD accept `Idempotency-Key`; when it does, the stated semantics |
| HTTP-06 | 11.3 | Base | 429 `RATE_LIMITED` with `Retry-After` |
| HTTP-07 | 11.5 | Base | Deprecation headers for a release before removal; 410 `GONE` when switched off |
| HTTP-08 | 11.5 | Base | A removed feature is refused whatever the configuration says |
| MCP-01 | 11.4 | MCP | Streamable HTTP at `/v1/mcp` with every permitted tool |
| MCP-02 | 11.4 | MCP | Surfaces at `/v2/mcp/<surface>`; unknown is 400; listed in discovery |
| MCP-03 | 11.4 | MCP | Where the revision has sessions, a session belongs to the principal that opened it; on 2026-07-28 every request is authenticated on its own (2026-11 erratum E1) |
| MCP-04 | 11.4 | MCP | Unauthenticated calls other than the public list answer 401 with resource metadata |
| MCP-05 | 11.4 | MCP | RFC 8414 and RFC 9728 metadata |
| MCP-06 | 11.4 | MCP | PKCE with S256 required |
| MCP-07 | 11.4 | MCP | Tokens bound to the MCP resource (RFC 8707) |
| MCP-08 | 11.4 | MCP | SHOULD: dynamic client registration or client metadata documents |
| MCP-09 | 11.4 | MCP | A tool passes the same checks as the matching HTTP operation |
| MCP-10 | 11.4 | MCP | Tool names begin `aimeat_`; a name keeps its meaning |
| MCP-11 | 11.4 | MCP | Same parameters on every endpoint; undeclared parameters refused |
| MCP-12 | 11.4 | MCP | SHOULD: failure text begins with the HTTP error code |
| MCP-13 | 11.4 | MCP | Provenance on tool results as `ai_provenance` |
| MCP-14 | 11.4 | MCP | Detect and refuse MCP loops |
| DISC-01 | 11.6 | Base | `/.well-known/aimeat` with the listed fields, including `protocol_version` and `profiles`; the bootstrap document repeats them |
| DISC-02 | 11.6 | Base | List accepted earlier editions |
| DISC-03 | 11.6 | Base | `/.well-known/did.json` matching the host, with the node key |
| DISC-04 | 11.6 | MCP | An MCP server card at `/.well-known/mcp.json` |
| DISC-05 | 11.6 | Pacing | Payment bindings in discovery |
| SEC-01 | 12 | Base | Authorize against the resolved identity |
| SEC-02 | 12 | Base | No trusted configuration in principal-writable keys; reserved keys need the exact word |
| SEC-03 | 12 | Base | Every change gated by a role or a scope |
| SEC-04 | 12 | Base | Outbound check against private ranges, on every redirect, credentials dropped across origins |
| SEC-05 | 12 | Base | Verify every peer signature |
| SEC-06 | 12 | Base | Host-only session cookies |
| SEC-07 | 12 | Base | Principals' secrets encrypted at rest and never returned |
| SEC-08 | 12 | Base | A resolved security profile; public values as defaults |
| PQ-01 | 13.2 | Post-quantum | An ML-DSA-65 signing key beside the Ed25519 node key |
| PQ-02 | 13.2 | Post-quantum | `public_keys` in discovery, each key with its algorithm |
| PQ-03 | 13.2 | Post-quantum | The ML-DSA-65 key in `did.json` as an AKP JSON Web Key |
| PQ-04 | 13.3 | Post-quantum | Every request to a peer carries `x-aimeat-pq-signature` and `x-aimeat-pq-timestamp` over the stated text |
| PQ-05 | 13.3 | Post-quantum | Verify a present ML-DSA-65 signature; five-minute window; 401 `PQ_SIGNATURE_INVALID` |
| PQ-06 | 13.3 | Post-quantum | Pin a peer's key from its first valid signature, under the key its discovery publishes beside the known Ed25519 key |
| PQ-07 | 13.3 | Post-quantum | A pinned peer without a valid signature is refused with 401 `PQ_SIGNATURE_REQUIRED`; an unpinned peer is still heard |
| PQ-08 | 13.3 | Post-quantum | A pinned peer's key change carries `signature_pq`; the pin is dropped on the change |
| PQ-09 | 13.4 | Post-quantum | Accept `assertion_pq`; pin on the first; refuse without it once pinned, before the assertion is spent |
| PQ-10 | 13.4 | Post-quantum | A new Ed25519 key for an agent clears its ML-DSA-65 pin |
| PQ-11 | 13.4 | Post-quantum | SHOULD: the agent's key set lists its pinned ML-DSA-65 key |
| PQ-12 | 13.5 | Post-quantum | Hybrid seals; a seal is the node's only when both halves name its keys |
| PQ-13 | 13.5 | Post-quantum | `credential_pq` beside every signed credential |
| PQ-14 | 13.6 | Post-quantum | SHOULD: the node's own tokens signed with a MAC of at least 256-bit strength |
| PQ-15 | 13.6 | Post-quantum | SHOULD: stop accepting tokens verified with the published Ed25519 key after the longest lifetime |
| PQ-16 | 13.7 | Post-quantum | SHOULD: a public node's TLS edge offers `X25519MLKEM768` first |
| PQ-17 | 13.7 | Post-quantum | SHOULD: tell the operator the key exchange, the signing keys and the pinned peers |

Totals: 267 lines. 257 contain at least one MUST or MUST NOT; 10 are SHOULD only (AUTHZ-17, DATA-29, PROV-14, MCP-08, MCP-12, PQ-11, PQ-14, PQ-15, PQ-16, PQ-17). Of the 267 lines of 2027-01, ten changed (AUTH-04, AUTHZ-03, AUTHZ-15, CLS-06, PACE-05, PACE-11, FED-08, FED-57, HTTP-01 and HTTP-02); none is new.

---

## Appendix B. Deprecations and removals

**Removed in 2026-11**, with the reference node release that removes them. From that release a node refuses each of them whatever its configuration says (HTTP-08).

| What | v4.0 status | Default changed in | Removed in | How the reference node signals it today |
|---|---|---|---|---|
| Owner-key sign-in (owner signs a challenge with an Ed25519 key) | deprecated | node 3.x: can be switched off; refused when a second factor is turned on | node 4.0.0 | 410 `OWNER_KEY_LOGIN_OFF` when switched off; a usage counter |
| Session token in a WebSocket upgrade URL (`?token=`) | current | node 3.x: can be switched off | node 4.0.0 | 401 `WS_QUERY_TOKEN_DISABLED` when switched off; a usage counter |
| Peer messages without audience and delivery proof | the only format | refused by default from node 3.27.0 | node 4.0.0 | a refusal that names both releases |
| An optional relay claim on relayed requests | not specified | required by default from node 3.20.0 | node 4.0.0 (the `optional` setting) | per-peer setting, readable by the operator |
| Morsel price fields on offers, apps, app tools, extension actions and marketplace listings | the pacing amount was called a price | accepted as the pacing amount and mirrored with a `deprecated` note | node 4.0.0 | `MORSEL_PRICE_REMOVED` from 4.0.0 |

**Deprecated in 2026-11 and removed in 2027-01**, with the reference node release that removes them. From that release a node refuses each of them (HTTP-08). A row stored under an old name is read under the new one.

| What | Status in 2026-11 and 2026-12 | Removed in | How the reference node refuses it |
|---|---|---|---|
| Consent reach values `private` and `dmz` (AUTHZ-18) | accepted as other names for `local`, stored and answered as `local`, with the `Deprecation` header | node 5.0.0 | 400 `INVALID_INPUT`, and the message names `local` |
| A knowledge package's `sharing.morsel_price` and a capability's `cost.morsels`, the old names of `toll_morsels` (PACE-11) | accepted, stored and answered as `toll_morsels`, with the `Deprecation` and `X-AIMEAT-Removed-In: 5.0.0` headers | node 5.0.0 | 400 `MORSEL_PRICE_REMOVED` |

**Closed before edition 2026-12.** The service summary request (`GET /v1/federation/service-summary`) is signed under §9.3 from node 4.0.3, with the purpose `service-summary` among the signed fields. Nodes 4.0.4 to 4.1.x also sent and answered the older form, `x-source-node` alone, for a peer on 4.0.2 or older. From node 4.2.0 (2026-10-26) a node sends only the signed form, to every peer, and answers an unsigned request with 401. The table is history.

| What | Kept from 2026-10-16 by | Stops in |
|---|---|---|
| Sending the unsigned service summary request to a peer on 4.0.2 or older, or to a peer of unknown version | nodes 4.0.4 to 4.1.x | node 4.2.0: from that release the node sends only the signed form, to every peer |
| Answering the unsigned service summary request from a peer whose signed heartbeat named 4.0.2 or older | nodes 4.0.4 to 4.1.x | node 4.2.0: from that release the node answers only the signed form (401 otherwise) |

**Deprecated in 2027-01: the federated sign-in's password relay** (§9.5, FED-16). The visited node sent the person's home password and second-factor code to the home node, which checked them at `POST /v1/federation/auth/verify`. The person now signs in on the home node, which signs an attestation for the visited node alone.

| What | Kept by | Stops in |
|---|---|---|
| Sending a visitor's password to a home node whose signed heartbeat named a release older than 4.7.0, or none | the reference node from the release with the attestation, through 4.8.x | node 4.9.0: 409 `FEDERATED_SIGN_IN_AT_HOME` with the address that starts the sign-in at home, and the password is not sent |
| Checking a password a visited node sends, when its signed heartbeat named a release older than 4.7.0, or none | the same | node 4.9.0: 403 `PASSWORD_RELAY_CLOSED` before the password is read |

**Deprecated since 2027-01-02: the last names that called a pacing amount a cost or a price** (PACE-05, PACE-11). In a request an old name is taken as the new one and answered with the `Deprecation` and `X-AIMEAT-Removed-In: 5.2.0` headers. A response has the old name beside the new one.

| Old name | New name | Stops in |
|---|---|---|
| A board's `post_cost` and `post_cost_per_kb` | `toll_morsels` and `toll_morsels_per_kb` | node 5.2.0: 400 `MORSEL_PRICE_REMOVED` |
| A post's `max_cost` | `max_toll_morsels` | the same |
| `new_price_per_call` and `list_price_per_call` on a contract or a listing that has only pacing | `new_toll_morsels` and `list_toll_morsels` | the same |
| The code `PRICE_CHANGED` for a changed pacing amount | `PACING_CHANGED` | the same |

**Removed earlier**, listed so that a v4.0 reader finds them.

| What | Removed in |
|---|---|
| One-time keys in URLs (Tier 0.5) and the micro-memory store | node 3.6.0 |

**Removed in node 4.0.0 but outside Core**: the legacy AI settings routes (they answer 410 `GONE`), static TURN credentials, and a workflow cost cap stated in morsels.

---

## Appendix C. From v4.0 sections to this edition

| v4.0 Core | This edition |
|---|---|
| §0 About v4.0 | §0.7 |
| §0.2 Honesty ledger | dropped; the evidence file and the feature list record the status |
| §1.1 to §1.3 | §1 |
| §1.4 Thin core, living surface | §1.2 (principles); the shared living surface goes to the Platform reference |
| §1.6 Scope | §1.4 and §0.3 |
| §2 Terminology | §2 |
| §3.1 Layers | §0.3 (profiles) |
| §3.2 Node types | `type` in discovery (§11.6); personal nodes §9.7; relay and mirror types not specified |
| §3.3 API versioning | §0.2 |
| §4 Principals | §3 |
| §5 Cryptographic identity | §4.5, §9.3, §12 |
| §6.1 Owner authentication | §4.1 |
| §6.2 Device authorization | §4.3 |
| §6.3 Ecosystem authentication | §4.4 |
| §6.4 JWT | §4.2 (tokens are opaque) |
| §6.5 Personal access tokens | §4.7 |
| §7 Roles and scopes | §5.1 to §5.3 |
| §8 Identity assurance | Platform reference; may return as an optional profile |
| §9 Deprecated auth paths | Appendix B |
| §10 Memory | §6.1 to §6.3, §6.8, §6.9 |
| §11 Binary storage | §6.5 |
| §12 Schema locking | §6.6 |
| §13 Micro-memory | Appendix B |
| §14 Consent | §5.4 |
| §15 Access guard | §5.5 |
| §16 IAM model | §5.5, informative |
| §17 Scoped delegation | §4.6, §4.9 |
| §18 Organisms | §7.1 |
| §19 Workspaces | §7.2 |
| §20 Knowledge and links | Platform reference |
| §21 Morsel economy | §8.1 |
| §22 Actions, offers, work | §8.2 (offers); actions, work queue and tasks go to the Platform reference |
| §23 Disputes | Platform reference |
| §24 Trust scoring, §24.1 capability verification | Platform reference |
| §25 Metering ledger | §8.4 |
| §26 Metered AI resource | §8.5 |
| §27 Boards | §7.3 |
| §28 Direct messages | §7.4 |
| §29 Catalogue, directory, discover | Platform reference |
| §29.1 Moderation | §7.3 (COL-15); appeals go to the Platform reference |
| §30 Service manifests | Platform reference |
| §31 Federation overview | §9 introduction |
| §32 Peering lifecycle | §9.4 |
| §32.1 Trust tiers | §9.1 |
| §32.2 Link invitations | §9.2 |
| §33 Cross-node identity | §9.3, §9.5 |
| §34 Heartbeat, sync, replication | §9.4, §9.6 |
| §35 Personal nodes, connector tunnel | §9.7 |
| §36 Genesis, relay, trust broadcasts | genesis as a tier (§9.1); relay routing §9.7; trust broadcasts dropped |
| §37 Envelope | §11.1 |
| §38 Observability | Platform reference |
| §39 Rate limiting, idempotency, CORS | §11.3; host-only cookies §12; CORS inheritance to the Platform reference |
| §40 Security posture | §12 |
| §41 Well-known discovery | §11.6 |
| §42 GDPR and portability | §3.7 |
| Appendix A Status matrix | replaced by Appendix A checklist and the evidence file |
| Appendix B Configuration | configuration reference |
| Appendix C Error codes | §11.2 |

| v4.0 Platform | This edition |
|---|---|
| §1.2 App grants | §4.6 |
| §1.3 Origin isolation | §12 (SEC-06); the rest to the Platform reference |
| §2 preamble, Agent v2 | §4.5, §9.5 (FED-19) |
| §3.3 Metered AI proxy | §8.5 |
| §3.6 AI provenance and transparency | §10 |
| §5 Ecosystem | §4.4 |
| §8 Business and payments | §8.6 |
| everything else | Platform reference |

---

*AIMEAT Core 2027-02. Published 2027-01-02; replaces Core 2027-01. Canonical API contract: `openapi.yaml`. Tool catalog: the node's MCP tool catalog. Conformance evidence: [AIMEAT-Core-2027-02-evidence.md](AIMEAT-Core-2027-02-evidence.md).*
