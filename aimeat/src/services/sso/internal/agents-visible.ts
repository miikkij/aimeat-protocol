/**
 * @file src/services/sso/internal/agents-visible.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The block `agents_visible` of the Organisation sign-in read (services/sso/overview.ts):
 *   how the node's agents are visible to an organisation's security team, as one answer for the
 *   operator's page and for the operator's AI (aimeat_admin_sso_list).
 *
 *   TWO THINGS, EACH WITH ITS OWN SWITCH. The security events of the kind `agent`
 *   (services/agent/lifecycle-events.ts) go out with the other kinds of `security.siem_events`, and
 *   only when a syslog or OTLP target is named. The agent list (routes/scim/scim-agents.ts) is read with a
 *   connection's SCIM token while `sso.scim_agent_list` is on. The block says for each whether it
 *   works now, what the setting is and the value that switches it, so a page or an AI changes the
 *   setting through the ordinary settings write and computes nothing itself.
 *
 *   THE EXAMPLES ARE THE REAL SHAPES. The event line is the last line this process sent, or a line
 *   the exporter's own builder makes from invented names when none went out yet. The list entry is
 *   the node's first agent as the list gives it, which the operator may read anyway (the admin
 *   Agents page).
 * @structure AgentsVisible · buildAgentsVisible(config, storage, connections)
 * @usage const agents_visible = await buildAgentsVisible(config, storage, views);
 * @version-history
 *   v1.0.1 — 2026-12-06 — The agent list's service is imported from sso/scim-agents.ts, where it moved.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agentit-n-kyviin-tunnistuspalveluun-ja-siemiin).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { SsoConnectionView } from '../connections.js';
import { enabledKinds, siemHasTarget, type SiemKind } from '../../node-admin/siem-export.js';
import { AGENT_LIFECYCLE_EVENTS, agentEventsStatus, agentEventSample } from '../../agent/lifecycle-events.js';
import { AGENT_ENDPOINT, agentListLastRead, scimAgentExample } from '../scim-agents.js';
import { logger } from '../../../utils/logger.js';

export interface AgentsVisible {
  siem: {
    /** A syslog or OTLP target is named, so events can go out at all. */
    target_set: boolean;
    /** The kind `agent` is among the kinds sent. */
    kind_on: boolean;
    /** Events of the kind go out now: a target is named and the kind is on. */
    sending: boolean;
    /** The kinds sent now, in the exporter's order. */
    kinds: SiemKind[];
    kinds_setting: 'security.siem_events';
    target_settings: ['security.siem_syslog', 'security.siem_otlp_url'];
    /** The value to write to `security.siem_events` to switch the kind the other way, the other kinds kept. */
    switch_value: string;
    /** The events of the kind. */
    events: readonly string[];
    /** When this server process last sent one, which one, and how many since it started. */
    last_at: string | null;
    last_event: string | null;
    sent_since_start: number;
    /** One line as it goes out. `example_is_real` says whether it is the last line sent or a made one. */
    example_line: string;
    example_is_real: boolean;
  };
  scim: {
    /** `sso.scim_agent_list`. */
    on: boolean;
    setting: 'sso.scim_agent_list';
    /** `sso.enabled`: while off, the list answers nobody whatever its own setting says. */
    feature_on: boolean;
    /** The list answers a connection's token now: both settings are on. */
    answering: boolean;
    /** How many agents the list names: every agent of every account. */
    agents_total: number;
    /** One address per connection, and whether that connection has a SCIM token to read it with. */
    connections: Array<{ id: string; name: string; token_configured: boolean; url: string; last_read_at: string | null }>;
    /** One entry as the list gives it, or null when the node has no agent. */
    example_entry: unknown;
  };
}

/** The kinds joined as the setting takes them. */
const joined = (kinds: readonly SiemKind[]): string => kinds.join(',');

export async function buildAgentsVisible(
  config: AimeatConfig,
  storage: Storage,
  connections: readonly SsoConnectionView[],
): Promise<AgentsVisible> {
  const kinds = [...enabledKinds(config.siemEvents)];
  const kindOn = kinds.includes('agent');
  // Any target counts: one of the three settings, or an enabled one of the operator's list.
  const targetSet = siemHasTarget();
  const status = agentEventsStatus();

  let example: { entry: unknown; total: number } = { entry: null, total: 0 };
  try {
    const first = connections[0];
    const base = `/v1/scim/v2/${first?.id ?? 'connection-id'}`;
    example = await scimAgentExample({ storage, config }, first?.id ?? '', base);
  } catch (err) {
    // The page still says what the list is and how to switch it; only the example is missing.
    logger.warn('agents-visible: the example list entry could not be built', { error: String(err) });
  }

  return {
    siem: {
      target_set: targetSet,
      kind_on: kindOn,
      sending: targetSet && kindOn,
      kinds,
      kinds_setting: 'security.siem_events',
      target_settings: ['security.siem_syslog', 'security.siem_otlp_url'],
      switch_value: joined(kindOn ? kinds.filter(k => k !== 'agent') : [...kinds, 'agent']),
      events: AGENT_LIFECYCLE_EVENTS,
      last_at: status.last_at,
      last_event: status.last_event,
      sent_since_start: status.sent,
      example_line: status.last_line ?? agentEventSample(config.nodeId),
      example_is_real: status.last_line !== null,
    },
    scim: {
      on: !!config.ssoScimAgentList,
      setting: 'sso.scim_agent_list',
      feature_on: !!config.ssoEnabled,
      answering: !!config.ssoScimAgentList && !!config.ssoEnabled,
      agents_total: example.total,
      connections: connections.map(c => ({
        id: c.id,
        name: c.name,
        token_configured: c.scim_token_configured,
        url: `${c.sp.scim_base_url}${AGENT_ENDPOINT}`,
        last_read_at: agentListLastRead(c.id),
      })),
      example_entry: example.entry,
    },
  };
}
