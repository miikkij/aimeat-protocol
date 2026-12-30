/**
 * @file src/mcp/intake-forms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_intake_form_define and aimeat_intake_form_list on the node's MCP endpoint: define,
 *   or define again, a public intake form, and read which forms a workspace has. They hold no logic of
 *   their own: they call services/intake/form-define.ts and form-list.ts, which POST and GET
 *   /v1/intake/forms call too, with the session's caller. The scope words (organism:write,
 *   organism:read) are applied where every tool is registered (TOOL_SCOPES, from the catalog entries in
 *   tool-catalog/definitions/intake-forms.ts), and the organism agent gate runs before the handler.
 * @structure registerIntakeFormTools(mcp, storage, config, caller)
 * @usage registerIntakeFormTools(mcp, storage, config, caller);   // mcp/register-all.ts
 * @version-history
 *   v1.1.0 — 2026-12-30 — aimeat_intake_form_list.
 *   v1.0.0 — 2026-12-29 — Initial (pitfall review 2026-12-29: intake-forms-not-definable-via-mcp).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { createOrganismGate } from '../services/workspace/operations/gate.js';
import { defineIntakeForm } from '../services/intake/form-define.js';
import { listIntakeForms } from '../services/intake/form-list.js';

const DEFINE = 'aimeat_intake_form_define';
const LIST = 'aimeat_intake_form_list';

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export function registerIntakeFormTools(mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext): void {
  const deps = { storage, config };
  const gate = createOrganismGate(config, storage);
  mcp.registerTool(DEFINE, {
    description: descriptionFor(DEFINE), inputSchema: zodShapeFor(DEFINE), annotations: annotationsFor(DEFINE),
  }, async (args): Promise<TextResult> => {
    const r = await defineIntakeForm(deps, gate, caller(), args);
    // The details (missing_properties and how_to_fix of a schema mismatch) follow the sentence, as
    // the CLI surface gives them.
    if (!r.ok) return toolError(r.code, r.details === undefined ? r.message : `${r.message} ${JSON.stringify(r.details)}`);
    return { content: [{ type: 'text', text: JSON.stringify(r.data) }] };
  });
  mcp.registerTool(LIST, {
    description: descriptionFor(LIST), inputSchema: zodShapeFor(LIST), annotations: annotationsFor(LIST),
  }, async (args): Promise<TextResult> => {
    const r = await listIntakeForms(deps, gate, caller(), args);
    if (!r.ok) return toolError(r.code, r.message);
    return { content: [{ type: 'text', text: JSON.stringify(r.data) }] };
  });
}
