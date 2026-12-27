/**
 * @file src/services/skill-bundle/notify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tell an agent that its skill bundle has a version to install. The notice is one
 *   inbound message in the agent's own message log, written through sendAgentMessage, so it reaches
 *   the agent the way every message from its owner does: the message.inbound webhook when the agent
 *   has one, the MCP resource update for a connected session, and the inbox an agent reads at the
 *   start of its work. The message says which version, where to download it and how to check it;
 *   the bundle itself is built on each download, so nothing is regenerated here.
 * @structure SkillBundleNotice · notifySkillBundleUpdate(deps, input)
 * @usage
 *   const r = await notifySkillBundleUpdate({ config, storage, webhooks, emitResourceUpdated },
 *     { agentName, agentGaii, senderGaii: ownerGhii, pipeline: 'rest.skill_bundle_update' });
 * @version-history
 *   v1.0.1 -- 2026-12-21 -- The refusal passes on 409 too: a message to a connector's anchor is
 *     AGENT_IS_ANCHOR (services/agent-record/anchor.ts).
 *   v1.0.0 -- 2026-12-03 -- Initial: the Agents > Integration "Update" button called POST
 *     /v1/agents/:name/skill-bundle/update, which did not exist, and the operator's notify route
 *     answered "notified" without telling anyone.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { sendAgentMessage, type AgentMessageSendDeps } from '../agent/message-send.js';
import { currentBundle } from './current.js';

export interface SkillBundleNotice {
  ok: true;
  version: string;
  runtime: string;
  messageId: string;
  /** True when the agent has a working webhook, so the message also went out as message.inbound. */
  webhook: boolean;
}

export type SkillBundleNoticeResult =
  | SkillBundleNotice
  | { ok: false; status: 400 | 403 | 404 | 409; code: string; message: string };

/**
 * Write the update notice into the agent's message log. The caller has checked that the sender may
 * write to this agent (its owner in person, or the operator for an agent on the node).
 */
export async function notifySkillBundleUpdate(
  deps: AgentMessageSendDeps & { config: AimeatConfig; storage: Storage },
  input: { agentName: string; agentGaii: string; senderGaii: string; pipeline: string; runtime?: string },
): Promise<SkillBundleNoticeResult> {
  const { config, storage } = deps;
  const agent = await storage.getAgent(input.agentGaii);
  if (!agent) return { ok: false, status: 404, code: 'AGENT_NOT_FOUND', message: `Agent '${input.agentName}' not found.` };

  const bundle = await currentBundle(config, storage, input.agentName, input.agentGaii, input.runtime);
  const { version, runtime } = bundle.metadata;
  const name = encodeURIComponent(input.agentName);
  const base = `${config.baseUrl.replace(/\/$/, '')}/v1/agents/${name}/skill-bundle`;
  const content = [
    `Your AIMEAT skill bundle has a version to install: ${version} (runtime ${runtime}).`,
    `Download it with GET ${base}?runtime=${encodeURIComponent(runtime)} using your own token, and replace the copy you have installed with the files in the ZIP.`,
    `To check which version is current at any time: GET ${base}/version. Where you report your installed skills, give this version as the bundle version.`,
  ].join(' ');

  const sent = await sendAgentMessage(deps, {
    agentGaii: input.agentGaii,
    senderGaii: input.senderGaii,
    body: { direction: 'inbound', content },
    pipeline: input.pipeline,
  });
  if (!sent.ok) return { ok: false, status: sent.status, code: sent.code, message: sent.message };

  return {
    ok: true,
    version,
    runtime,
    messageId: sent.message.id,
    webhook: !!(agent.webhookUrl && agent.webhookEnabled && agent.webhookSecret),
  };
}
