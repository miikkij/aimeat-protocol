/**
 * @file ai-providers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP tools for the owner's AI providers and routing (System 2 plan, V3):
 *   aimeat_ai_providers, aimeat_ai_provider_test, aimeat_ai_provider_model_set and aimeat_ai_routing_set.
 *
 *   They do no work of their own: aiProvidersView(), testProvider(), setProviderModel() and setRouting()
 *   are the functions GET /v1/ai/providers, POST /v1/ai/providers/:id/test,
 *   PUT /v1/ai/providers/:id/model and PUT /v1/ai/routing call (services/ai/provider-store.ts,
 *   provider-test.ts, provider-model.ts, routing.ts). There is deliberately no tool that sets a key or
 *   adds a provider: a key typed into a chat stays in that chat's history on a service the node does
 *   not control, so the owner sets it on the web page. A routing change or a provider's model change
 *   over MCP is a proposal first, whoever is connected.
 *
 *   aimeat_ai_provider_key_allow handles no key: it names the hosts the keys already saved may go to
 *   after a provider's address changed (confirmProviderKeyHosts, which PUT /v1/ai/providers/:id/key calls).
 *
 *   The AI roles live here too: aimeat_ai_roles and aimeat_ai_role_set call aiRolesView() and
 *   setRoles() (services/ai/roles-view.ts, roles.ts), the functions GET and PUT /v1/ai/roles call. A
 *   change to the roles or a binding of an app's role is a proposal the owner confirms, as the routing is.
 * @structure registerAiProviderTools(mcp, storage, config, getAgentGaii, caller)
 * @version-history
 *   2026-12-22 — aimeat_ai_provider_key_allow, for the owner's providers and the node's; an app reads that
 *     the owner's key is held and no agent's name (security review portion 31).
 *   2026-11-20 — aimeat_ai_provider_model_set: one capability's model of the owner's own provider,
 *     propose-then-confirm (services/ai/provider-model.ts).
 *   2026-11-07 — aimeat_ai_routing_set passes the operator's model lock, so an agent's own model is refused while it holds.
 *   2026-11-04 — The payer is the session principal's caller facts (`principalCaller(gaii).payer`), the
 *     answer aiPayerOf gave (codebase analysis 2026-11-03, item B1).
 *   2026-10-31 — aimeat_ai_routing_set's read carries openrouter_region, as GET /v1/ai/routing does.
 *   2026-10-25 — aimeat_ai_routing_set's read carries free_model, as GET /v1/ai/routing does (secaudit2026oct22 follow-up).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.1.0 — 2026-09-28 — aimeat_ai_roles and aimeat_ai_role_set (AI roles).
 *   v1.0.0 — 2026-09-28 — Initial (System 2 plan, V3).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { toolError } from './tool-error.js';
import { principalCaller, type CallerContext } from '../services/caller-context.js';
import { AiCompletionError } from '../services/ai-record/errors.js';
import { aiProvidersView, confirmProviderKeyHosts, knownProviderIds } from '../services/ai/provider-store.js';
import { testProvider } from '../services/ai/provider-test.js';
import { setRouting } from '../services/ai/routing.js';
import { setProviderModel } from '../services/ai/provider-model.js';
import { modelsLocked } from '../services/ai/node-model-rules.js';
import { setRoles } from '../services/ai/roles.js';
import { aiRolesView, knownRoleProviders } from '../services/ai/roles-view.js';
import type { AiCapability } from '../services/ai-record/types.js';
import { aiCallerOfPrincipal } from '../services/ai/caller-context.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

export function registerAiProviderTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  /** The session's caller: `kind` says whether an app asks, which the principal's GAII alone does not. */
  caller: () => CallerContext,
): void {
  const isApp = (): boolean => ['app', 'ecosystem'].includes(caller().kind);
  const text = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const refusal = (e: unknown) => {
    if (e instanceof AiCompletionError) return toolError(e.code, e.message);
    throw e;
  };

  mcp.registerTool('aimeat_ai_providers', { description: descriptionFor('aimeat_ai_providers'), inputSchema: zodShapeFor('aimeat_ai_providers'), annotations: annotationsFor('aimeat_ai_providers') }, async () => {
    const { payer, agent } = principalCaller(getAgentGaii()).payer;
    try { return text(await aiProvidersView(storage, config, payer, agent, { forApp: isApp() })); } catch (e) { return refusal(e); }
  });

  mcp.registerTool(
    'aimeat_ai_provider_key_allow',
    {
        description: descriptionFor('aimeat_ai_provider_key_allow'),
        inputSchema: zodShapeFor('aimeat_ai_provider_key_allow'),
        annotations: annotationsFor('aimeat_ai_provider_key_allow'),
    },
    async ({ provider, hosts }) => {
      // The owner and their own agents, as PUT /v1/ai/providers/:id/key answers: an app cannot widen
      // where the owner's keys go.
      const principal = getAgentGaii();
      const { payer } = principalCaller(principal).payer;
      const { kind } = caller();
      if (kind !== 'owner' && kind !== 'agent') return toolError('ACCESS_DENIED', 'This is for the account holder and their own agents.');
      try {
        return text({ confirmed: await confirmProviderKeyHosts(storage, payer, provider, hosts, kind === 'agent' ? { by: principal } : {}, config) });
      } catch (e) { return refusal(e); }
    },
  );

  mcp.registerTool(
    'aimeat_ai_provider_test',
    {
        description: descriptionFor('aimeat_ai_provider_test'),
        inputSchema: zodShapeFor('aimeat_ai_provider_test'),
        annotations: annotationsFor('aimeat_ai_provider_test'),
    },
    async ({ provider, capability, accept_cost }) => {
      const { payer, agent } = principalCaller(getAgentGaii()).payer;
      try {
        return text(await testProvider(storage, config, payer, {
          provider, ...(capability ? { capability: capability as AiCapability } : {}), acceptCost: accept_cost === true,
          ...(agent ? { agent } : {}), caller: aiCallerOfPrincipal(getAgentGaii()).caller,
        }));
      } catch (e) { return refusal(e); }
    },
  );

  mcp.registerTool(
    'aimeat_ai_routing_set',
    {
        description: descriptionFor('aimeat_ai_routing_set'),
        inputSchema: zodShapeFor('aimeat_ai_routing_set'),
        annotations: annotationsFor('aimeat_ai_routing_set'),
    },
    async ({ routing, confirm_token }) => {
      const principal = getAgentGaii();
      const { payer, agent } = principalCaller(principal).payer;
      try {
        if (!routing) {
          const v = await aiProvidersView(storage, config, payer, agent);
          return text({ mode: 'current', routing: v.routing, free_model: v.free_model, openrouter_region: v.openrouter_region, providers: v.providers.map(p => ({ id: p.id, type: p.type, capabilities: p.capabilities })) });
        }
        return text(await setRouting(storage, payer, routing, await knownProviderIds(storage, config, payer), {
          kind: 'agent', principal, ...(confirm_token ? { confirmToken: confirm_token } : {}),
        }, { modelsLocked: modelsLocked(config) }));
      } catch (e) { return refusal(e); }
    },
  );

  mcp.registerTool(
    'aimeat_ai_provider_model_set',
    {
        description: descriptionFor('aimeat_ai_provider_model_set'),
        inputSchema: zodShapeFor('aimeat_ai_provider_model_set'),
        annotations: annotationsFor('aimeat_ai_provider_model_set'),
    },
    async ({ provider, capability, model, confirm_token }) => {
      // Over MCP a change is a proposal first, whoever is connected, as for the routing above.
      const principal = getAgentGaii();
      const { payer } = principalCaller(principal).payer;
      try {
        return text(await setProviderModel(storage, config, payer, { provider, capability, model }, {
          kind: 'agent', principal, ...(confirm_token ? { confirmToken: confirm_token } : {}),
        }));
      } catch (e) { return refusal(e); }
    },
  );

  // ── AI roles (services/ai/roles.ts): the functions GET and PUT /v1/ai/roles call ──
  mcp.registerTool('aimeat_ai_roles', { description: descriptionFor('aimeat_ai_roles'), inputSchema: zodShapeFor('aimeat_ai_roles'), annotations: annotationsFor('aimeat_ai_roles') }, async () => {
    const { payer } = principalCaller(getAgentGaii()).payer;
    try { return text(await aiRolesView(storage, config, payer)); } catch (e) { return refusal(e); }
  });

  mcp.registerTool(
    'aimeat_ai_role_set',
    {
        description: descriptionFor('aimeat_ai_role_set'),
        inputSchema: zodShapeFor('aimeat_ai_role_set'),
        annotations: annotationsFor('aimeat_ai_role_set'),
    },
    async ({ roles, bindings, confirm_token }) => {
      // Over MCP a change is a proposal first, whoever is connected, as for the routing above.
      const principal = getAgentGaii();
      const { payer } = principalCaller(principal).payer;
      // One shape, the one PUT /v1/ai/roles reads: { roles?, bindings? }.
      const input = { ...(roles !== undefined ? { roles } : {}), ...(bindings !== undefined ? { bindings } : {}) };
      try {
        return text(await setRoles(storage, payer, input, await knownRoleProviders(storage, config, payer), {
          kind: 'agent', principal, ...(confirm_token ? { confirmToken: confirm_token } : {}),
        }));
      } catch (e) { return refusal(e); }
    },
  );
}
