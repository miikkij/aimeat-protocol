# AIMEAT Observability Guide

Operator guide for monitoring a node: the JSON statistics, the Prometheus metrics and the built-in pages.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `AIMEAT_STATS_ENABLED` | `true` | Enable `GET /v1/stats` JSON endpoint |
| `AIMEAT_STATS_ACCESS` | `public` | Access level: `public`, `authenticated`, `operator` |
| `AIMEAT_METRICS_ENABLED` | `false` | Enable `GET /v1/metrics` Prometheus endpoint |
| `AIMEAT_METRICS_ACCESS` | `operator` | Access level: `public`, `authenticated`, `operator` |

Set these in your `.env` file or via environment variables. The `aimeat init` wizard prompts for metrics settings when using the `public` or `custom` use case.

On a node whose `AIMEAT_NODE_MODE` is `consumer`, `AIMEAT_STATS_ACCESS` and `AIMEAT_METRICS_ACCESS` default to `operator` (`src/config/node-mode.ts`).

## Stats endpoint: `GET /v1/stats`

Returns a JSON snapshot of node health and activity:

```
GET /v1/stats
Authorization: Bearer <token>   # if access != public
```

Response fields:

- Node health: `uptime_seconds`, `started_at`
- HTTP traffic: `requests_total`, `requests_by_method`, `requests_by_status`
- Storage activity: `memory_writes`, `memory_reads`
- Privacy operations: `consent_grants`, `consent_revocations`
- Data quality: `schema_validations`, `schema_validation_failures`
- WebSocket tunnels: `tunnel.*` (active connections, messages, latency, failures)
- Offline message queue: `mailbox.*` (items, bytes, delivery, expiration)
- Security events: `auth_failures_total`, `rate_limit_hits_total`, `scope_denials_total`
- Registered entity counts: `active_owners`, `active_agents`
- Per-day counter breakdown: `daily` for the last 30 days, `daily_history` for the last 90

With both `from` and `to` in the query, the counters are summed over that period. Callers other than the operator get the figures counted from storage (owners, agents) from one shared read a minute.

The operator's own AI reads the same figures with the MCP tool `aimeat_admin_statistics`.

## Metrics endpoint: `GET /v1/metrics`

Prometheus-compatible text format. Scrape with any Prometheus-compatible collector.

```
GET /v1/metrics
Authorization: Bearer <token>   # if access != public
```

The node's own metrics, as registered in `src/services/telemetry/prometheus.ts` (all with the `aimeat_` prefix):

| Metric | Type | Description |
|--------|------|-------------|
| `aimeat_http_requests_total` | Counter | HTTP requests (labels: method, route, status) |
| `aimeat_http_request_duration_ms` | Histogram | HTTP request duration in ms (labels: method, route; buckets 5 to 5000) |
| `aimeat_tunnel_connections_active` | Gauge | WebSocket tunnels open now |
| `aimeat_tunnel_connections_total` | Counter | Tunnel connections established |
| `aimeat_tunnel_disconnections_total` | Counter | Tunnel disconnections (label: reason) |
| `aimeat_tunnel_reconnects_total` | Counter | Tunnel reconnection attempts |
| `aimeat_tunnel_messages_sent_total` | Counter | Tunnel messages sent (label: type) |
| `aimeat_tunnel_messages_received_total` | Counter | Tunnel messages received (label: type) |
| `aimeat_tunnel_delivery_failures_total` | Counter | Failed message deliveries |
| `aimeat_tunnel_delivery_latency_ms` | Histogram | Delivery latency in ms (buckets 50 to 60000) |
| `aimeat_tunnel_heartbeat_misses_total` | Counter | Missed tunnel heartbeats |
| `aimeat_tunnel_mailbox_fallbacks_total` | Counter | Messages that fell back to mailbox delivery |
| `aimeat_mailbox_items_total` | Gauge | Items queued in all mailboxes now |
| `aimeat_mailbox_bytes_total` | Gauge | Bytes queued in all mailboxes now |
| `aimeat_mailbox_oldest_item_age_seconds` | Gauge | Age of the oldest queued item |
| `aimeat_mailbox_enqueued_total` | Counter | Items enqueued (label: type) |
| `aimeat_mailbox_delivered_total` | Counter | Items delivered from mailboxes |
| `aimeat_mailbox_expired_total` | Counter | Items that expired unread |
| `aimeat_mailbox_quota_rejections_total` | Counter | Enqueues refused because a mailbox was full |
| `aimeat_auth_failures_total` | Counter | Failed authentication attempts |
| `aimeat_rate_limit_hits_total` | Counter | Rate limit triggers (label: tier) |
| `aimeat_scope_denials_total` | Counter | Scope/permission denials |

The endpoint also exposes the Node.js process metrics of `@prometheus-io/client` (`collectDefaultMetrics`): `process_*` and `nodejs_*` (CPU, resident memory, heap, event-loop lag, garbage collection), without the `aimeat_` prefix.

Uptime, the number of owners and agents, memory reads and writes, consent operations and schema validations are not Prometheus metrics. They are in the JSON from `GET /v1/stats` (`uptime_seconds`, `active_owners`, `active_agents`, `memory_writes`, and the rest listed above).

### Prometheus scrape config example

```yaml
scrape_configs:
  - job_name: 'aimeat'
    scrape_interval: 30s
    static_configs:
      - targets: ['localhost:40050']
    metrics_path: '/v1/metrics'
    # If metrics_access is not 'public':
    bearer_token: '<operator-jwt>'
```

## Built-in UI

Both pages are for operators only.

### Admin dashboard: Statistics

Open the admin dashboard (`/v1/admin?tab=stats`) and the **Statistics** page. It shows what the node counted over a period you pick, what holds right now, and which counters have nothing behind them, so a counter that was never written is not shown as a zero (`public/views/admin/stats-tab.js`).

### Settings & Controls: Own servers, Server statistics

In Settings & Controls, the **Own servers** page under Infrastructure has a **Server statistics** tab (also at `/v1/profile?tab=nodeStats`). The Infrastructure group is shown to operators only, and the page refuses other accounts (`public/views/profile/landing-page.cards.js`). It shows uptime, requests, owners and agents, then requests and memory, tunnel, message queue and security, each section once it has something to count (`public/views/profile/node-stats-tab.js`).

## Alerting Guidelines

Key thresholds to monitor:

| Metric | Warning | Critical |
|--------|---------|----------|
| `auth_failures_total` | > 10/hour | > 50/hour |
| `rate_limit_hits_total` | > 20/hour | > 100/hour |
| `tunnel.delivery_failures_total` | any increase | sustained increase |
| `tunnel.delivery_latency_p95_ms` | > 200ms | > 1000ms |
| `mailbox.expired_total` | any increase | sustained increase |
| `mailbox.bytes_total` | > 50MB | > 200MB |

## Quick Start

1. Set `AIMEAT_METRICS_ENABLED=true` in `.env`
2. Restart the node: the setting is read once at start
3. Verify: `curl -H "Authorization: Bearer <operator token>" http://localhost:40050/v1/metrics` (the bearer token is needed while `AIMEAT_METRICS_ACCESS` is `operator`, the default)
4. View the dashboard: sign in as an operator and open the Statistics page
5. (Optional) Point Prometheus at `http://localhost:40050/v1/metrics`
