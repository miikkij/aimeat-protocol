# AIMEAT DMZ Architecture Specification

> **History.** Until 2026-12-11 this page described the three-zone data model in full. It was written for node 3.26 (Version 1.0, Phase 0.6), and on 2026-11-15 its visibility words and consent reach were brought up to node 4.3.1. The normative text moved to AIMEAT Core at node 4.0.0, and the operator's facts are now in the IT adoption package, so this page is a pointer. The full earlier text is in the git history of this file.

## What this page covered

- **The three zones.** Private (the writer only, or by consent), the DMZ (shared on this node and never federated to another node), and federation (visibility `public`: readable by anyone, and able to cross to other nodes), with the visibility words that put a record in each zone.
- **Crossing a zone boundary by consent.** How a consent is granted, how a read is checked against visibility, group membership and consent, the consent reaches `local`, `federation` and `auth`, and the audit trail of each grant, revoke and refused read.
- **Service manifests (CSM).** The consent requirements a manifest declares, and whether its actions are sent to federation peers.
- **The federation boundary.** What leaves the node for a peer, and how a peer's catalogue is received.

## Where the current facts are

| Question | Where it is answered |
|---|---|
| What a node MUST do with consent | [AIMEAT Core 2027-02, §5.4 Consent](AIMEAT-Core-2027-02.md#54-consent) |
| What a node MUST do with visibility | [AIMEAT Core 2027-02, §6.3 Visibility](AIMEAT-Core-2027-02.md#63-visibility) |
| Who may reach what, and the boundary between owners and between nodes | [IT adoption 07 Security](it-adoption/07-security.md#the-security-model-in-brief), and its [federation default state](it-adoption/07-security.md#federation-default-state) |
| Which data the node keeps, how it is classified, and what leaves the node | [IT adoption 05 Data protection](it-adoption/05-data-protection.md#where-the-data-is-and-what-leaves) |
| What is sent between nodes, and what federation does not copy | [IT adoption 18 Scope and deployment patterns](it-adoption/18-scope-and-deployment-patterns.md#many-nodes) and the [federation guide](operations/federation.md) |
| The code | consent: `aimeat/src/services/consent/consent.ts`; visibility words and zones: `aimeat/src/utils/visibility-words.ts`; consent reach: `aimeat/src/utils/consent-reach.ts`; catalogue sync to peers: `aimeat/src/services/federation-sync/catalogue-sync.ts` |
