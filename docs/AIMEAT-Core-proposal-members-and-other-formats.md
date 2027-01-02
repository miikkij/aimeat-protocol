# AIMEAT Core proposal: what `members` opens, and the answers of other protocols

**Status:** proposal for the edition after [AIMEAT Core 2027-01](AIMEAT-Core-2027-01.md). Written 2027-01-02. It changes nothing in 2027-01: a published edition is not edited (§0.2, rule 1). The next edition takes the text below, and this file goes when it does.

Both changes correct the text to what a node should do and the reference node does. Neither changes the reference node.

## 1. `members` is every signed-in account of the node

**Today's text.** §6.3 lists the readers of `members` as "members of the owning organism or workspace", and AUTHZ-15 rule 6 admits "a member of the owning organism or workspace".

**What the reference node does.** A record or file at `members` is read by every account that is signed in on the node. A visitor from another node and a party are not admitted. `openapi.yaml`, the tools and the pages say the same, and ID-14 of 2027-01 already calls it an audience that "names the node's accounts".

**Why the text changes and not the node.** A person who trusts the Core text shares more widely than they think. The narrower audience exists under its own words: `organism:<organism id>` for the members of one organism, and `workspace` for the members of named workspaces. Changing the node would take records away from readers who have them today.

**New text.**

| Value | Readers |
|---|---|
| `members` | every account of this node that is signed in; not a visitor from another node, and not a party (ID-14) |

> - **AUTHZ-15**, rule 6: the visibility is `members` and the reader is signed in with an account of this node, and is neither a visitor from another node nor a party;

AUTHZ-15 changes its meaning, so this needs a new edition (§0.2, rule 2). DATA-07 and FED-21 stay as they are: `members` does not leave the node.

## 2. An answer that follows another protocol keeps that protocol's format

**Today's text.** HTTP-01 asks the envelope of every JSON response, and HTTP-02 asks `hints.next_actions` of every error.

**What the reference node does.** Its own API answers with the envelope. An endpoint that exists to speak another published protocol answers in the format of that protocol: OAuth and OpenID errors (RFC 6749), MCP and other JSON-RPC messages, the commerce protocol messages (UCP), the Dataspace Protocol, and the documents whose format is defined elsewhere, such as a DID document, a JWK set or an OAuth metadata document.

**Why the text changes and not the node.** A client of those protocols reads their format and does not know the envelope. An answer in the envelope breaks that client, and the edition itself asks the node to speak some of them: OAuth in §4 and MCP in §11.4.

**New text.**

> - **HTTP-01** Every JSON response of the node's own API MUST contain `ok`, `protocol` (`aimeat`), `version` (the API path version), `node`, `timestamp` and `request_id`, and exactly one of `data` and `error`. An endpoint that implements another published protocol MUST answer in the format that protocol defines, its errors included, and a node MUST document which endpoints those are.
> - **HTTP-02** An error response in the envelope MUST include `hints.next_actions` with at least one action the caller can take. A success response SHOULD include it.

With this text HTTP-01 and HTTP-02 close for the reference node when its contract names the endpoints that answer in another format, and when the routes of its own API that the evidence names under HTTP-01 answer in the envelope. Until the next edition both are listed as open, because 2027-01 makes no exception.
