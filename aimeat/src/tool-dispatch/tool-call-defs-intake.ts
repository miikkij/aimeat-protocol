/**
 * @file src/tool-dispatch/tool-call-defs-intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_intake_form_define for the shell / local-call dispatch and the connector MCP: a
 *   thin proxy over POST /v1/intake/forms (routes/organisms/intake.ts), which decides who may define a
 *   form. Every field the catalog entry declares is sent on as it came, in the route's own names.
 *   aimeat_intake_form_list is the same over GET /v1/intake/forms.
 *   test/unit/cli-tool-param-forwarding.test.ts invokes each handler.
 * @structure intakeCliTools[]
 * @usage import { intakeCliTools } from './tool-call-defs-intake.js';
 * @version-history
 *   v1.1.0 — 2026-12-30 — aimeat_intake_form_list.
 *   v1.0.0 — 2026-12-29 — Initial (pitfall review 2026-12-29: intake-forms-not-definable-via-mcp).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { query, requiredString } from './tool-call-helpers.js';

/** The optional fields of the definition, sent on unchanged when the caller gave them. */
const OPTIONAL = [
  'form_id', 'allowed_fields', 'required_fields', 'defaults', 'mode', 'title', 'fields', 'honeypot_field',
  'max_per_day', 'enabled', 'success_message', 'redirect_url', 'thread',
] as const;

export const intakeCliTools: ConnectCliToolDefinition[] = [
  {
    // → POST /v1/intake/forms
    name: 'aimeat_intake_form_define',
    handler: ({ client }, input) => {
      const body: Record<string, unknown> = {
        organism_id: requiredString(input, 'organism_id'),
        ws: requiredString(input, 'ws'),
        namespace: requiredString(input, 'namespace'),
      };
      for (const key of OPTIONAL) if (input[key] !== undefined && input[key] !== null) body[key] = input[key];
      return client.post('/v1/intake/forms', body);
    },
  },
  {
    // → GET /v1/intake/forms
    name: 'aimeat_intake_form_list',
    handler: ({ client }, input) => client.get(
      `/v1/intake/forms${query({ organism_id: requiredString(input, 'organism_id'), ws: requiredString(input, 'ws') })}`,
    ),
  },
];
