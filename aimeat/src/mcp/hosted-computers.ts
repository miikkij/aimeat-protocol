/**
 * @file src/mcp/hosted-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_admin_computers: the computers the operator runs for the accounts, for the operator's
 *   AI. The same service as GET /v1/admin/computers and /v1/admin/owners/:name/computers/:ref
 *   (services/operator/hosted-computers.ts).
 * @structure registerHostedComputerTools(mcp, storage, config, caller)
 * @usage registerHostedComputerTools(mcp, storage, config, caller); in mcp/register-all.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import {
    addHostedComputer, endHostedComputer, hostedComputerView, hostedComputersPage, replaceHostedKey, type HostedAnswer,
} from '../services/operator/hosted-computers.js';
import { operatorActor } from '../services/operator-record/access-audit.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { annotationsFor } from './annotations.js';
import { toolError } from './tool-error.js';

const say = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const answer = (out: HostedAnswer) => out.ok
    ? say({ ...out.view, changed: out.changed, ...(out.ended ? { ended: out.ended } : {}) })
    : toolError(out.code, out.message);

export function registerHostedComputerTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
    const deps = { storage, config };

    mcp.registerTool('aimeat_admin_computers', {
        description: descriptionFor('aimeat_admin_computers'), inputSchema: zodShapeFor('aimeat_admin_computers'),
        annotations: annotationsFor('aimeat_admin_computers'),
    }, async ({ action, name, ref, public_key: publicKey, computer_name: computerName, notice, limit, cursor }) => {
        const who = caller();
        if (!(await who.operator())) return toolError('FORBIDDEN', OPERATOR_AGENT_REFUSAL);
        if (!action || action === 'list') return say(await hostedComputersPage(deps, { owner: name, limit, cursor }));
        if (!name || !ref) return toolError('INVALID_INPUT', `Action ${action} takes \`name\` (the account) and \`ref\` (your reference of the order).`);
        const actor = operatorActor(who.principal);
        if (action === 'get') return answer(await hostedComputerView(deps, name, ref));
        if (action === 'remove') return answer(await endHostedComputer(deps, actor, name, ref));
        if (!publicKey) return toolError('INVALID_INPUT', `Action ${action} takes \`public_key\`: the computer's Ed25519 public key.`);
        if (action === 'replace_key') return answer(await replaceHostedKey(deps, actor, name, ref, publicKey));
        return answer(await addHostedComputer(deps, actor, name, ref, { public_key: publicKey, name: computerName, notice }));
    });
}
