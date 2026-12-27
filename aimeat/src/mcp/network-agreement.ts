/**
 * @file src/mcp/network-agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_network_agreement on the node MCP (federation phase 4, 4.4): the functions of
 *   services/federation/network/agreement-hub.ts that the routes of routes/federation-peer/agreements.ts
 *   call, behind the same decider test (agreementDecider, W10).
 * @structure registerNetworkAgreementTools(mcp, storage, config, peers, caller)
 * @usage registerNetworkAgreementTools(mcp, storage, config, peers, caller);
 * @version-history
 *   2026-12-26 — An agreement named by its id answers NOT_FOUND to a caller with no relation to its
 *     network, as on REST (agreementToDecide).
 *   2026-12-23 — `ask_handover` on propose and approve, and handover_choice, handover_accept and handover_refuse:
 *     a handover of the other network waits for the decider (security review portion 47).
 *   2026-12-16 — "list" answers agreementListView (services/federation/network/agreement.ts), as the REST
 *     list does: the agreements that wait for a decision first, and each with `handed`, which was missing
 *     (portion 17 coherence remark 23).
 *   2026-12-16 — Each action asks its word first (tool-catalog/action-scopes.ts): propose, approve, refuse,
 *     end, hand_over and retire need organism:write, as their REST routes ask; the operator's AI with only
 *     organism:read changed agreements over MCP (security review portion 17, F-0e4baa9f97). list keeps
 *     organism:read.
 *   2026-12-15 — propose passes `settlement` { period_days, cap_morsels } (federation phase 5.4).
 *   v1.1.0 — 2026-12-14 — hand_over and retire: merging two networks (4.5).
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
import { scopeDeniedText } from './scope-denied-answer.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import { agreementDecider, agreementToDecide, approveAgreement, endAgreement, NOT_THE_DECIDER, proposeAgreement, refuseAgreement } from '../services/federation/network/agreement-hub.js';
import { agreementListView } from '../services/federation/network/agreement.js';
import { handOver, retireMoved } from '../services/federation/network/agreement-handover.js';
import { decideHandover, setHandoverChoice } from '../services/federation/network/handover-ask.js';
import { NETWORK_AGREEMENT_ACTIONS } from '../tool-catalog/definitions/network-agreement.js';
import { revokeOp } from '../services/federation-admin/network-operations.js';
import type { PeerInfo } from '../services/federation.js';

type Out = { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string };
const DECIDER = { ok: false as const, code: 'NOT_THE_DECIDER', message: NOT_THE_DECIDER };

export function registerNetworkAgreementTools(
  mcp: McpServer, storage: Storage, config: AimeatConfig, peers: Map<string, PeerInfo> | undefined, caller: () => CallerContext,
): void {
  const peerMap = peers ?? new Map<string, PeerInfo>();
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
      // The list GET /v1/federation/networks/:id/agreements answers: the waiting ones first, each with `handed`.
      if (action === 'list') return { ok: true, data: { network, agreements: await agreementListView(storage, network, config.nodeId) } };
      if (typeof a.partner_url !== 'string' || typeof a.partner_network !== 'string' || !a.map) {
        return { ok: false, code: 'VALIDATION_ERROR', message: 'propose needs partner_url, partner_network and map.' };
      }
      return asData(await proposeAgreement(deps, { network, partnerUrl: a.partner_url, partnerNetwork: a.partner_network, map: a.map as Record<string, string>, validDays: typeof a.valid_days === 'number' ? a.valid_days : 365, ...(a.settlement ? { settlement: a.settlement as { period_days: number; cap_morsels?: number } } : {}), askHandover: a.ask_handover === true }, c.principal));
    }
    if (!['approve', 'refuse', 'end', 'hand_over', 'retire', 'handover_choice', 'handover_accept', 'handover_refuse'].includes(action)) {
      return { ok: false, code: 'VALIDATION_ERROR', message: `action is ${NETWORK_AGREEMENT_ACTIONS.join(', ')}.` };
    }
    const found = await agreementToDecide(storage, c, typeof a.agreement === 'string' ? a.agreement : '');
    if (!found.ok) return found;
    const rec = found.agreement;
    if (action === 'approve') {
      if (!a.map) return { ok: false, code: 'VALIDATION_ERROR', message: 'approve needs map.' };
      return asData(await approveAgreement(deps, rec.id, a.map as Record<string, string>, c.principal, typeof a.ask_handover === 'boolean' ? a.ask_handover : undefined));
    }
    if (action === 'handover_choice') {
      if (typeof a.ask_handover !== 'boolean') return { ok: false, code: 'VALIDATION_ERROR', message: 'handover_choice needs ask_handover: true (a handover waits for your decision) or false (its servers join at once).' };
      return asData(await setHandoverChoice(deps, rec.id, a.ask_handover));
    }
    if (action === 'handover_accept') return asData(await decideHandover(deps, rec.id, 'accept', c.principal));
    if (action === 'handover_refuse') return asData(await decideHandover(deps, rec.id, 'refuse', c.principal));
    if (action === 'refuse') return asData(await refuseAgreement(deps, rec.id, c.principal));
    if (action === 'hand_over') return asData(await handOver(deps, rec.id, c.principal));
    if (action === 'retire') return asData(await retireMoved(deps, rec.id, (network, nodeId) => revokeOp({ storage, config, peers: peerMap }, { network, nodeId })));
    return asData(await endAgreement(deps, rec.id, c.principal));
  };
  mcp.registerTool('aimeat_network_agreement', {
    description: descriptionFor('aimeat_network_agreement'), inputSchema: zodShapeFor('aimeat_network_agreement'), annotations: annotationsFor('aimeat_network_agreement'),
  }, async (args) => {
    // The action's own word before the decider, as each REST route asks requireScope first: a change
    // needs organism:write, which the operator branch of agreementDecider does not ask (F-0e4baa9f97).
    const c = caller();
    const word = requiredScopeForAction('aimeat_network_agreement', String((args as Record<string, unknown>).action ?? 'list'));
    if (word && !c.has(word)) {
      return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_network_agreement', [word], { baseUrl: config.baseUrl, agentGaii: c.principal }) }], isError: true as const };
    }
    const out = await run(args as Record<string, unknown>);
    if (!out.ok) return toolError(out.code, out.message);
    return ok(out.data);
  });
}
