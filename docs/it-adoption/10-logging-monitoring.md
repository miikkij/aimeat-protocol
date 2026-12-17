# 10 Logging and monitoring

> Checked against AIMEAT node 4.7.0 (commit 08568b70c) on 2026-12-17. Maintained with the code: see the README for how.

This page is for the sysadmin and the SOC that must watch a node. It lists what the node records, where each record lives and how long it is kept, what the process log looks like and what it masks, how to get the records into a SIEM, which health and metrics endpoints exist, what to alert on, and which compliance reports the node keeps. The operator's own monitoring guide is [aimeat/docs/observability-guide.md](../../aimeat/docs/observability-guide.md); health checks are in [Production deployment](../operations/production-deployment.md#health-checks).

## What is recorded

| Record | Entry contents | Storage location | Access | Source |
|---|---|---|---|---|
| **Process log** | Timestamp, level, message, `node_id`, and the request id and caller identity of the request it ran under | stdout (journald under systemd, the container log under Docker) | `journalctl -u aimeat`, the container log | `aimeat/src/utils/logger.ts`, `aimeat/deploy/aimeat.service` |
| **Refusal log** | One JSON line per 401 and 403, whichever route answered, and per wrong reset code (400): time, route, source address, credential kind, a truncated digest of the credential, the code the caller got. Never the credential itself | File `AIMEAT_AUTH_LOG_PATH` (default data/auth-failures.log under the working directory) | The file, `GET /v1/admin/auth-refusals`, the admin Security page | `aimeat/src/services/auth-audit.ts`, `aimeat/src/routes/admin/security.ts` |
| **Trail of changes** | Each MCP tool call, and each authenticated REST change (POST, PUT, PATCH, DELETE): when, who (person, their AI, agent, app, operator), what, on which target | Usage tables in the database | `aimeat_trail_list` (per account); `GET /v1/admin/usage/calls` for operators | `aimeat/src/middleware/trail-recorder.ts`, `aimeat/src/services/place-trail.ts`, `aimeat/src/routes/admin/usage.ts` |
| **Operator actions** | An operator's read or act in another person's account: a usage row in the operator's own stream naming the account, and an event on that account. A node setting change is a usage row `config.set` | Usage tables and account events | `GET /v1/admin/usage/calls?surface=operator`; the person's account events | `aimeat/src/services/operator/access-audit.ts`, [Incident response](../security/incident-response.md) |
| **Account events** | What happened on one account that its holder should know: agent connected or removed, password changed, two-step sign-in armed or reset by an operator, passkey added, reused sign-in token, operator access, consent granted or revoked, app granted, AI key changed, AI settings changed (routing, model rules, roles, image rules, budget) with the agent that applied the change, and more | Database, per account | The person's "what has happened" view | `aimeat/src/services/account/events.ts`, `aimeat/src/storage/types/account-events.ts`, `aimeat/src/routes/account-events.ts` |
| **Consent audit** | Each refused read and each consent grant or revoke. Allowed reads are not audited | Database, written within a second of the event | Consent views; `aimeat_consent_list` | [Security practices](../coding-guidelines/security.md), `aimeat/src/services/access-guard.ts`, `aimeat/src/services/consent/audit-buffer.ts` |
| **Classification audit** | Content with an audited label shown to or used by an AI (who, item, label, capability, model); every refusal, label change and exception | Database, written within a second of the event, the same reader, item and action in one minute as one row with a count | `GET /v1/classification/audit`, `aimeat_classification` | `aimeat/src/services/classification/audit.ts`, [Data classification](../data-classification.md) |
| **AI usage** | Spend per model, app, agent and day; which tools were called and which refused or failed | Usage tables | `aimeat_usage_report` (per owner), `aimeat_admin_usage` (operator) | `aimeat/src/services/ai/usage-record.ts`, `aimeat/src/services/ai/usage-admin.ts` |
| **Agent activity** | An agent's own counters and daily history | Database | `aimeat_agent_activity` (the agent itself); the owner reads the trail | `aimeat/src/routes/agent-activity.ts` |
| **App audit log** | Per app, its own audit entries | Database; old entries move to one archive record per app per year | App page; `aimeat_app_manage` | `aimeat/src/services/app/audit.ts`, `AIMEAT_APP_AUDIT_KEEP` |
| **Security incidents** | Data a start-time migration or check could not place, kept and quarantined for a decision; and the report of a stop of agents (open until a person starts them again), a dry run and a drill: what stopped, how fast, and what the log holds. Dry runs keep the newest 10 per reach, and an account's stops of its own agents keep the newest 20 closed ones per account; open stops, drills and the stops of a shared place or the node stay until the operator deletes them | Database | Admin Security page, `aimeat_admin_security_overview`, `aimeat_admin_incident_resolve` | `aimeat/src/routes/admin/security.ts`, `aimeat/src/services/agent/stop-report.ts` |
| **Calls passed to MCP servers** | Each call the node passed on to an attached MCP server, and each it stopped: who, the server and the tool, how it ended, the digests of the arguments and the answer, and for a stopped call the classification label, the rules' names and which rule kept the content; never the arguments or the answer | Usage tables | The person: `GET /v1/mcp-servers/calls`, `aimeat_mcp_list` with `calls`; the operator: `GET /v1/admin/usage/calls?surface=mcp-remote` (its `gateway`) (the settings, the week's counts, the reasons for a stop) and the admin Security page | `aimeat/src/services/mcp-client/call-digest.ts`, `aimeat/src/routes/mcp-servers.ts` |
| **AI programs that connect** | One row per AI client program the node saw: its stated name, first and last sighting, the last thing that happened (connected, unfinished, refused, reported), counts; no person, team or address | A record in the node's own namespace | `GET /v1/admin/ai-tools`, `aimeat_admin_agents` with `view: "inventory"` ([13](13-apps-agents-endpoints.md)) | `aimeat/src/services/ai-tools-inventory/view.ts` |
| **Hook calls** | Each call to a bound hook and what came back | Database | `aimeat_admin_hooks`, admin Hooks tab | `aimeat/src/services/hooks.ts` |
| **Rate limit hits** | Counted per tier; the caller gets 429. Not written as a log line per hit | Counters | `/v1/metrics`, `/v1/stats` | `aimeat/src/middleware/rate-limit.ts`, [observability guide](../../aimeat/docs/observability-guide.md) |
| **Sign-in guessing** | Tarpit delays and blocks are written to the refusal log; reaching the block threshold writes a warning to the process log; counters `login_tarpit_delayed_total`, `login_tarpit_blocked_total` | Refusal log, process log, counters | as above | `aimeat/src/middleware/login-tarpit.ts`, [Incident response](../security/incident-response.md) |
| **Usage watch findings** | Off by default (`AIMEAT_USAGE_WATCH`). On, the node judges every act it already records (the trail, the refusal log, 404 and 429 answers, and signals from registration, outgoing mail, app publishing, content risk marks, payments, exports and the watch's own settings) against rules kept as settings, and records a finding: the rule, its class and severity, the caller, the account, the source network, the reason with its numbers, up to 20 evidence lines that point to the original records, and the MITRE ATT&CK, ATLAS and OWASP LLM ids. Shadow mode records and does nothing else. Reading a finding or a timeline is itself written to the operator's usage stream | One record a day in the node's own namespace | Admin Security page, `GET /v1/admin/usage-watch`, `aimeat_admin_usage_watch`, `aimeat_admin_usage_watch_decide`; a confirmed finding becomes a security incident of type `usage_watch` | `aimeat/src/services/usage-watch/`, `aimeat/src/routes/admin/usage-watch.ts` |

Faults: an MCP tool that failed inside the node logs `[mcp-fault]`, a REST request that failed inside the node logs `[500]`, each with the request id the caller was shown ([Incident response](../security/incident-response.md)).

## Retention

| Record | Default | Setting | Source |
|---|---|---|---|
| Process log | whatever journald or the container runtime keeps | outside the node | `aimeat/deploy/aimeat.service` |
| Refusal log | rotates at 5 MiB and keeps one older generation | `AIMEAT_AUTH_LOG_MAX_BYTES` | `aimeat/src/config/security.ts` |
| Usage watch findings | 14 days, then the day's record expires by itself; a finding confirmed as an incident stays with the incident until the operator deletes it | `AIMEAT_USAGE_WATCH_RETENTION_DAYS` (1 to 365) | `aimeat/src/config/usage-watch.ts`, `aimeat/src/services/usage-watch/findings-store.ts` |
| Source addresses in the refusal log, the SIEM export and the usage watch | written with as many leading bits as set; by default the whole address | `AIMEAT_IP_PRECISION_V4` (8 to 32), `AIMEAT_IP_PRECISION_V6` (16 to 128) | `aimeat/src/utils/ip-precision.ts` |
| Consent audit | 365 days | `AIMEAT_CONSENT_AUDIT_RETENTION_DAYS` (1 to 3650) | `aimeat/src/config/data-access.ts` |
| Classification audit | 365 days, or none (keep all) | the classification policy's audit retention | `aimeat/src/services/core-jobs.ts` |
| Account events | the newest 100 per account in the live window, of which one app's own events hold at most a fifth; older ones are archived, not deleted | `AIMEAT_ACCOUNT_EVENT_WINDOW` | `aimeat/src/services/account/events.ts` |
| Usage rows (trail, AI usage, operator actions) | 90 days in the report tables, then moved to the archive. No scheduled job deletes them; an operator deletes archived rows before a chosen date with `POST /v1/admin/usage/archive/prune`. Hourly figures are kept 30 days | `AIMEAT_USAGE_HOT_DAYS`, `AIMEAT_USAGE_HOUR_ROLLUP_DAYS` | `aimeat/.env.example`, `aimeat/src/services/config/schema-runtime.ts`, `aimeat/src/routes/admin/usage.ts` |
| AI job logs | 30 days | `AIMEAT_AI_JOB_LOG_RETENTION_DAYS` | `aimeat/.env.example` |
| Workflow and action run log | 30 days | `AIMEAT_EXECUTION_LOG_RETENTION_DAYS` | `aimeat/src/config/data-access.ts` |
| Decision records | 365 days | `AIMEAT_DECIDE_RETENTION_DAYS` | `aimeat/.env.example` |
| Publish history of connections (posts, videos, calendar events an AI sent) | 365 days after a finished entry's last change; one still held or queued stays | `AIMEAT_CONNECT_PUBLISH_HISTORY_RETENTION_DAYS` (30 to 3650) | `aimeat/src/services/connections/publish-prune.ts` |
| App audit log | keep all, older entries archived per year | `AIMEAT_APP_AUDIT_KEEP` (0 keeps all) | `aimeat/.env.example` |
| Kept compliance reports | stored as records with their version history; the monthly job prunes nothing | none found | `aimeat/src/services/compliance/monthly-job.ts` |
| Organism decision log (an organism is a shared group space) | the newest 500 entries per organism. An older entry is copied to the organism's archive (one record per month and per writer) before it leaves the log, and stays there 72 months; an older month is deleted at the organism's next trim | `AIMEAT_ORGANISM_DECISION_LOG_CAP` (0 keeps all in the log), `AIMEAT_ORGANISM_DECISION_ARCHIVE_MONTHS` (0 keeps every month) | `aimeat/src/services/organism/gate.ts`, `aimeat/src/services/organism/decision-archive.ts` |
| Approvals export (the ZIP file) | 7 days after it is ready, then the hourly sweep removes it; an account holds one per reach, and a new one replaces it | `AIMEAT_EXPORT_KEEP_DAYS` (the data export's setting) | `aimeat/src/services/owner-export/runner.ts`, `aimeat/src/services/approvals-export/ops.ts` |
| Signed record of an approvals export's checksum | kept; no job deletes it. About 9 kB per export, with no account or organism named in it | none | `aimeat/src/services/attestation.ts`, `aimeat/src/services/approvals-export/build.ts` |

Records in the database are in every database backup, so the backup retention in [11 Backup and recovery](11-backup-recovery.md) extends these periods.

## The process log

- **Logger:** Winston with one console transport (`aimeat/src/utils/logger.ts`).
- **Format:** JSON, one object per line, when `NODE_ENV=production`. Otherwise coloured text. The Docker image sets `NODE_ENV=production` (`aimeat/Dockerfile`); the shipped systemd unit does not (`aimeat/deploy/aimeat.service`), so add it there before shipping the log to a SIEM.
- **Level:** `AIMEAT_LOG_LEVEL` (default `info`) for the first lines; then `node.log_level` from the admin Config tab, changeable without a restart (`aimeat/src/utils/logger.ts`). Run `info` or `warn` in production ([Deployment checklist](../security/deployment-checklist.md)).
- **Masking:** a field whose name is a credential's (any case, any depth, including `Authorization` and `client_secret`) is masked, and key-shaped text inside every string, a stack included, is replaced (`aimeat/src/utils/logger.ts`).
- **Context:** each line written during a request contains `requestId` and the caller's identity (`gaii`), so a line can be joined to the trail and to the error the caller saw.

## Export to a SIEM

The node pushes its security events to your SIEM as they happen, as syslog lines (RFC 5424 over UDP or TCP, facility 13 log audit) to `AIMEAT_SIEM_SYSLOG`, as OTLP log records (JSON over HTTP) to `AIMEAT_SIEM_OTLP_URL`, and as a JSON batch a second to an HTTPS webhook `AIMEAT_SIEM_WEBHOOK_URL`, signed with HMAC-SHA256 under `AIMEAT_SIEM_WEBHOOK_SECRET` when one is set. Each is off while empty, and each can be changed on the admin Config page without a restart (`aimeat/src/services/node-admin/siem-export.ts`). `AIMEAT_SIEM_FORMAT` picks the shape of each event: the node's own JSON (default), OCSF 1.9.0, Elastic Common Schema 9.4.0, or a CEF line, which Microsoft Sentinel reads through the Azure Monitor Agent (`aimeat/src/services/node-admin/siem-formats.ts`). An event contains names, codes, routes and ids, never a record's content and never a credential (a refusal contains the same truncated digest as the refusal log). A collector that is down never slows or refuses a request: the events are dropped and the process log warns once; with the usage watch on, a failed transport is also recorded as a finding. A Wazuh decoder and rules for the syslog stream, tested on Wazuh 4.14.8, and the Sentinel fields are in [SIEM and Wazuh](../operations/siem-wazuh.md).

| Kind (`AIMEAT_SIEM_EVENTS`) | Trigger | Default |
|---|---|---|
| `refusal` | 401 and 403 the node answered, and a wrong reset code: the refusal log line | on |
| `operator` | operator act on the node (a setting changed) or in a person's account (data read, deleted, exported) | on |
| `incident` | security incident opened (category, code, actor, whether evidence was kept) | on |
| `team` | a team's approval gate holding an AI's delete, send or payment, and a lead's decision | on |
| `agent` | an agent created, approved, its permissions changed, stopped, started or deleted, whatever code path wrote it: the agent's identifier, its account, who did it, the permission words (cut at 40, with the full count), the mode and the AI program's name; never a description, key, webhook address or anything the agent stored | on |
| `stop` | agents stopped or started on a reach wider than one agent (an account, a shared place, the node), a dry run and a drill: the act, the reach, who, the place, how many agents and the incident that reports it | on |
| `finding` | a finding of the usage watch recorded, and the operator's correction, confirmation or dismissal of one: the rule, class, severity, caller, account, source network, reason and the ATT&CK, ATLAS and OWASP LLM ids; never an evidence line. Only while the watch's part `export` runs | on |
| `trail` | MCP tool call and authenticated REST change (who, what, outcome) | off: name it to send it |
| `gateway` | call the node passed on to an attached MCP server, and call it stopped (who, the server's short name and the tool, the outcome and its code, the classification label and rule ids when a rule matched) | off: name it to send it |

Other sources to collect from:

| Source | Collection method | Notes |
|---|---|---|
| Process log | journald forwarding or the container log driver | Set `NODE_ENV=production` first so lines are JSON |
| Refusal log | a file shipper tailing `AIMEAT_AUTH_LOG_PATH` | JSON lines; rotates by rename, so the shipper must follow renames |
| Metrics | Prometheus scrape of `GET /v1/metrics` with an operator token (`AIMEAT_METRICS_ENABLED=true`) | [observability guide](../../aimeat/docs/observability-guide.md) |
| Statistics | `GET /v1/stats` JSON | `AIMEAT_STATS_ACCESS=operator` |
| Operator and usage trail | poll `GET /v1/admin/usage/calls` with an operator token | The history. As they happen, operator acts go out as the `operator` kind above, and the trail as the `trail` kind when it is named |
| Refusals | poll `GET /v1/admin/auth-refusals` | Same data as the file |
| Usage watch findings as threat intelligence | a TAXII 2.1 client pointed at `GET /v1/admin/usage-watch/taxii2` with an operator token, or `GET /v1/admin/usage-watch/stix` for one STIX 2.1 bundle | Read-only; confirmed findings by default; only the network (cut to the node's precision) and its ATT&CK techniques, never an account or evidence (`aimeat/src/services/usage-watch/stix.ts`) |
| One finding for an investigation | `GET /v1/admin/usage-watch/findings/:id/bundle` | The finding, its steps and its timeline as one JSON document; the node signs its SHA-256 with Ed25519 and ML-DSA-65, checked at `GET /v1/attestations/:id` (`aimeat/src/services/usage-watch/bundle.ts`) |
| Lifecycle hooks | `aimeat_admin_hook_set` binds a published action's webhook to one of twelve live moments: owner and agent registration (before and after), agent rekey, work request, work delivery, settlement, board post, federation peer request, a question sent to a helper, and a question solved or expired. `owner_recovery` is still listed, but nothing fires it | These are lifecycle moments, not security events. A `pre_` hook is a gate: if its address stops answering it refuses everything it guards (`aimeat/src/services/hooks.ts`). If its bound action is missing (unpublished or without an address), it lets the event through by default, or refuses it when its `when_missing` is `refuse`, and every operator gets one notification per hook and action a day (`aimeat/src/services/hooks/when-missing.ts`) |

## Health and metrics endpoints

| Endpoint | Use | Note | Source |
|---|---|---|---|
| `GET /v1/health/live` | liveness | 200 while the process runs; no storage read | [Production deployment](../operations/production-deployment.md#health-checks), `aimeat/src/routes/health.ts` |
| `GET /v1/health/ready` | readiness | 503 `NOT_READY` while booting, while draining after a stop signal, and when one storage read fails or takes over 2 s | [Production deployment](../operations/production-deployment.md#health-checks), `aimeat/src/routes/health.ts` |
| `GET /v1/health` | the node's state for a person or a monitor | answers 200 also when `status` is `degraded`: read `status` and `subsystems.storage.healthy` | [Production deployment](../operations/production-deployment.md#health-checks), `aimeat/src/routes/health.ts` |
| `GET /v1/build` | which version and commit run, and since when | never cached | [Production deployment](../operations/production-deployment.md#health-checks) |
| `GET /v1/metrics` | Prometheus text format: HTTP requests and duration, tunnels, mailbox, the counters aimeat_auth_failures_total, aimeat_rate_limit_hits_total and aimeat_scope_denials_total, Node.js process metrics | off by default | `aimeat/src/services/prometheus.ts`, [observability guide](../../aimeat/docs/observability-guide.md) |
| `GET /v1/stats` | JSON snapshot with daily history | `public` by default in code | [observability guide](../../aimeat/docs/observability-guide.md) |

## What to alert on

| Event | Signal | Suggested trigger |
|---|---|---|
| Node down or degraded | `/v1/health` `status` | any `degraded` or no answer for 2 checks |
| Unexpected version | `/v1/build` commit | differs from the approved release |
| Credential guessing | metric aimeat_auth_failures_total, tarpit warning line, refusal log grouped by source | the thresholds in the [observability guide](../../aimeat/docs/observability-guide.md) (warning above 10 per hour, critical above 50) |
| One dead token retried, or many tokens tried | refusal log credential digest | many lines with one digest, or many digests from one source |
| Rate limiting | metric aimeat_rate_limit_hits_total | warning above 20 per hour ([observability guide](../../aimeat/docs/observability-guide.md)) |
| Scope denials | metric aimeat_scope_denials_total | sudden rise: an agent tries what it was not granted |
| Startup posture | `SECURITY:` lines in the start log (`aimeat/src/config/posture.ts`) | any, on every start |
| Internal faults | `[mcp-fault]` and `[500]` in the process log | any rise |
| Operator access to a person's data | operator usage rows, `memory_accessed_by_operator` account events | every occurrence, reviewed |
| Two-step sign-in reset by an operator | `two_factor_reset_by_operator` account event | every occurrence |
| Reused refresh token | `session_token_reused` account event | every occurrence: possible stolen session |
| Security incident opened | admin Security page open count | any |
| Agents stopped, or a drill | SIEM kind `stop`; an open incident of type `agent_misuse` | every occurrence outside an agreed drill |
| An agent given more permissions | SIEM kind `agent`, event `permissions_changed` | a word outside the wildcard, or an operator word |
| Attacking or harmful use | SIEM kind `finding` with `act` new; the admin Security page | class `attack` or `malicious` at severity high or critical; a harmless finding (a person's own automation) never |
| The monitoring itself touched | SIEM kind `finding` of kind 12: the watch, the refusal log or the export switched off, its rules changed, an incident deleted, or the export no longer reaching its receiver (`uw-export-broken`) | every occurrence |
| Federation peer offline or relay refused | federation heartbeat log lines | per [Federation](../operations/federation.md) |
| Failing hook gate | `failing` in `aimeat_admin_hooks` | any |
| Hook gate with a missing action | `missing` in `aimeat_admin_hooks`; the operator notification `hook_action_missing_pass` or `hook_action_missing_refuse` | any |

## Compliance reports and monthly snapshots

| Tool | Output | Source |
|---|---|---|
| `aimeat_compliance_report` | The live report: AI activity against the written record of what AI is used for, and the gaps; with `scope="node"` it also gives the records of processing, processors, transfers, data intermediation findings and anti-money-laundering findings (section 13: the obliged entities' declarations, the findings and what the server can show for each duty), with the list of shared data packages behind them (name, owner, audience, licence, readers in 30 days, freshness; a named recipient is counted, never named, and no row of data is in it); that scope needs `compliance:read` and an operator account. The default `scope="mine"` is the owner's own slice, which an agent reads with `wallet:read` | `aimeat/src/tool-catalog/definitions/compliance.ts` |
| `aimeat_compliance_snapshot` | Reports the node has kept: `monthly` (written on the first of each month by a scheduled job) or `manual`. A kept report never changes. Operator-only. Over REST, reading needs `compliance:read` and saving needs `compliance:write`. On the node MCP the tool is offered only to an agent that holds `compliance:write` | `aimeat/src/tool-catalog/definitions/compliance.ts`, `aimeat/src/services/core-jobs.ts` |
| `aimeat_exposure_report` | Per person, everything of theirs that someone else can read, and how to close it | `aimeat/src/tool-catalog/definitions/exposure.ts` |
| Approvals export: `aimeat_compliance_report` with `approvals_export` (the whole node), `aimeat_trail_list` with `export` (an account, or one organism) | One ZIP for an auditor that shows where a person approved or declined an agent's act: who, when, the verdict and under which rule or role, never the content of what was approved. It joins records the node already keeps: reviews of AI decisions, approvals decided in organisms, a team's approval gate, the organism decision log with its archive, answers to workflow questions and the approval acts of the trail. One CSV file per source, a summary as text and PDF in English, Finnish or Spanish, and `checksums.txt`. The node signs the SHA-256 of `checksums.txt` with its Ed25519 and ML-DSA-65 keys; `GET /v1/attestations/:id` answers that record and whether it verifies, to anyone who holds its id. Three reaches with separate rules: the account itself (its agent needs `memory:write` to start), an organism's owner or admin (`organism:write`; a plain member is refused), and the operator for the whole node, or narrowed to one organism with `organism_id` (`compliance:write` and an operator account; the columns `subject` and `reason` are empty in that reach). The download link is given to a person in person only, never to an agent. A start of the whole node's export goes out as an `operator` SIEM event | `aimeat/src/services/approvals-export/ops.ts`, `aimeat/src/services/approvals-export/sources.ts`, `aimeat/src/routes/owners/approvals-export.ts` |

The compliance register and records of processing are described in [Data classification](../data-classification.md); the regulatory mapping is in [14 Compliance mapping](14-compliance-mapping.md).

## Limits

- The SIEM export keeps no queue. An event that arrives while the collector is down, or while the TCP connection to it is being made, is dropped; syslog over UDP has no delivery confirmation; the OTLP export and the webhook each send at most 500 events per second from each process and drop the rest (`aimeat/src/services/node-admin/siem-export.ts`). The usage trail goes out only when `trail` is named in `AIMEAT_SIEM_EVENTS`.
- The usage watch counts in each process's memory: with several node processes behind one address, each judges the acts it served, so a threshold is reached per process. A finding that grows inside its window is sent to the SIEM once, when it is new. At most 300 findings are written per day; the rest are counted as dropped on the overview.
- The usage watch's steps (mark, slow, block one act, block a network for requests without a sign-in, stop an agent, limit an account to reading and exporting) hold only in live mode with the part `act` on; switching either off releases every hold at once, and the steps record stays. A step written in one process holds in the others within five seconds. The watch takes by itself only the steps named in `AIMEAT_USAGE_WATCH_AUTO_STEPS` (empty by default); limiting an account always waits for a person. No step deletes anything, holds an operator's account, or keeps a person from reading and exporting their own data, and the node's own loopback is never blocked or slowed: behind a reverse proxy, set `AIMEAT_TRUST_PROXY` so the watch sees the caller's address. Each step is in the steps record (`security.watch.steps`, ended steps kept 30 days), the operator's usage stream and the SIEM export (kind `finding`, act `step`); the person a step holds is told in a notification and their account feed, unless the operator holds the notice back for at most seven days.
- The shipped systemd unit does not set `NODE_ENV=production`, so the process log is not JSON under it until the operator adds the variable.
- The refusal log keeps one older generation after 5 MiB; under a long attack the oldest refusals are lost.
- The consent audit and the classification audit wait in memory for up to one second before they are written. A stop of the node (a deploy, SIGTERM) writes them first; a process that ends without stopping (a kill, a crash) loses at most that last second. A failed database write is tried again every 60 s.
- Rate limit hits are counters only; there is no per-hit log line that names the caller.
- Allowed reads of records are not audited by the consent audit. The classification audit records shows and uses only for labels with audit on, and only while classification is on (off by default).
- Every record listed is stored on the node itself, where an operator with host or database access can change it. Tamper resistance needs an export to a store outside the operator's reach: the SIEM export above, sent to a SIEM the node's operator does not administer.
- No scheduled job deletes usage rows, so watch their growth. The operator deletes archived rows before a chosen date with `POST /v1/admin/usage/archive/prune` (`aimeat/src/routes/admin/usage.ts`). When to do that is the organisation's decision.
- `/v1/health` answers 200 when degraded; a check that reads only the status code misses it. `/v1/health/ready` answers 503 instead, but it checks only that the process takes requests and reaches its database.
- No job was found that prunes kept compliance reports; they accumulate.
- One approvals export holds at most 10 000 rows (`AIMEAT_APPROVALS_EXPORT_MAX_ROWS`). A larger one keeps the newest rows, says so in its state and in its summary, and gives the time to ask the next export with; the reviewed AI decisions and the trail are also read back at most twenty times the row limit in raw records, and the export names a source that stopped there. These limits were set without measuring a production node.
- The approvals export proves that its files are the ones the node wrote. It does not prove that the records behind them were never changed: the decision log and its archive are records the organism's owners and admins can write, and an operator with database access can change any record. The approval records themselves (`organism-approvals.csv`, `team-approvals.csv`) are the authoritative rows.
- An account's own approvals export holds the organisms it belongs to now, and the trail's approval acts only as far back as the trail is kept (90 days in the report tables by default).
- A decision-log entry trimmed before this version was installed is gone; the archive starts with the first trim after the update.

## Open questions

- OPEN: Are human (non-AI) reads of Confidential content recorded anywhere the operator can export? (the maintainer)
- OPEN: How long does the account event archive keep entries, and does an account erasure remove them? (the maintainer)
