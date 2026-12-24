/**
 * @file src/tool-dispatch/tool-call-defs-network-agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_network_agreement on the CLI dispatch (/local/call): each action is the REST
 *   route of routes/federation-peer/agreements.ts, which decides (federation phase 4, 4.4).
 * @structure networkAgreementCliTools
 * @usage import { networkAgreementCliTools } from './tool-call-defs-network-agreement.js';
 * @version-history
 *   2026-12-23 — `ask_handover`, handover_choice, handover_accept and handover_refuse (security review portion 47).
 *   2026-12-15 — propose sends `settlement` (federation phase 5.4).
 *   v1.1.0 — 2026-12-14 — hand_over and retire: merging two networks (4.5).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalString } from './tool-call-helpers.js';

export const networkAgreementCliTools: ConnectCliToolDefinition[] = [
  {
    name: 'aimeat_network_agreement',
    handler: async ({ client }, input) => {
      const action = optionalString(input, 'action') ?? 'list';
      const network = encodeURIComponent(optionalString(input, 'network') ?? '');
      const agreement = encodeURIComponent(optionalString(input, 'agreement') ?? '');
      const ask = typeof input.ask_handover === 'boolean' ? { ask_handover: input.ask_handover } : {};
      if (action === 'list') return client.get(`/v1/federation/networks/${network}/agreements`);
      if (action === 'propose') {
        return client.post(`/v1/federation/networks/${network}/agreements`, {
          partner_url: optionalString(input, 'partner_url') ?? '', partner_network: optionalString(input, 'partner_network') ?? '', map: input.map ?? {},
          ...(typeof input.valid_days === 'number' ? { valid_days: input.valid_days } : {}),
          ...(input.settlement && typeof input.settlement === 'object' ? { settlement: input.settlement } : {}),
          ...ask,
        });
      }
      if (action === 'approve') return client.post(`/v1/federation/agreements/${agreement}/approve`, { map: input.map ?? {}, ...ask });
      if (action === 'handover_choice') return client.put(`/v1/federation/agreements/${agreement}/handover-choice`, ask);
      if (action === 'handover_accept') return client.post(`/v1/federation/agreements/${agreement}/handover-accept`, {});
      if (action === 'handover_refuse') return client.post(`/v1/federation/agreements/${agreement}/handover-refuse`, {});
      if (action === 'refuse') return client.post(`/v1/federation/agreements/${agreement}/refuse`, {});
      if (action === 'end') return client.post(`/v1/federation/agreements/${agreement}/end`, {});
      if (action === 'hand_over') return client.post(`/v1/federation/agreements/${agreement}/hand-over`, {});
      if (action === 'retire') return client.post(`/v1/federation/agreements/${agreement}/retire`, {});
      throw new Error('INVALID_INPUT: action is list, propose, approve, refuse, end, hand_over, retire, handover_choice, handover_accept or handover_refuse.');
    },
  },
];
