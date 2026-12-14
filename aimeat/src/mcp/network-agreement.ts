/**
 * @file src/mcp/network-agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_network_agreement on the node MCP (federation phase 4, 4.4): the functions of
 *   services/federation/network/agreement-hub.ts that the routes of routes/federation-peer/agreements.ts
 *   call, behind the same decider test (agreementDecider, W10).
 * @structure registerNetworkAgreementTools(mcp, storage, config, caller)
 * @usage registerNetworkAgreementTools(mcp, storage, config, caller);
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { agreementDecider, approveAgreement, endAgreement, proposeAgreement, refuseAgreement } from '../services/federation/network/agreement-hub.js';
import { getAgreement, listAgreements } from '../services/federation/network/agreement.js';

type Out = { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string };
const DECIDER = { ok: false as const, code: 'NOT_THE_DECIDER', message: 'Only this node\'s operator, or an owner of the network\'s organism, decides its agreements.' };

export function registerNetworkAgreementTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  const ok = (data: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const asData = (out: { ok: true } & Record<string, unknown> | { ok: false; code: string; message: string }): Out => {
    if (!out.ok) return { ok: false, code: out.code, message: out.message };
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    return { ok: true, data };
  };
  const run = async (a: Record<string, unknown>): Promise<Out> => {
    const c = caller();
    const action = String(a.action ?? 'list');
    if (action === 'list' || action === 'propose') {
      const network = typeof a.network === 'string' ? a.network : '';
      if (!network) return { ok: false, code: 'VALIDATION_ERROR', message: `Action "${action}" needs network.` };
      if (!(await agreementDecider(storage, c, network))) return DECIDER;
      if (action === 'list') return { ok: true, data: { network, agreements: await listAgreements(storage, network) } };
      if (typeof a.partner_url !== 'string' || typeof a.partner_network !== 'string' || !a.map) {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'propose needs partner_url, partner_network and map.' };
      }
      return asData(await proposeAgreement(deps, { network, partnerUrl: a.partner_url, partnerNetwork: a.partner_network, map: a.map as Record<string, string>, validDays: typeof a.valid_days === 'number' ? a.valid_days : 365 }, c.principal));
    }
    if (!['approve', 'refuse', 'end'].includes(action)) return { ok: false, code: 'VALIDATION_ERROR', message: 'action is list, propose, approve, refuse or end.' };
    const rec = typeof a.agreement === 'string' ? await getAgreement(storage, a.agreement) : null;
    if (!rec) return { ok: false, code: 'NOT_FOUND', message: 'No such agreement here.' };
    if (!(await agreementDecider(storage, c, rec.network))) return DECIDER;
    if (action === 'approve') {
      if (!a.map) return { ok: false, code: 'VALIDATION_ERROR', message: 'approve needs map.' };
      return asData(await approveAgreement(deps, rec.id, a.map as Record<string, string>, c.principal));
    }
    if (action === 'refuse') return asData(await refuseAgreement(deps, rec.id, c.principal));
    return asData(await endAgreement(deps, rec.id, c.principal));
  };
  mcp.registerTool('aimeat_network_agreement', {
    description: descriptionFor('aimeat_network_agreement'), inputSchema: zodShapeFor('aimeat_network_agreement'), annotations: annotationsFor('aimeat_network_agreement'),
  }, async (args) => {
    const out = await run(args as Record<string, unknown>);
    if (!out.ok) return toolError(out.code, out.message);
    return ok(out.data);
  });
}
