# SIEM and Wazuh

This page is for the operator and the SOC that watch an AIMEAT node. It says how to send the node's security events to your SIEM, what one event looks like, and how to read them in Wazuh with a decoder and a few rules.

The exporter is `aimeat/src/services/node-admin/siem-export.ts`. What it sends and the settings are also listed on [10 Logging and monitoring](../it-adoption/10-logging-monitoring.md#export-to-a-siem).

## Turn it on

Set one or both targets, on the admin Config page (Security) or in the environment. Both take effect without a restart.

| Setting | Value | Example |
|---|---|---|
| `AIMEAT_SIEM_SYSLOG` (`security.siem_syslog`) | `udp://host:port` or `tcp://host:port` | `udp://10.0.0.5:514` |
| `AIMEAT_SIEM_OTLP_URL` (`security.siem_otlp_url`) | an OTLP/HTTP logs endpoint | `https://collector.example:4318/v1/logs` |
| `AIMEAT_SIEM_WEBHOOK_URL` (`security.siem_webhook_url`) | an HTTPS address; plain http only to `localhost` | `https://soc.example/aimeat` |
| `AIMEAT_SIEM_WEBHOOK_SECRET` (`security.siem_webhook_secret`) | signs each webhook batch; a secret, never shown again | |
| `AIMEAT_SIEM_EVENTS` (`security.siem_events`) | the kinds, comma-separated; empty is every kind but `trail` and `gateway` | `refusal,operator,incident,team,agent,stop,finding,gateway` |
| `AIMEAT_SIEM_FORMAT` (`security.siem_format`) | `aimeat` (default), `ocsf`, `ecs` or `cef` | `cef` |

Empty sends seven kinds: `refusal`, `operator`, `incident`, `team`, `agent`, `stop` and `finding`. A list sends only the kinds it names, so a list that leaves out `agent` or `finding` turns that kind off. To add `trail` or `gateway`, name the seven as well, as the example does.

Open the firewall from the node to the collector: UDP or TCP to the syslog port, HTTPS to the OTLP endpoint and the webhook. The OTLP endpoint and the webhook may be on your own network: the address you set is the one exception the node's outbound guard allows for it.

A transport that fails (a collector that refuses, a webhook that answers an error, a socket error) is recorded by the usage watch as a finding of the rule `uw-export-broken`, at most once in ten minutes per transport, when the watch is on. It shows on the Security page, and the finding goes out on the transports that still work.

Addresses are written with the precision of `security.ip_precision_v4` and `_v6` (by default the whole address). With 24 and 48, a refusal's `ip` and a finding's `source` are networks such as `198.51.100.0/24`.

## What one event looks like

Syslog, RFC 5424. The message is one JSON object with the whole event:

```
<108>1 2026-11-15T10:04:11.201Z node-1 aimeat - refusal - {"kind":"refusal","node":"aimeat-node-1","at":"2026-11-15T10:04:11.201Z","status":401,"code":"AUTH_REQUIRED","reason":"bad token","method":"GET","path":"/v1/memory","ip":"198.51.100.7","host":"node.example","ua":"curl/8","credential":"bearer-jwt","credential_digest":"3f9a1c2b"}
```

| Kind | Priority | Fields |
|---|---|---|
| `refusal` | `<108>` (log audit, warning) | `status`, `code`, `reason`, `method`, `path`, `ip`, `host`, `ua`, `credential`, `credential_digest`, `principal` when the credential parsed |
| `incident` | `<108>` | `id`, `type`, `code`, `actor`, `source`, `quarantined` |
| `operator` | `<109>` (log audit, notice) | `operator`, `actor`, `act` (such as `config.set`, `memory.read`), `account` when it was in a person's account, `key` or `subject` |
| `team` | `<109>` | `approval_id`, `organism_id`, `action` (`team:delete`, `team:send`, `team:pay`), `actor`, `status` (`pending`, `approved`, `rejected`), `decided_by`, `summary` |
| `trail` | `<134>` (local0, info) | `account`, `actor`, `actor_kind`, `surface`, `call`, `outcome`, `reason`, `counterparty`, `duration_ms` |
| `gateway` | `<109>` (log audit, notice) | `account`, `actor`, `actor_kind`, `call` (the attached MCP server's short name and the tool), `outcome`, `reason` (such as `CLASSIFIED`, `REGISTRY_ONLY`, `NOT_GRANTED`), `label` and `rules` when a classification rule matched, `unchecked` when the rules had no time left to read the call, `duration_ms` |
| `agent` | `<109>` (log audit, notice) | `event` (`created`, `approved`, `permissions_changed`, `stopped`, `started`, `deleted`), `agent`, `account`, `actor` when a request made the change. By event: `scopes`, `scopes_count`, `mode`, `run_mode`, `platform` and `registered_by` (created); `approved_by`, `scopes` and `scopes_count` (approved); `added`, `removed` and `scopes_count` (permissions_changed); `stopped_by` (stopped); `reason` `account_erased` when the account was erased (deleted) |
| `stop` | `<108>` (log audit, warning) | `act` (`stop`, `start`, `dry_run`, `drill`, `drill_end`), `reach` (`own`, `place`, `node`), `by`, `agents` (how many), `account` for the reach `own`, `organism` for the reach `place`, `minutes` for a drill, `incident` when an incident record reports it |
| `finding` | `<108>` (log audit, warning) | The usage watch's finding: `act` (`new`, `corrected`, `confirmed`, `dismissed`), `id`, `rule`, `finding_kind` (1 to 12), `title`, `class` (`attack`, `malicious`, `suspicious`, `harmless`), `severity` (`info` to `critical`), `mode` (`shadow`, `live`), `status`, `actor`, `actor_kind`, `account`, `source`, `reason`, `count`, `window_s`, `threshold`, `first_at`, `last_at`, `attack` (MITRE ATT&CK ids, comma-separated), `atlas`, `owasp_llm`, `appsensor`, `known` when a known harmless source matched, `own_automation`, `incident` when it was confirmed, `corrected_class`. Never an evidence line: ask for the finding by its `id` (`GET /v1/admin/usage-watch/findings/{id}` or the MCP tool `aimeat_admin_usage_watch`) |

A new finding is sent once. When it grows inside its window, it is not sent again; the operator's correction, confirmation and dismissal are sent with the same `id`.

A step of the usage watch goes out as a `finding` event with `act` `step`: `step_act` (`proposed`, `activated`, `lifted`, `declined`, `expired`, `review_requested`, `review_answered`), `step`, `step_kind` (`mark`, `slow`, `block_action`, `block_source`, `stop_agent`, `suspend`), `status`, `by`, `via` (`policy`, `operator`, `external`), the finding's `id` and `rule`, the target (`source`, `account`, `actor`, `target_act`) and `until`. Rule 100410 below raises it at level 5.

Over OTLP the same event is one log record: `severityText` WARN for a refusal, a stop and a finding, ERROR for an incident, INFO for the rest, the event as the body, and each field as an attribute `aimeat.<field>`. The resource has `service.name=aimeat` and `aimeat.node`.

TCP lines are newline-framed. Events that arrive while the TCP connection is being opened are dropped; the first event after a collector comes back opens it again.

The webhook receives a JSON batch at most once a second: `{"node": "...", "format": "aimeat", "events": [...]}`, each event in the chosen format (a CEF event is a string). With a secret set, the headers are `X-AIMEAT-Signature: sha256=<HMAC-SHA256 of the raw body under the secret>`, `X-AIMEAT-Event: security.events` and `X-AIMEAT-Delivery: <uuid>`, the same signature an agent's webhook gets. Check the signature on the raw body before you parse it.

## The formats

`security.siem_format` changes the message only; the syslog header and the OTLP attributes stay the same.

| Format | What the message is | Read by |
|---|---|---|
| `aimeat` | the JSON above | the Wazuh decoder and rules below |
| `ocsf` | OCSF 1.9.0. A finding is a Detection Finding (`class_uid` 2004) with `finding_info.analytic` (the rule) and `finding_info.attacks` (technique and sub-technique); an incident is an Incident Finding (2005); every other kind is an API Activity (6003). The node's own fields are in `unmapped`. | Amazon Security Lake, Splunk, any OCSF reader |
| `ecs` | Elastic Common Schema 9.4.0. A finding is an alert with `rule.*` and `threat.framework`, `threat.technique.id` and `threat.technique.subtechnique.id`; a refusal is `event.category: authentication`, `event.outcome: failure`. The node's own fields are under `aimeat.*`. | Elastic, OpenSearch |
| `cef` | one CEF line: `CEF:0\|AIMEAT\|AIMEAT node\|<version>\|<rule or kind:code>\|<name>\|<severity 0-10>\|<extension>`. A finding has `externalId`, `act`, `cnt`, `cs1` class, `cs2` ATT&CK ids, `cs3` mode, `cs4` status, `cs5` the ATLAS and OWASP LLM ids, and `cs6` the network | Microsoft Sentinel, ArcSight, QRadar |

A network the node shortened (`198.51.100.0/24`) is not one address, so it never goes into OCSF `src_endpoint.ip`, ECS `source.ip` or CEF `src`. It is in OCSF `unmapped.source`, ECS `source.address` and CEF `cs6`. A whole address fills those fields as well.

## Microsoft Sentinel

Sentinel reads CEF through the Azure Monitor Agent into the `CommonSecurityLog` table. Set `security.siem_format` to `cef`, point `security.siem_syslog` at the Linux forwarder that runs the agent (`udp://forwarder:514`), and in the data collection rule of the CEF via AMA connector collect the facility log audit (13) for the security kinds and local0 for the trail. The fields land as `DeviceVendor` AIMEAT, `DeviceEventClassID` the rule, `ExtID` the finding id, `DeviceCustomString2` the ATT&CK ids, `SourceIP` a whole address and `DeviceCustomString6` a network.

```kusto
CommonSecurityLog
| where DeviceVendor == "AIMEAT" and DeviceEventCategory == "finding"
| project TimeGenerated, Rule = DeviceEventClassID, Activity, LogSeverity, Class = DeviceCustomString1,
          Attack = DeviceCustomString2, Status = DeviceCustomString4, Network = DeviceCustomString6, FindingId = ExtID
```

## Wazuh

Point the node at the Wazuh manager's syslog port (`AIMEAT_SIEM_SYSLOG=udp://wazuh-manager:514`) and let the manager listen for the node's address in `ossec.conf`:

```xml
<remote>
  <connection>syslog</connection>
  <port>514</port>
  <protocol>udp</protocol>
  <allowed-ips>10.0.0.20/32</allowed-ips>
</remote>
```

Decoder, in `/var/ossec/etc/decoders/aimeat_decoders.xml`. Wazuh's pre-decoder does not split an RFC 5424 header (`<108>1 TIME HOST aimeat - KIND - `), so the decoder finds the app name and the kind in the line itself and hands the JSON after it to Wazuh's JSON decoder:

```xml
<decoder name="aimeat">
  <prematch>aimeat - \w+ - </prematch>
</decoder>

<decoder name="aimeat-json">
  <parent>aimeat</parent>
  <prematch offset="after_parent">^{</prematch>
  <plugin_decoder offset="after_parent">JSON_Decoder</plugin_decoder>
</decoder>
```

Tested on Wazuh 4.14.8 with `wazuh-logtest` on 2026-12-17. The decoder this page gave before that date, which looked for the program name, matches no line on 4.14.8.

Rules, in `/var/ossec/etc/rules/aimeat_rules.xml`. The ids are in the local range; change them to fit yours:

```xml
<group name="aimeat,">
  <rule id="100400" level="3">
    <decoded_as>aimeat</decoded_as>
    <description>AIMEAT: $(kind) event</description>
  </rule>

  <rule id="100401" level="5">
    <if_sid>100400</if_sid>
    <field name="kind">^refusal$</field>
    <description>AIMEAT: request refused ($(code)) on $(path) from $(ip)</description>
    <group>authentication_failed,</group>
  </rule>

  <rule id="100402" level="10" frequency="10" timeframe="300">
    <if_matched_sid>100401</if_matched_sid>
    <same_field>ip</same_field>
    <description>AIMEAT: many refusals from one address ($(ip))</description>
    <group>authentication_failures,</group>
  </rule>

  <rule id="100403" level="12">
    <if_sid>100400</if_sid>
    <field name="kind">^incident$</field>
    <description>AIMEAT: security incident $(type) ($(code)) by $(actor)</description>
  </rule>

  <rule id="100404" level="8">
    <if_sid>100400</if_sid>
    <field name="kind">^operator$</field>
    <field name="account">\S</field>
    <description>AIMEAT: operator $(operator) did $(act) in the account $(account)</description>
  </rule>

  <rule id="100405" level="6">
    <if_sid>100400</if_sid>
    <field name="kind">^team$</field>
    <description>AIMEAT: team approval $(action) $(status)</description>
  </rule>

  <rule id="100406" level="6">
    <if_sid>100400</if_sid>
    <field name="kind">^agent$</field>
    <description>AIMEAT: agent $(agent) $(event)</description>
  </rule>

  <rule id="100407" level="8">
    <if_sid>100406</if_sid>
    <field name="event">^permissions_changed$|^approved$</field>
    <description>AIMEAT: agent $(agent) permissions $(event)</description>
  </rule>

  <rule id="100408" level="10">
    <if_sid>100400</if_sid>
    <field name="kind">^stop$</field>
    <description>AIMEAT: agents $(act) on reach $(reach) by $(by), $(agents) agents</description>
  </rule>

  <!-- The usage watch's findings. A harmless or low finding and an operator's decision stay low, so
       a person's own automation and a known monitor never raise an alarm; a new finding of medium
       or more goes on to one rule for each of the twelve kinds of use, with its MITRE ATT&CK ids. Kinds 8 (text that steers an AI) and 10 (an agent beyond its permissions)
       have ids newer than Wazuh's MITRE database (ATT&CK v20 T1698, ATLAS AML.T0051.001 and
       AML.T0053) and carry them in data.attack and data.atlas only. -->
  <rule id="100410" level="5">
    <if_sid>100400</if_sid>
    <field name="kind">^finding$</field>
    <description>AIMEAT usage watch: $(title) ($(act), $(severity))</description>
    <group>aimeat_usage_watch,</group>
  </rule>

  <rule id="100411" level="4">
    <if_sid>100410</if_sid>
    <field name="class">^harmless$</field>
    <description>AIMEAT usage watch: harmless, $(title) ($(actor))</description>
  </rule>

  <rule id="100412" level="4">
    <if_sid>100410</if_sid>
    <field name="severity">^info$|^low$</field>
    <description>AIMEAT usage watch: low, $(title) from $(source)</description>
  </rule>

  <rule id="100413" level="3">
    <if_sid>100410</if_sid>
    <field name="act">^confirmed$|^dismissed$|^corrected$</field>
    <description>AIMEAT usage watch: finding $(id) $(act)</description>
  </rule>

  <!-- Wazuh tries the higher level of two sibling rules first, so the kind rules hang under this one,
       which lets through only a new finding that is not harmless and is at least medium. -->
  <rule id="100414" level="6">
    <if_sid>100410</if_sid>
    <field name="act">^new$</field>
    <field name="class" negate="yes">^harmless$</field>
    <field name="severity" negate="yes">^info$|^low$</field>
    <description>AIMEAT usage watch: $(title)</description>
  </rule>

  <rule id="100421" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^1$</field>
    <description>AIMEAT usage watch: credential attack, $(title) from $(source)</description>
    <mitre><id>T1110</id><id>T1078</id></mitre>
    <group>authentication_failures,</group>
  </rule>

  <rule id="100422" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^2$</field>
    <description>AIMEAT usage watch: accounts made in bulk from $(source)</description>
    <mitre><id>T1136</id><id>T1585</id></mitre>
  </rule>

  <rule id="100423" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^3$</field>
    <description>AIMEAT usage watch: probing other accounts' data, $(actor)</description>
    <mitre><id>T1087</id><id>T1530</id></mitre>
  </rule>

  <rule id="100424" level="8">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^4$</field>
    <description>AIMEAT usage watch: scanning from $(source)</description>
    <mitre><id>T1595</id></mitre>
  </rule>

  <rule id="100425" level="8">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^5$</field>
    <description>AIMEAT usage watch: resource use, $(title)</description>
    <mitre><id>T1499</id><id>T1496</id></mitre>
  </rule>

  <rule id="100426" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^6$</field>
    <description>AIMEAT usage watch: the node used against others, $(title) by $(account)</description>
    <mitre><id>T1566</id><id>T1608</id></mitre>
  </rule>

  <rule id="100427" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^7$</field>
    <description>AIMEAT usage watch: harmful app or page, $(title) by $(account)</description>
    <mitre><id>T1656</id><id>T1027</id></mitre>
  </rule>

  <rule id="100428" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^8$</field>
    <description>AIMEAT usage watch: text that steers another AI ($(attack), $(atlas)) by $(actor)</description>
  </rule>

  <rule id="100429" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^9$</field>
    <description>AIMEAT usage watch: payment abuse, $(title)</description>
    <mitre><id>T1657</id></mitre>
  </rule>

  <rule id="100430" level="8">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^10$</field>
    <description>AIMEAT usage watch: agent beyond its permissions ($(atlas)), $(actor)</description>
  </rule>

  <rule id="100431" level="10">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^11$</field>
    <description>AIMEAT usage watch: bulk read or export of shared data by $(actor)</description>
    <mitre><id>T1530</id><id>T1567</id></mitre>
  </rule>

  <rule id="100432" level="12">
    <if_sid>100414</if_sid>
    <field name="finding_kind">^12$</field>
    <description>AIMEAT usage watch: the watch, its log or the export touched, $(title)</description>
    <mitre><id>T1562</id><id>T1070</id></mitre>
  </rule>
</group>
```

These rules read the `aimeat` format. With `ocsf` or `ecs` the decoder still extracts the JSON, but these rules do not match: write your own on `class_uid` or `event.dataset`, or keep Wazuh on `aimeat`.

Restart the manager (`systemctl restart wazuh-manager`) and test a line with `/var/ossec/bin/wazuh-logtest`.

## What to alert on

The alert list on [10 Logging and monitoring](../it-adoption/10-logging-monitoring.md#what-to-alert-on) applies. With the events in the SIEM, three of its rows no longer need a poll: credential guessing (rule 100402), operator access to a person's data (100404), and a security incident opened (100403). Rule 100407 raises a change in an agent's permissions, and 100408 a stop of agents on a reach wider than one agent, a start after it, or a drill. Rules 100421 to 100432 raise a finding of the usage watch by its kind, with its ATT&CK ids in Wazuh's MITRE view; 100432 includes an export that stopped reaching its receiver.

## What it does not send

- Record content, file content, a message body, a setting's value, a credential. The `trail` names the call, not its arguments. The `gateway` kind names the server and the tool, never the server's address, the arguments, the answer or their digests.
- The process log. Collect it with journald forwarding or the container log driver, as before.
- Events from before the target was set: nothing is buffered across a restart, and a collector that is down loses what arrives meanwhile. The refusal log file (`AIMEAT_AUTH_LOG_PATH`) still keeps refusals on the node's own disk.
