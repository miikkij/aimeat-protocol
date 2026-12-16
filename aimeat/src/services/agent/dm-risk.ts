/**
 * @file src/services/agent/dm-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk read of direct messages handed to an AI (services/content/risk-read.ts),
 *   in one place. Every path that gives an agent or an app the words of a direct message asks it: the
 *   agent's own inbox and thread on REST (GET /v1/messages/agent-inbox, /agent-thread) and MCP
 *   (aimeat_dm_inbox, aimeat_dm_thread), and the connector's `dm.inbound` push
 *   (services/connect-tunnel/dm-reach.ts). The inbox read with its marks was written twice, on the route
 *   and in the tool, and the push read none (security review portion 21, F-e0e3ec6959, remark 4).
 *
 *   Each surface applies the marks to its own answer shape with withRisk and DM_CONTENT_FIELDS: a
 *   marked message carries `content_risk`, and a message held from AI readers has its words left out.
 * @structure DM_CONTENT_FIELDS · dmRiskFor(deps, reader, messages) · readAgentDmInboxForReader(deps, reader, agentGaii, opts)
 * @usage
 *   const { messages, total, agentStopped, risk } = await readAgentDmInboxForReader({ storage, config }, caller, agentGaii, { page, perPage });
 *   messages.map((m, i) => withRisk(m, risk.items[i] ?? null, DM_CONTENT_FIELDS));
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (F-e0e3ec6959, remark 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { riskForRead, messageRiskItems, type RiskReader, type ReadRisk } from '../content/risk-read.js';
import { readAgentDmInbox, type DmPage, type DmPageOpts } from './dm-reads.js';

/** The fields of a direct message that carry its words, emptied when the message is held from the reader. */
export const DM_CONTENT_FIELDS = ['subject', 'body', 'attachments', 'interactive'] as const;

/** The content risk marks of these direct messages for one reader: one entry per message in order, and the answer's warning line. */
export async function dmRiskFor(
  deps: { storage: Storage; config: AimeatConfig }, reader: RiskReader,
  messages: Parameters<typeof messageRiskItems>[0],
): Promise<ReadRisk> {
  return riskForRead(deps, reader, messageRiskItems(messages));
}

/** The agent's own DM inbox (dm-reads.ts readAgentDmInbox) with the content risk marks for its reader. */
export async function readAgentDmInboxForReader(
  deps: { storage: Storage; config: AimeatConfig }, reader: RiskReader, agentGaii: string, opts?: DmPageOpts,
): Promise<DmPage & { agentStopped?: boolean; risk: ReadRisk }> {
  const page = await readAgentDmInbox(deps.storage, agentGaii, opts);
  return { ...page, risk: await dmRiskFor(deps, reader, page.messages) };
}
