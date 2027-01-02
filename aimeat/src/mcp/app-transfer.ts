/**
 * @file src/mcp/app-transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools for moving an app to another owner and for an account's erasure plan, on the
 *   node's MCP endpoint. They do not do the work: each calls the service function the REST route calls
 *   (services/app/transfer/), so a chat and a page move an app the same way.
 * @structure registerAppTransferTools(mcp, storage, config, caller)
 * @usage import { registerAppTransferTools } from './app-transfer.js';
 * @version-history
 *   2027-01-02 — The erasure plan asks mayReadErasurePlan, as the route does.
 *   2026-12-17 — The accept passes offered_at, the offer the recipient read (F-fdcc8dfd91).
 *   v1.1.0 — 2026-12-08 — The offer takes keep_organism (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import {
  offerTransfer, cancelTransfer, declineTransfer, acceptTransfer, listTransfers, previewTransfer,
} from '../services/app/transfer/service.js';
import { erasurePlanOf, mayReadErasurePlan, readErasureChoices } from '../services/app/transfer/erasure-plan.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
type Out = { ok: true } | { ok: false; code: string; message: string };
const answer = <T extends Out>(out: T) => {
  if (!out.ok) return toolError((out as { code: string }).code, (out as { message: string }).message);
  const { ok: _ok, ...rest } = out as { ok: true };
  void _ok;
  return text(rest);
};

export function registerAppTransferTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const deps = { storage, config };
  const reg = (name: string) => ({ description: descriptionFor(name), inputSchema: zodShapeFor(name), annotations: annotationsFor(name) });

  mcp.registerTool('aimeat_app_transfer', reg('aimeat_app_transfer'), async (input) => {
    const ask = { caller: caller(), appId: String(input.app_id ?? '') };
    switch (input.action) {
      case 'preview': return answer(await previewTransfer(deps, ask));
      case 'offer': return answer(await offerTransfer(deps, { ...ask, to: input.to, choices: input.choices, note: input.note, keepOrganism: input.keep_organism }));
      case 'cancel': return answer(await cancelTransfer(deps, ask));
      case 'accept': return answer(await acceptTransfer(deps, { ...ask, offeredAt: input.offered_at }));
      case 'decline': return answer(await declineTransfer(deps, ask));
      case 'list': return answer(await listTransfers(deps, { caller: ask.caller }));
      default: return toolError('INVALID_INPUT', 'action is one of preview, offer, cancel, accept, decline, list.');
    }
  });

  mcp.registerTool('aimeat_owner_erasure_plan', reg('aimeat_owner_erasure_plan'), async (input) => {
    const c = caller();
    if (!mayReadErasurePlan(c)) {
      return toolError('ACCESS_DENIED', 'The erasure plan of an account is read by its owner and the owner\'s own agents.');
    }
    const choices = readErasureChoices(input.apps);
    if (typeof choices === 'string') return toolError('INVALID_INPUT', choices);
    const apps = await erasurePlanOf(deps, c.ownerGhii, choices);
    return text({ owner: c.owner, legal_records: config.appLegalRecords, apps });
  });
}
