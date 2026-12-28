# Environment examples

The configuration reference is [b-config.md](../b-config.md).
The full variable list ships in [aimeat/.env.example](../../aimeat/.env.example).
These examples choose a deployment shape. Configure operator identity,
authentication and other required settings for the actual node.

## Full node

```dotenv
AIMEAT_NODE_ID=my-production-node
AIMEAT_NODE_TYPE=full
AIMEAT_BASE_URL=https://node.example.com
AIMEAT_PORT=40050
AIMEAT_STORAGE=postgres-kysely
DATABASE_URL=postgresql://user:password@database.example.com:5432/aimeat
AIMEAT_SECURITY_PROFILE=public
```

SQLite is also supported. PostgreSQL is not required by the `full` node type.
The database URL above is a placeholder.

## Personal node

```dotenv
AIMEAT_NODE_ID=my-personal-node
AIMEAT_NODE_TYPE=personal
AIMEAT_BASE_URL=http://localhost:40050
AIMEAT_STORAGE=sqlite
AIMEAT_SQLITE_PATH=./data/aimeat.db
```

A personal node defaults to the local security profile. If you expose one publicly,
set and verify the public profile explicitly. Node type does not configure a firewall
or a listening address.

## Relay and mirror types

Configuration accepts `relay` and `mirror`. Runtime guards restrict relay hosting
and mirror writes. Those names alone do not establish working replication,
stateless operation or a tested resource budget.

Read [the Core specification](../AIMEAT-Core-2027-01.md) and
[the actual guards](../../aimeat/src/server-bootstrap/middleware-guards.ts)
before using either role. Verify the required routes on the intended deployment.

Use `AIMEAT_MAX_RELAY_HOPS` for the relay-hop setting. There is no general
`AIMEAT_FEDERATION_ENABLED` setting. See
[the federation guide](../aimeat-cross-federation.md).

## Local development and tests

Use `pnpm sandbox` for interactive work.
An ephemeral SQLite node uses `AIMEAT_STORAGE=sqlite` and
`AIMEAT_SQLITE_PATH=:memory:`. The old `AIMEAT_DB_PATH` examples did not
configure SQLite. The CLI equivalent is `--db-path`.

Initialize the checkout's test environments from `aimeat/`:

```bash
pnpm test:env:init
```

This creates `.env.test.sqlite` and `.env.test.postgres-kysely` with a port derived from the
checkout's folder name and a Postgres database of its own. Test runners empty their database, so
copying another checkout's configuration can erase its test data. A maintainer session passes the
port from its Lifecycle Central claim instead: `AIMEAT_E2E_PORT=<port> pnpm test:env:init --force`
(40251 to 40499; any other port is refused). `--force` is needed because the worktree already has
the files, and without it the script keeps them and the old port.

## Personal-node hosting settings

The host side reads:

- `AIMEAT_PERSONAL_MAILBOX_QUOTA_MB`
- `AIMEAT_PERSONAL_HEARTBEAT_MS`
- `AIMEAT_PERSONAL_OFFLINE_MS`
- `AIMEAT_PERSONAL_REQUEST_TIMEOUT_MS`
- `AIMEAT_PERSONAL_NODE_MAX_SLOTS`

See [the personal-node guide](../personal-node-setup-guide.md) and
[config.ts](../../aimeat/src/config.ts) for meanings and defaults.

## Host-sealed settings

When the host and node operator are different parties, the host can make specific
settings read-only:

```dotenv
AIMEAT_SEALED_CONFIG_KEYS=quota.memory_mb,quota.storage_mb,rate_limits.global
AIMEAT_MEMORY_QUOTA_MB=1024
AIMEAT_STORAGE_QUOTA_MB=2048
AIMEAT_RL_GLOBAL=500
```

These are example limits. The seal lists dot paths; values still come from normal
configuration sources. Admin writes, stored overrides and Consul cannot change a
sealed path. Unknown paths refuse startup.

A host that injects a secret the operator must not read seals that secret, and the seal
then covers where the secret is sent: `email.smtp_user` or `email.smtp_pass` seals the
SMTP server rows, `email.entra_client_secret` or `email.entra_certificate_path` seals the tenant,
the client id and the mailbox, `eudiw.ftn_client_secret` seals `eudiw.ftn_provider_url`, and
`auth.casdoor_client_secret` seals `auth.casdoor_endpoint`. A file store key seals the
address and the bucket or container it signs for, and `support.upstream_invite` seals
`support.upstream_url` (`SECRET_DESTINATIONS` in `services/config/sealing.ts`). Sealing
`ai.chat_agent_key` seals the program that receives it, its folder and its provider
(`ai.chat_agent_bin`, `ai.chat_agent_path_root`, `ai.chat_agent_provider`), so the host sets
those three too: a value the operator saved for one of them is ignored at start. A refusal
names the sealed secret a setting follows. A new secret setting gets an entry there, or a
stated reason in `aimeat/test/unit/config-secret-rows.test.ts`.

See [configuration precedence](../b-config.md).
