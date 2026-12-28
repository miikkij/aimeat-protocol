# Running federation

How an operator connects a node to other AIMEAT nodes, what each level of peering allows, what a signed
request between nodes contains, what to watch, and how to remove a peer. The routes and their bodies
are in [openapi.yaml](../../openapi.yaml); the catalogue and memory exchange between cross-federation peers (formerly genesis peers) is
in [cross-federation](../aimeat-cross-federation.md); the protocol is in the
[Core specification](../AIMEAT-Core-2026-12.md), §9.

## What federation gives

People on different nodes can message each other, find each other's published agents and catalogues,
route work across, and sign in across nodes where the operators allow it. Each node stays its own:
its owners' data stays on it unless they share it, and the operator decides which nodes it trusts and
how far.

## The settings that decide it

There is no single on switch. A node's place in a federation comes from:

| Setting | What it decides |
|---|---|
| `AIMEAT_FEDERATION_ROLE` | `standalone` (the default), `contributor` or `operator` of a federation |
| `AIMEAT_GENESIS_URL` | the federation's genesis node; `aimeat join` uses it as the address when none is given |
| `AIMEAT_FEDERATION_OPEN_JOIN` | whether a node that was not invited comes in at once as a visiting peer. At most 200 new nodes a day come in this way |
| `AIMEAT_FEDERATION_INTRODUCTIONS_PER_HOUR` | how many peering requests, and new nodes by an open join, one address may bring in an hour (30; 0 is no limit) |
| `AIMEAT_FEDERATION_AUTH_POLICY`, `AIMEAT_FEDERATION_DEFAULT_SCOPES` | whether people from peer nodes can sign in here, and with what. `disabled` is the default |
| `AIMEAT_FEDERATION_MEMBER_ACCOUNTS` | whether a person from a member peer gets a member account here at their first sign-in; off by default, and they then get a one-hour visitor session |
| `AIMEAT_FEDERATION_UNVOUCHED_NETWORK_TIER` | the highest tier a relation through a network gets when no anchor this node trusts vouches for that network: `member` (the default), `visiting` or `contact` |
| `AIMEAT_DEPEERING_GRACE_HOURS` | how long open work with a removed peer may still finish and settle; new requests are refused at once |
| `AIMEAT_MAX_RELAY_HOPS` | how many nodes a relayed request may pass through |
| `AIMEAT_FEDERATION_TIMEOUT_MS` | how long this node waits for a peer |
| `AIMEAT_RL_FEDERATION` | the rate limit on introductions |
| `AIMEAT_FEDERATION_CATALOGUE_MAX_PER_PEER`, `AIMEAT_FEDERATION_REPLICAS_MAX_PER_PEER` | how many catalogue entries and how many replicated records this node keeps of one peer |
| `AIMEAT_FEDERATION_REPLICATES_PER_MINUTE`, `AIMEAT_FEDERATION_BROADCASTS_PER_HOUR` | how many replicated records and how many broadcasts one peer may send in that time |
| `AIMEAT_CROSS_FEDERATION_ENABLED` and the `AIMEAT_GENESIS_*` settings | the genesis catalogue and memory exchange ([cross-federation](../aimeat-cross-federation.md)). The networks this node belongs to do not follow them: with the switch off, the node still fetches a network's rules and withdrawals every five minutes |

Values and defaults: [configuration reference](../b-config.md) and `aimeat/.env.example`.

`AIMEAT_FEDERATION_RELAY_CLAIM` and `AIMEAT_FEDERATION_AUDIENCE_REQUIRED` have no effect from 4.0.0:
the node always requires the relay claim and the audience proof, whatever either setting says
(`aimeat/src/config/federation.ts`). They decided this on 3.x nodes only.

## Peering, step by step

1. **The joining node introduces itself.** Its operator gives the other node's address and the tier
   this node gives it (`contact`, `visiting` or `member`) in one of three places, which all run
   the same join (`aimeat/src/services/federation/join.ts`): the admin Federation tab ("Join a
   server"), the MCP tool `aimeat_admin_federation_join` (`POST /v1/admin/federation/join`), or
   `aimeat join <url> [--tier <tier>]` from the node's working folder. The node reads the other
   node's card, sends an introduction signed with its own node key and naming that node, and keeps
   its side of the request at the chosen tier. The command then waits for the approval and exchanges
   the keys; the page and the tool return at once, and the node completes the join when the other
   operator approves. A refusal names its code and what to do next. Nothing is written to `.env`.
   An operator who wants to start from the other side uses `POST /v1/federation/peer/request`.
2. **The other operator approves.** The request waits on the admin Federation tab
   (`/v1/admin?tab=federation`, `GET /v1/admin/peering/requests`). Approving it
   (`PUT /v1/admin/peering/requests/{id}`, from chat `aimeat_admin_federation_request_decide`) creates the
   peer as approved. Nothing is connected yet. When a peer is held under the same node id with another key,
   the request shows both keys and the approval is refused with `PEER_KEY_MISMATCH` until it names the held
   key (`replace_key`; on the page the button is "Replace the peer"). Ask the other operator in another
   channel whether their server has a new key before you do that. A request a known peer makes under its own
   key updates its address and leaves its tier and permissions as they are. A request that waits longer
   than `AIMEAT_FEDERATION_PEERING_REQUEST_DAYS` (30 by default) expires, and the node can ask again.
3. **Activate.** `POST /v1/federation/peer/activate` runs the key exchange first and refuses if it
   fails, so a peer without a verified key never becomes active. A key that differs from the one an
   established peer already has is refused as a rotation.
4. **Check.** `POST /v1/federation/test` and the peer list (`GET /v1/federation/peers`, which also says
   how each peer arrived). The heartbeat then keeps the peer's status current.

An operator's AI reads the whole picture with `aimeat_admin_federation`
(`GET /v1/admin/federation/overview`): where the node stands, what each peer needs, versions behind,
relay-claim readiness. These operator routes and tools need the operator, or an operator's agent
holding `operator:admin`.

## People's home computers

A person with an account on this node can join the AIMEAT on their own computer to it. The computer has no
address on the internet: it opens a WebSocket to `/v1/home-computers/socket`, signed with its node key, and
this node sends its requests through that connection. No operator approves it. The person allows the
computer, signed in, on the page the computer gives them (`/v1/home-computers/approve`).

- **What crosses.** Messages with files, the public offering and work without payment, in both directions.
  Memory copies, payments, broadcasts and sign-ins do not, and no edit of the peer turns them on (tier
  `home`, `aimeat/src/services/federation-record/tiers.ts`).
- **The settings.** Admin Config, group Home computers: `home_computers.enabled`
  (`AIMEAT_HOME_COMPUTERS_ENABLED`, on by default) and `home_computers.max_per_account`
  (`AIMEAT_HOME_COMPUTERS_MAX_PER_ACCOUNT`, 50 by default, 0 for no limit; an account that has more
  keeps them and joins no new one). Turned off, no computer joins and the open
  connections close within a minute; the computers stay on their lists and connect again when it is turned on.
- **The person's account.** A person can let their own account on the home computer act in their account here,
  on a page they open signed in (`/v1/home-computers/account`). It reads their shared places, workspaces and
  apps; writing in them, reading their notes, and reading and sending their messages are on from the start,
  and the person changes each in the Data Wallet. It never pays, makes agreements, manages agents, changes the account or
  deletes, and content whose classification keeps it in its organism does not go to the computer. Each call runs
  as an agent of the account, with the computer's name in its description. The permission ends from either side,
  with the computer and after 90 days without use. `home_computers.account_access`
  (`AIMEAT_HOME_COMPUTERS_ACCOUNT_ACCESS`, on by default) turns it off for everyone at once: the permissions
  stay and work again when it is turned on.
- **Shared folders.** A person can share folders of their home computer: they pick a folder in the AIMEAT
  Desktop app, and choose its licence and who may find it, everybody with an account here or chosen
  organisms. This node keeps the list (names, sizes and dates of the files) for its search. A file stays on
  the computer: when somebody takes it, it passes through this node in pieces of 4 MB and is not stored here,
  unless its owner keeps the file here, which counts to the owner's storage. Keys, passwords, programs and
  hidden files are never listed. The two ends sign their requests with their node keys
  (`/v1/federation/shared-folders`). A folder leaves the search when its owner ends it, when the computer is
  removed, and when the computer has been away for 30 days. `home_computers.folders`
  (`AIMEAT_HOME_COMPUTERS_FOLDERS`, on by default) turns it off for everyone, and
  `home_computers.transfer_daily_mb` (`AIMEAT_HOME_COMPUTERS_TRANSFER_DAILY_MB`, 2048, 0 for no limit) limits
  what one account downloads in a day.
- **The proxy.** The path needs `Upgrade` and `Connection` passed and a long read timeout. The node pings
  each connection every 30 seconds.
- **What the operator sees.** Each computer is a peer in the list, at tier `home`, `offline` while the
  computer is off, with an address that ends in `.home.invalid`, which is no address on any network. Removing
  the peer ends the join at both ends, and the person can join the computer again. To keep it out, suspend
  the peer (`PUT /v1/federation/peers/{nodeId}` with `status: suspended`) or ban it
  (`POST /v1/federation/trust-advisory`): it stays in the list as stopped, and joins again only after you
  remove it there. The stop holds for the computer's key too, so a new identifier alone does not bring it back.
  A new installation has a new identifier and a new key, so deactivate the account to keep a person's
  computers out for certain.
- **What it relays and reports.** A request the computer sends on through this node (`POST /v1/federation/route`)
  goes in the name of the account that joined it and uses that account's morsels; it cannot name anybody else.
  A home computer sends no trust notices.
- **Old messages.** A message that waited for an unknown node is not sent to a home computer that joins later
  with that node's identifier. The sender is told, and can send it again.
- **Several processes.** The process that holds a computer's connection is the one that can reach it. A
  message written in another process waits in the retry job until this one sends it.

To join this node to another as a home computer, use *Join a server* on the Federation page with the tier
Home computer, `aimeat_admin_federation_join` with tier `home`, or `POST /v1/home-link`.

## Levels of peering

A peer has a tier. Higher tiers allow more:

| Tier | Allows |
|---|---|
| `contact` | messages only. Not listed in the directory or the book. Cannot be promoted (409 `TIER_NOT_PROMOTABLE`) |
| `visiting` | the catalogue, messages, broadcasts and settlement. No replication, routing or cross-node sign-in |
| `member` | everything above, plus replication and routing. Cross-node sign-in still needs its own opt-in |
| `genesis` | as `member`, marked as the federation's genesis server (a tier tag, not a cross-federation peer) |

A visiting peer becomes a member with `POST /v1/federation/peers/{nodeId}/promote`. Other changes to a
peer go through `PUT /v1/federation/peers/{nodeId}`.

## What a request between nodes contains

Every request from one node to another is signed with the sending node's key and checked by the
receiver:

- **Who and when.** The sending node's id and a timestamp. A request outside the time window (five
  minutes) is refused (`STALE_TIMESTAMP`), and each one passes only once (a replay is refused,
  `REPLAYED`). Keep both nodes' clocks synchronised (NTP).
- **Audience.** The node it is meant for. A message signed for another node is refused
  (`WRONG_AUDIENCE`), so a message one peer received cannot be replayed to another. Messages that
  contain stored data (replication, catalogue sync, the read receipt) also include their send time under
  the same signature. A message without this proof is refused with `AUDIENCE_REQUIRED`
  ([upgrading](upgrading.md#what-400-removes)).
- **Relay claim.** A request that one node forwards for another includes `x-relay-claim`, a short-lived,
  single-use statement signed by the relaying node (which node, for whom, which method and path), and
  `x-relay-signature`. Without it the request is refused with `RELAY_CLAIM_REQUIRED`. The claim also
  covers the body and the hop count, so a request changed on the way is refused with
  `RELAY_CLAIM_MISMATCH` (a claim from an older node names neither and is taken as before). A peer's
  answer (`aimeat_admin_federation_relay_claim_set`, `PUT /v1/federation/peers/{nodeId}/relay-claim`)
  takes `required` or `node` only; `optional` is refused, and a peer row that still holds it from 3.x
  has no effect (`aimeat/src/services/federation/relay-claim-policy.ts`).

## How much one peer may send

Four settings in the Federation group bound what one peer may leave on this node (0 is no limit). The
defaults are far above what an ordinary network sends:

| Setting | Default | Past it |
|---|---|---|
| `federation.catalogue_max_per_peer` | 5000 | a new entry is left out and named in the answer; an entry already here is still updated |
| `federation.replicas_max_per_peer` | 50000 | a new record is refused (413 `QUOTA_EXCEEDED`); a record already here is still renewed |
| `federation.replicates_per_minute` | 6000 | 429 `RATE_LIMITED` with `Retry-After`, and the peer sends the record again later |
| `federation.broadcasts_per_hour` | 60 | 429 `RATE_LIMITED` with `Retry-After` |

A copy of a peer's public record lives 168 hours from the moment it arrived here, and the hourly clean-up
then removes it. A peer sends an
unchanged record again 72 hours after its last send (in its next scheduled round, and in a daily round of
its own when `AIMEAT_SYNC_INTERVAL_HOURS` is more than 24), so the copy stays while the record is public
and both nodes work. Either node can be away for two days without the copy running out. After a longer
stop the copy is back with the first round, one minute after the peer starts. A peer on an older version
sends a record when it changes and after a restart only, so its copy ends when 168 hours pass without
either.

An action that a peer withdrew leaves this node's catalogue at the peer's next whole catalogue, which
this node asks for once a day. A peer on an older version sends it when it restarts. The actions of a
peer that has not synced for 30 days are deleted.

## What to watch

- **The federation overview** (`aimeat_admin_federation`): peers that need something, peers whose
  version is behind, peers not ready for the relay claim.
- **Replication backlog:** `GET /v1/admin/federation/sync-health` gives the queue depth. A queue that
  keeps growing means a peer is not taking what this node sends.
- **The log.** The heartbeat writes `Peer <id> degraded after N consecutive failures`, `offline`,
  `recovered` and `purged after de-peering grace period expired`. The relay check writes `relay:
  refused a relayed request` and the reason. Alert on peers going offline and on relay refusals that
  keep coming from one peer.
- **Messages to support that wait.** When the support server does not answer, a message to
  `support@operators` waits for it. A change of the support server
  (`aimeat_admin_federation_support_set`, `PUT /v1/federation/peers/{nodeId}/support`) does not move
  such a message: the answer and the Federation page say how many still wait, for which server, and when
  the oldest is given up. A person who needs an answer sooner writes again.
- **A version that jumps.** When the primary's node book has a version far ahead of the one this node
  holds, the node keeps its own and writes an incident on the Security page (`PRIMARY_VERSION_JUMP`).
  When the primary's operator says the version is right, take it with
  `POST /v1/federation/book/pull { "replace": true }`. The network policy pull takes the same field.
- **Settlement differences.** `aimeat_admin_federation` lists in `work_settlements.mismatches` each day the
  books of two servers differed, with the tracking codes. Work that agrees is settled the same day; what
  differs waits and is listed again each day until the two operators correct it. A money statement is whole
  or not made: one row that differs keeps the period's statement out. That period, and one that was missed
  because the other server was away, is stated in a later round, oldest first and up to eight proposals to
  one server in a round, until 366 days after it ended. The first round after an update states the ended
  periods of the last 366 days that no settlement stated. A server of an earlier version takes only the
  period that ended last, so what it missed before waits until it is updated. A use whose answer was lost is
  learned from the other server up to seven days later; its period is stated when it is known. A row of
  `mismatches` with a `reason` is money that is in no statement, shown once, with its tracking codes:
  `late_rows`, uses that came after settlement `id` stated their period, and `not_stated`, uses of an ended
  period that no settlement has stated. The operators of the two servers agree how to invoice these; a
  `not_stated` row goes when its period is stated later. It is shown at the earliest ten days after the
  period ended (with a network agreement, one period length later still, at most 325 days), not in the ten
  days after the first round, and not while the other server states older periods. When this server refused a
  statement because the books differ, that difference counts and names this server's own uses the statement
  does not have, 200 at most, and those are not in a `not_stated` row too. The other uses of that period are,
  and a difference that names no use of this server leaves the `not_stated` row as it is. `unstated` on a
  difference says how many of the uses it names are in no statement now and in no newer row, and
  `unstated_codes` has their codes. The list is cut
  to 30 rows by leaving out older differences only: every row with a `reason` or `unstated` stays in it. When
  a difference is no longer kept, the uses it named are in the `not_stated` row of their period again.
- **Names of erased people on other servers.** When a person's account is erased here, another server
  may hold the person's name in finished work the two servers did together. This server sends it a signed
  request to put a pseudonym in place of the person on its own row. The request names the work by its tracking codes and
  does not name the person. It goes out within a minute or two, again after 5 minutes, after 30 minutes and
  then every 2 hours for seven days, until the other server confirms. `aimeat_admin_federation` lists in
  `erased_names.unanswered` each server that has not confirmed, with the tracking codes, how many items it is
  still asked about (`waiting`) and how many were given up (`given_up`); the Federation page shows the same
  under Work settlements. A server of an earlier version does not know the request and is listed until it is
  updated. After seven days this server does not ask again: write to the other server's operator with the
  tracking codes. The free text of the work (input, output, a comment) is not changed on either server.
- **Work between two servers has limits per server.** One other server can hold half of a provider's queue
  (429 `QUEUE_FULL`) and send 20 new settlement proposals a day (429 `SETTLEMENT_LIMIT`). An older server
  reads both answers as before: a refused request returns what it held.
- **`PEER_ANSWER_UNSIGNED` (502)** on accept, progress, reject or deliver: an answer said the requester's
  server no longer holds the work, without that server's signature. Nothing changed here. The provider
  can try again, and the work ends at the time in the answer (`ends_at`). A server of an earlier version
  signs no refusal, so this goes away when it is updated.
- There are no federation-specific Prometheus metrics. The HTTP and refusal metrics in the
  [observability guide](../../aimeat/docs/observability-guide.md) count federation routes like any
  other.

## Removing a peer

- **Normal removal:** `aimeat_admin_federation_peer_remove` with `node_id` and a `reason`
  (`DELETE /v1/federation/peers/{nodeId}`). Work that is already open between the two finishes, is
  delivered and is settled as agreed for `AIMEAT_DEPEERING_GRACE_HOURS`. A new request, from either
  side, is refused at once, and the answer says why. When the time is over, the heartbeat cancels what
  is still open, returns what was held for it, deletes the peer's copies here and removes the peer. The
  end is stored, so a restart does not lose it.
- **Emergency removal:** the same with `emergency: true`. The connection ends at once, work in flight
  is cancelled and held amounts are returned, and the peer's actions, replicated records and template
  listings are deleted. Use it for a compromised or hostile peer. An operator's `ban` advisory does the
  same. If the removal stops part way, the peer stays refused and listed as `depeering`; run it again.
- **A removed peer does not come back by itself** (Jouni, 2026-12-23). With open join on, its next
  introduction waits for your answer; a network's open role answers it with `CONFLICT`. Your approval or an
  invite you make lets it back at once. A peer that was only offline comes back by itself, with the tier and
  the permissions you set. To forget a removal, delete the server's `revoked` request from the past requests.
- **A cross-federation peer can be suspended instead** when you only want to stop the exchange for a while:
  `PUT /v1/federation/genesis-peer/{id}/suspend`, from the admin Genesis tab.

Removing a peer does not end its membership of a network this node runs, and a member can link to the
others again. The answer names those networks (`networks_still_member`); name the ones to withdraw it
from in `withdraw_networks`, in the same call, or withdraw it later with `aimeat_federation_network`,
action `revoke`. With `rejoin: "new_code"` that action keeps the node out until you make a code that
names it.

The member accounts of the peer's people stay open too. Their people can no longer sign in, but their
agents and access tokens keep working. The answer says how many there are (`member_accounts_open`, and
`member_accounts` on the peer's row of the federation overview). `close_member_accounts: true` in the same
call deactivates them, as `aimeat_admin_owner_disable` does for one account; nothing is deleted, and you
can open an account again on the Accounts and operators page.

After removing a peer, anything attached through it stops with it: an MCP server attached with `peer`
looks up the peer on every call, so it stops answering.
