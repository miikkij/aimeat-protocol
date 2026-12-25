/**
 * @file test/helpers/cli-answer-shapes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A CLI handler's answer under the names a suite reads on the node MCP, for the CLI surface
 *   lane (test/helpers/cli-surface.ts). A handler answers the REST route's data, and the node MCP tool
 *   answers the same values in one of three other forms: a list on its own where the route wraps it
 *   (`[...]` for `{ boards: [...] }`), a record's fields at the top where the route wraps the record
 *   (`{ schedule_id }` for `{ schedule: { id } }`), and snake_case names where the route sends the stored
 *   camelCase.
 *
 *   THE RULE: ONLY A SECOND NAME FOR A VALUE THE HANDLER GAVE. Nothing is computed, defaulted or taken
 *   from the call's arguments, so a value the handler lost stays missing and its assertion fails. The
 *   added names are not enumerable: JSON.stringify and Object.keys see the handler's answer as it was,
 *   and callToolOnCli makes `text` from that answer before this runs. A tool gets a row here only when
 *   the two surfaces hold the same record; a difference in what is answered belongs in the suite, with
 *   onSurface() of test/helpers/surface.ts.
 * @structure LISTS · RECORDS · inMcpNames(tool, data)
 * @usage
 *   const data = inMcpNames('aimeat_board_list', { boards: [...], total: 2 });   // data[0], data.boards, data.total
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */

/** The tools whose node MCP answer is the list itself: the key the route has it under. */
const LISTS: Record<string, string> = {
    aimeat_admin_agents: 'agents',
    aimeat_board_list: 'boards',
    aimeat_catalogue_directory: 'entries',
    aimeat_consent_list: 'consents',
    aimeat_cortex_list: 'extensions',
    aimeat_instance_list: 'chat_instances',
    aimeat_knowledge_list: 'packages',
    aimeat_organism_invitations: 'invitations',
    aimeat_organism_list: 'organisms',
};

/** The tools whose node MCP answer has a record's fields at the top: the key the route has the record under. */
const RECORDS: Record<string, string> = {
    aimeat_app_template_get: 'template',
    aimeat_commerce_psp_status: 'stripe',
    aimeat_instance_status: 'chat_instance',
    aimeat_mail_send: 'message',
    aimeat_mcp_registry_set: 'server',
    aimeat_organism_invitation_update: 'invitation',
    aimeat_package_buy: 'session',
    aimeat_schedule_create: 'schedule',
    aimeat_surface_layout_get: 'layout',
    aimeat_task_create: 'task',
    // The workspace read answers the whole view; the CLI has it under `definition` for both reads.
    aimeat_workflow_get: 'definition',
};

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A second name for a value, when the answer has nothing under that name. */
function alias(target: object, name: string, value: unknown): void {
    if (!(name in target)) Object.defineProperty(target, name, { value, enumerable: false, configurable: true, writable: true });
}

const snake = (key: string): string => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** Every camelCase field, at every depth, under its snake_case name too. */
function withSnakeNames(value: unknown): void {
    if (Array.isArray(value)) { for (const v of value) withSnakeNames(v); return; }
    if (!isPlain(value)) return;
    for (const [key, v] of Object.entries(value)) {
        withSnakeNames(v);
        if (/^[a-z][A-Za-z0-9]*$/.test(key) && /[A-Z]/.test(key)) alias(value, snake(key), v);
    }
}

/** The handler's answer, with the names the node MCP tool gives the same values. */
export function inMcpNames(tool: string, data: unknown): unknown {
    withSnakeNames(data);
    // The one list the other way round: the route answers the bare list, the tool wraps it.
    if (tool === 'aimeat_admin_flags' && Array.isArray(data)) { alias(data, 'flags', data); return data; }
    if (!isPlain(data)) return data;
    // A call another node answered: the tool's own fields are under `result` here, and at the top on the node MCP.
    if (data.forwarded === true && isPlain(data.result)) {
        for (const [key, v] of Object.entries(data.result)) alias(data, key, v);
        return data;
    }
    const list = data[LISTS[tool] ?? ''];
    if (Array.isArray(list)) {
        const out = [...list];
        for (const [key, v] of Object.entries(data)) alias(out, key, v);
        return out;
    }
    const at = RECORDS[tool];
    const record = at ? data[at] : undefined;
    if (at && isPlain(record)) {
        for (const key of Object.getOwnPropertyNames(record)) alias(data, key, record[key]);
        if ('id' in record) alias(data, `${at}_id`, record.id);
    }
    return data;
}
