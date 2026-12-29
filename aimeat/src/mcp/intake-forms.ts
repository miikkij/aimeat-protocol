/**
 * @file src/mcp/intake-forms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_intake_form_define on the node's MCP endpoint: define, or define again, a public
 *   intake form. It holds no logic of its own: it calls services/intake/form-define.ts, which
 *   POST /v1/intake/forms calls too, with the session's caller. The scope word (organism:write) is
 *   applied where every tool is registered (TOOL_SCOPES, from the catalog entry in
 *   tool-catalog/definitions/intake-forms.ts), and the organism agent gate runs before the handler.
 * @structure registerIntakeFormTools(mcp, storage, config, caller)
 * @usage registerIntakeFormTools(mcp, storage, config, caller);   // mcp/register-all.ts
 * @version-history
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

const DEFINE = 'aimeat_intake_form_define';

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
}
