/**
 * @file src/mcp/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools of an app on its own domain, on the node's MCP endpoint. They do not do the
 *   work: each calls the service function the REST route calls (services/app-domains/), so a chat and a
 *   screen read and change one record the same way. The scope words are applied where every tool is
 *   registered (TOOL_SCOPES, from tool-catalog/definitions/app-domains.ts); the operator test is the
 *   caller object's.
 * @structure registerAppDomainTools(mcp, storage, config, caller)
 * @usage import { registerAppDomainTools } from './app-domains.js';
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { actorOf } from '../services/internet-opening/opening-door.js';
import { addDomain, setDomains, removeDomain, checkOwnDomain } from '../services/app-domains/service.js';
import { decideDomain, suspendDomain, resumeDomain } from '../services/app-domains/operator.js';
import { appDomainsView, operatorDomainsView, domainToApi } from '../services/app-domains/view.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export function registerAppDomainTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const ctx = { storage, config };
  const reg = (name: string) => ({ description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) });
  const VISITOR = 'A session from another node has no app here.';

  mcp.registerTool('aimeat_app_domain_status', reg('aimeat_app_domain_status'), async ({ app }) => {
    const c = caller();
    if (c.visitor) return toolError('FORBIDDEN', VISITOR);
    const view = await appDomainsView(ctx, c.owner, String(app), await c.operator());
    return view ? text(view) : toolError('NOT_FOUND', 'App not found');
  });

  mcp.registerTool('aimeat_app_domain_add', reg('aimeat_app_domain_add'), async ({ app, domain, primary, reason, until }) => {
    const c = caller();
    if (c.visitor) return toolError('FORBIDDEN', VISITOR);
    const r = await addDomain(ctx, await actorOf(c), { filename: String(app), domain, primary, reason, until });
    if (!r.ok) return toolError(r.code, r.message);
    return text({ outcome: r.data.outcome, domain: domainToApi(config, r.data.domain) });
  });

  mcp.registerTool('aimeat_app_domain_check', reg('aimeat_app_domain_check'), async ({ app, domain }) => {
    const c = caller();
    if (c.visitor) return toolError('FORBIDDEN', VISITOR);
    const r = await checkOwnDomain(ctx, { ...(await actorOf(c)), operator: false }, domain);
    if (!r.ok) return toolError(r.code, r.message);
    if (r.data.filename !== String(app)) return toolError('NOT_FOUND', 'Address not found');
    return text({ domain: domainToApi(config, r.data) });
  });

  mcp.registerTool('aimeat_app_domain_set', reg('aimeat_app_domain_set'), async ({ app, primary, others }) => {
    const c = caller();
    if (c.visitor) return toolError('FORBIDDEN', VISITOR);
    const r = await setDomains(ctx, await actorOf(c), { filename: String(app), primary, others });
    if (!r.ok) return toolError(r.code, r.message);
    return text({ domains: r.data.map(d => domainToApi(config, d)) });
  });

  mcp.registerTool('aimeat_app_domain_remove', reg('aimeat_app_domain_remove'), async ({ app, domain }) => {
    const c = caller();
    if (c.visitor) return toolError('FORBIDDEN', VISITOR);
    const actor = { ...(await actorOf(c)), operator: false };
    const own = await checkFilename(actor.owner, String(app), domain);
    if (own) return own;
    const r = await removeDomain(ctx, actor, domain);
    if (!r.ok) return toolError(r.code, r.message);
    return text(r.data);
  });

  /** The address belongs to this app of this owner, or the tool answers not found. */
  async function checkFilename(owner: string, filename: string, domain: unknown) {
    const view = await appDomainsView(ctx, owner, filename, false);
    if (!view) return toolError('NOT_FOUND', 'App not found');
    const name = String(domain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/].*$/, '');
    return view.domains.some(d => d.domain === name || d.display === name) ? null : toolError('NOT_FOUND', 'Address not found');
  }

  mcp.registerTool('aimeat_admin_domains', reg('aimeat_admin_domains'), async ({ state }) => {
    if (!(await caller().operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
    return text(await operatorDomainsView(ctx, { state: typeof state === 'string' ? state : undefined }));
  });

  mcp.registerTool('aimeat_admin_domain_decide', reg('aimeat_admin_domain_decide'), async ({ domain, decision, note }) => {
    const c = caller();
    if (!(await c.operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
    const actor = { ...(await actorOf(c)), operator: true };
    if (decision === 'remove') {
      const r = await removeDomain(ctx, actor, domain);
      return r.ok ? text(r.data) : toolError(r.code, r.message);
    }
    const r = decision === 'suspend' ? await suspendDomain(ctx, actor, { domain, reason: note })
      : decision === 'resume' ? await resumeDomain(ctx, actor, { domain })
        : await decideDomain(ctx, actor, { domain, decision, note });
    if (!r.ok) return toolError(r.code, r.message);
    return text({ domain: domainToApi(config, r.data) });
  });
}
