/**
 * @file src/services/skill-bundle/current.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The skill bundle an agent would download now: its context (the system, owner and
 *   agent rules, capabilities, webhook) and the runtime adapter, built the same way for the download,
 *   the version check and the update notice. Extracted from routes/agent-skill-bundle.ts unchanged.
 * @structure ADAPTERS · adapterFor(runtime, platform) · bundleContextFor(config, storage, name, gaii)
 *   · currentBundle(config, storage, name, gaii, runtime)
 * @version-history
 *   2026-12-23 -- The owner's rules end with the learned rules they approved (services/learned-rules/).
 *   v1.0.0 -- 2026-12-03 -- Extracted from routes/agent-skill-bundle.ts for the update notice
 *     (services/skill-bundle/notify.ts), which needs the same version the download serves.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { generateBundle } from './generator.js';
import { HermesAdapter } from './hermes-adapter.js';
import { GenericAdapter } from './generic-adapter.js';
import { learnedRuleDirectives } from '../learned-rules/index-line.js';
import type { RuntimeAdapter, BundleContext, BundleContent } from './types.js';

export const ADAPTERS: Record<string, RuntimeAdapter> = {
  hermes: new HermesAdapter(),
  generic: new GenericAdapter(),
};

/** The adapter for a runtime asked for, else the agent's platform, else the generic one. */
export function adapterFor(runtime: string | undefined, platform: string | undefined): RuntimeAdapter {
  const name = runtime?.toLowerCase() || platform?.toLowerCase() || 'generic';
  return ADAPTERS[name] ?? ADAPTERS.generic;
}

/** What the bundle is built from for one agent. */
export async function bundleContextFor(
  config: AimeatConfig, storage: Storage, agentName: string, agentGaii: string,
): Promise<BundleContext> {
  const agent = await storage.getAgent(agentGaii);

  const ownerName = localAccountName(agentGaii);
  const ownerGhii = `${ownerName}@${config.nodeId}`;

  const systemRules = (config.agentSystemPrinciples ?? []).map((text, idx) => ({
    id: `system-${idx + 1}`,
    description: text,
    source: 'system',
  }));
  const ownerDefaults = await storage.getOwnerAgentDefaults(ownerGhii);
  const learned = await learnedRuleDirectives(storage, ownerGhii, agentGaii);
  const ownerRules = [...(ownerDefaults?.rules ?? []), ...learned].map(r => ({ ...r, source: 'owner' }));
  const agentDirectives = await storage.getAgentDirectives(agentGaii);
  const agentRules = (agentDirectives?.rules ?? []).map(r => ({ ...r, source: 'agent' }));

  return {
    agentName,
    agentGaii,
    nodeId: config.nodeId,
    nodeUrl: config.baseUrl,
    directives: {
      purpose: agentDirectives?.purpose,
      rules: [...systemRules, ...ownerRules, ...agentRules],
      memoryAreas: agentDirectives?.memoryAreas?.map(a => a.keyPrefix),
      resources: agentDirectives?.resources?.map(r => ({ key: r.reference, description: r.description })),
    },
    capabilities: {
      technical: agent?.technicalCapabilities?.map(c => c.name),
      domain: agent?.domainCapabilities,
    },
    webhookUrl: agent?.webhookUrl,
  };
}

/** The bundle this agent downloads now, for the runtime asked for (else its platform). */
export async function currentBundle(
  config: AimeatConfig, storage: Storage, agentName: string, agentGaii: string, runtime?: string,
): Promise<BundleContent> {
  const agent = await storage.getAgent(agentGaii);
  const ctx = await bundleContextFor(config, storage, agentName, agentGaii);
  return generateBundle(ctx, adapterFor(runtime, agent?.platform));
}
