# Cross-federation

A node can exchange catalogues and consented memory with approved cross-federation peers: the genesis
servers of other federations. Until 2026-12-15 they were called genesis peers, and the routes, settings
and records keep that name (`genesis-peer`, `AIMEAT_MAX_GENESIS_PEERS`). An anchor, which vouches for
networks (federation phase 5.5, [Core](AIMEAT-Core-2027-01.md) FED-51), is a different thing and does
not count against the limit.
The implemented routes and authorization are in
[federation-genesis.ts](../aimeat/src/routes/federation-genesis.ts), and the answering half of the
memory read (`GET /v1/federation/genesis-memory-read`, which answers only an approved peer on a
request signed for this node) in
[federation-genesis-memory-read.ts](../aimeat/src/routes/federation-genesis-memory-read.ts); request and
response schemas belong in [openapi.yaml](../openapi.yaml).

## Routes

| Purpose | Route |
|---|---|
| Request peering | `POST /v1/federation/genesis-peer` |
| List peers | `GET /v1/federation/genesis-peers` |
| Approve a peer | `PUT /v1/federation/genesis-peer/:id/approve` |
| Suspend a peer | `PUT /v1/federation/genesis-peer/:id/suspend` |
| Remove a peer | `DELETE /v1/federation/genesis-peer/:id` |
| Search the combined catalogue | `GET /v1/federation/cross-catalogue` |
| Receive a signed catalogue | `POST /v1/federation/genesis-catalogue-ingest` |
| Read across cross-federation peers | `GET` / `POST /v1/federation/genesis-memory-read` |
| Read or update subscriptions | `GET` / `PUT /v1/federation/genesis-peer/:id/subscriptions` |
| Network statistics (servers and public organisms for everybody; the counts of accounts and agents as well for an operator) | `GET /v1/federation/network-stats` |
| Organism reputation | `GET /v1/organisms/:id/reputation` |

Peering management requires operator authority. Catalogue ingestion verifies an
active peer and its signature. The caller-initiated POST memory read requires
`memory:read`; peer reads must also satisfy federation consent. Cached results
do not replace authorization. See the route handlers before writing a client.

What a peer may tell this node, and what it is told:

- **Catalogue.** A peer lists its own entries and those of its own federation's members. An entry it
  holds from a third federation, or a copy of this node's own, is left out. Entries past
  `AIMEAT_FEDERATION_CATALOGUE_MAX_PER_PEER` (5000 by default) are left out too, and the answer to a
  push counts them in `left_out`.
- **Memory.** A node answers for its own people only, and a peer is believed about its own people only.
  A consent counts while it has not expired and when it names the asking node, or every node. An answer
  holds at most 500 records and 3 MB; the asking node reads the next pages, up to 5000 records of one
  peer. A node on an older version gets the first page.
- **The end.** Removing a peer deletes its catalogue entries and cached answers.
- **Switched off.** With `AIMEAT_CROSS_FEDERATION_ENABLED=false` new peerings, pushes and memory reads
  are refused with 403 `CROSS_FEDERATION_OFF`, no cross-federation round runs, and no entry of a peer is
  listed. The operator still sees, suspends and removes peers. The setting takes effect at once,
  on and off. One thing waits: on a node that started with the switch off, the background rounds begin
  after the next restart. The networks a node belongs to are a separate feature, and their round runs
  with the switch off too.

## Configuration

Defaults below come from [config.ts](../aimeat/src/config.ts). See the
[configuration guide](b-config.md) for effective node settings.

| Variable | Default | Purpose |
|---|---|---|
| `AIMEAT_CROSS_FEDERATION_ENABLED` | `true` | Cross-federation feature flag. On unless set to `false`. |
| `AIMEAT_MAX_GENESIS_PEERS` | `10` | The most cross-federation peers; anchors do not count against it |
| `AIMEAT_GENESIS_SYNC_INTERVAL_HOURS` | `6` | Catalogue sync interval |
| `AIMEAT_FEDERATION_TIMEOUT_MS` | `10000` | Peer request timeout |
| `AIMEAT_GENESIS_MEMORY_CACHE` | `false` | Cache permitted genesis memory results |
| `AIMEAT_GENESIS_MEMORY_CACHE_TTL_HOURS` | `4` | Memory cache lifetime |

Synchronization and failure handling are defined by
[genesis-peering.ts](../aimeat/src/services/genesis/peering.ts).
Cache writes and reads use the shared
[genesis memory cache](../aimeat/src/services/genesis/memory-cache.ts).
A stored remote catalogue entry retains its remote ID separately; callers use
the returned memory key to address an entry. Do not assume that a local record
ID is valid on another node.
