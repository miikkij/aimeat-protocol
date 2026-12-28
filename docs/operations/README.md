# Operating a node

Guides for the person who runs an AIMEAT node: putting it on a public address, keeping it safe to
restore, moving it to a new version, and connecting it to other nodes. Day-to-day operation is done
from the admin page and by an operator's AI with the `aimeat_admin_*` tools; the built-in skill
`aimeat-node-operations` teaches an AI those.

| You want to | Read |
|---|---|
| Hand an organisation's IT and security what they need to approve, install and run a node, with a go-live checklist | [IT adoption package](../it-adoption/README.md) |
| Install and start a node | [Build and operate a node](../coding-guidelines/getting-started.md#build-and-operate-a-node) |
| Put it on a public address: reverse proxy, TLS, wildcard names for apps, health checks | [Production deployment](production-deployment.md) |
| Back it up and prove the backup restores | [Backup and restore](backup-and-restore.md) |
| Keep the PostgreSQL database available: a standby with automatic failover, WAL archiving, a timed restore, and what the node does during a failover | [Database high availability](database-high-availability.md) |
| Move to a new version, and see what a version changed or removed | [Upgrading](upgrading.md) |
| Know what each key protects and how one is replaced | [Key rotation](key-rotation.md) |
| Connect it to other nodes, watch the peers, remove one | [Running federation](federation.md) |
| Set up e-invoice delivery and the other settings bookkeeping uses | [Bookkeeping](bookkeeping.md) |
| Know every setting | [Configuration reference](../b-config.md) |
| Check security before going public | [Security deployment checklist](../security/deployment-checklist.md) |
| Watch it with metrics | [Observability guide](../../aimeat/docs/observability-guide.md) |
| Send security events and usage watch findings to a monitoring system | [Security events to Wazuh or another SIEM](siem-wazuh.md) |
| Run a node for one person | [Personal node setup](../personal-node-setup-guide.md) |
| Run a node for a company and its partners | [Organisation node sign-in](../organisation-node-sign-in.md) |
| Sell accounts on one node to people who do not know each other, step by step | [A node for customers who do not know each other](consumer-node.md) |
| Keep AI calls in Europe or the United States, or let each person choose | [Where AI calls are processed](openrouter-region.md) |
| Know what the node promises about people's data | [Data ownership](../data-ownership.md), [data classification](../data-classification.md) |
| Respond to an incident | [Incident response](../security/incident-response.md) |
