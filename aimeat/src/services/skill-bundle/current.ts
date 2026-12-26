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
 *   2026-12-26 -- The Directives are the rules GET /directives answers (services/agent/directive-rules.ts): the
 *     workplace organism's and workspace's written rules and the AI-transparency rule are in the bundle, and its
 *     version changes when they change (security review portion 69, coherence C4).
 *   2026-12-23 -- The owner's rules end with the learned rules they approved (services/learned-rules/).
 *   v1.0.0 -- 2026-12-03 -- Extracted from routes/agent-skill-bundle.ts for the update notice
 *     (services/skill-bundle/notify.ts), which needs the same version the download serves.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { generateBundle } from './internal/generator.js';
import { HermesAdapter } from './internal/hermes-adapter.js';
import { GenericAdapter } from './internal/generic-adapter.js';
import { agentRuleLayers } from '../agent/directive-rules.js';
import type { RuntimeAdapter, BundleContext, BundleContent } from './internal/types.js';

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
  // The rules GET /v1/agents/:name/directives answers, workplace and transparency rule included, read
  // in one place (services/agent/directive-rules.ts; coherence C4). The agent asks for its own learned rules.
  const { merged, directives: agentDirectives } = await agentRuleLayers({ storage, config }, agentGaii, agentGaii);

  return {
    agentName,
    agentGaii,
    nodeId: config.nodeId,
    nodeUrl: config.baseUrl,
    directives: {
      purpose: agentDirectives?.purpose,
      rules: merged,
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
