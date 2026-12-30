/**
 * @file src/tool-catalog/definitions/intake-forms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_intake_form_define: define, or define again, a public intake form, the address
 *   where anyone may leave one record in a workspace without signing in. On all three surfaces: the
 *   node's MCP endpoint (src/mcp/intake-forms.ts, over services/intake/form-define.ts), the connector
 *   MCP and the CLI dispatch (src/tool-dispatch/tool-call-defs-intake.ts), the last two over
 *   POST /v1/intake/forms. The route and the service decide who may define a form.
 *   aimeat_intake_form_list: which forms a workspace has, on the same surfaces, over
 *   services/intake/form-list.ts and GET /v1/intake/forms.
 * @structure intakeFormTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   v1.3.0 — 2026-12-30 — One account's person, agents and apps define each other's forms again, and the
 *     define tool says what the answer holds where the node asks the owner first (Jouni, 2026-12-30).
 *   v1.2.0 — 2026-12-30 — The list answers every setting, and the define tool says what a left-out one does.
 *   v1.1.0 — 2026-12-30 — aimeat_intake_form_list, and the define tool names it.
 *   v1.0.0 — 2026-12-29 — Initial (pitfall review 2026-12-29: intake-forms-not-definable-via-mcp,
 *     intake-form-drops-fields-its-list-lacks).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const FIELD = z.object({
    key: z.string().min(1).max(100),
    label: z.string().max(200).optional(),
    type: z.string().max(40).optional(),
    required: z.boolean().optional(),
    options: z.array(z.unknown()).max(200).optional(),
    maxLength: z.number().int().positive().max(8000).optional(),
}).passthrough();

export const intakeFormTools = [
    {
        name: 'aimeat_intake_form_list',
        description: 'List the public intake forms of a workspace: the addresses where anyone, signed in or not, leaves one record in it. Call it before aimeat_intake_form_define, so you define an existing form again and do not make a second one beside it. Each form answers `form_id`, `namespace` (the space its records go to), `mode`, `enabled`, `discoverable`, `title`, `allowed_fields`, `submit_url`, `thread` (true for a form that takes a conversation) and `may_define_again`: true when you, your owner, or another agent or app of your owner defined this form, or its definer is gone and the organism holds it, so aimeat_intake_form_define with its `form_id` replaces it; false when another account defined it, and then a change is made there, or you use another `form_id`. It also answers each other setting that is not at its default, under the define tool\'s own names (`required_fields`, `defaults`, `fields`, `honeypot_field`, `max_per_day`, `success_message`, `redirect_url`), and a conversation form\'s settings in `thread_settings`, which you send as `thread`. To change a form, send all of these back with your change. A workspace without forms answers an empty list. Only the workspace creator or an organism admin reads the list. Same as GET /v1/intake/forms.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'List Public Intake Forms', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'appdev'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The organism that holds the workspace.' },
            ws: { type: 'string', required: true, description: 'The workspace id, e.g. "ws-abc123".' },
        },
    },
    {
        name: 'aimeat_intake_form_define',
        description: 'Define a public intake form in a workspace, or define it again: the address where anyone, signed in or not, leaves ONE record in the workspace space `namespace`, for example a contact form, a wish form, a survey or an RSVP on a page. Read aimeat_intake_form_list first when you do not know which forms the workspace has. The node writes the record as you (the definer), from the fields in `allowed_fields` only, and drops every other field a visitor sends (the submit answer names them in `ignored_fields`). So when the page gains a question, call this again with the same `form_id` and the new field in `allowed_fields` (and in `fields`): the whole form is replaced, the address stays. So send every setting the form has, as aimeat_intake_form_list answers them: one you leave out goes to its default, `mode` to "publish" and `enabled` to true included, and `reset_to_default` in the answer names each one. Open the form when the task or your instructions need it. Where the node asks the owner first and you lack publish:public, the form is stored with `enabled` false and the answer carries `publish_request`: give its `approve_url` to your owner, whose one press opens the form, and go on with the rest. Only the workspace creator or an organism admin defines a form. Refused before anything is stored: a space the workspace manifest does not declare (UNDECLARED_SPACE), a field or default the space\'s locked schema does not list (INTAKE_SCHEMA_MISMATCH, with `missing_properties` and how to add them), a `form_id` that another account defined (CONFLICT). A form your owner or another of their agents or apps defined, you define again. Answers `form_id`, `submit_url` (the page POSTs a JSON object of the fields there, with no credentials; GET on it answers the form\'s title and fields for a renderer), `discoverable`, `enabled` and `mode`. A page on a node that shows its content to signed-in accounts only names the form in <meta name="aimeat-intake" content="org/ws/formId">, and opens with aimeat_app_internet_open. Same as POST /v1/intake/forms.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Define Public Intake Form', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        scope: 'organism:write',
        surfaces: ['agent', 'appdev'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The organism that holds the workspace.' },
            ws: { type: 'string', required: true, description: 'The workspace id, e.g. "ws-abc123".' },
            namespace: { type: 'string', required: true, description: 'The workspace space each submission is written to, as its manifest declares it, e.g. "crm.leads". Not a meta.* space.' },
            form_id: { type: 'string', description: 'The form\'s id: a slug of a-z, 0-9 and "-", 2 to 64 characters, e.g. "contact-us". Give the same id to define the form again. Left out, the node mints an id that cannot be guessed (frm_...), which you give back in the same way.' },
            allowed_fields: { type: 'array', description: 'The field names a submission may carry, e.g. ["name", "email", "message"]: at least one, except on a form with `thread`. Every other field is dropped. Each must be a property of the space\'s locked schema.', zod: z.array(z.string().min(1).max(100)).max(60) },
            required_fields: { type: 'array', description: 'The fields a submission must fill; a submission without one is refused (MISSING_FIELD).', zod: z.array(z.string().min(1).max(100)).max(60) },
            defaults: { type: 'object', description: 'Values written into every record before the visitor\'s fields, e.g. { "source": "web", "created": "{{now}}" }. "{{now}}" is the time of the submission, "{{today}}" its date, "{{uuid}}" a new id.', zod: z.record(z.string(), z.unknown()) },
            mode: { type: 'string', enum: ['publish', 'draft'], description: '"publish" (default) stores each submission as a published record; "draft" as a draft a member reviews. With the workspace\'s publish review on, a submission is always a draft.' },
            title: { type: 'string', description: 'The form\'s title, which a renderer shows.' },
            fields: { type: 'array', description: 'How a renderer draws the fields: [{ key, label, type, required, options, maxLength }], one per allowed field. Left out, one entry per allowed field with its key only.', zod: z.array(FIELD).max(60) },
            honeypot_field: { type: 'string', description: 'A hidden field a person leaves empty; a submission with it filled is answered as stored and nothing is written.' },
            max_per_day: { type: 'number', description: 'At most this many submissions a day; left out, the node\'s default cap.' },
            enabled: { type: 'boolean', description: 'false switches the form off: its address answers as a form that does not exist. Default true.' },
            success_message: { type: 'string', description: 'What a renderer shows after a stored submission.' },
            redirect_url: { type: 'string', description: 'Where a renderer goes after a stored submission.' },
            thread: { type: 'object', description: 'Only for a form that takes a conversation instead of one record: { reply_namespace, signal_namespace, max_turns, max_chars, ttl_days, max_agent_turns_per_day }, two more declared spaces of the workspace. Such a form names no allowed_fields.', zod: z.record(z.string(), z.unknown()) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
