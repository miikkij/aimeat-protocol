/**
 * @file src/tool-dispatch/tool-call-defs-connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Outbound connections and mail, on the CLI dispatch — the door a fleet daemon
 *   actually calls (`/local/call/<tool>`), and the one a parameter added to the other two MCP
 *   surfaces has historically failed to reach.
 *
 *   Thin REST proxies over /v1/connections/* and /v1/outbound/send, so the manifest gate, the
 *   resource allowlist and the whole outbound policy chain are the node's answer here too. Nothing
 *   in this file decides anything.
 * @version-history
 *   2026-12-25 — aimeat_connection_providers refuses while connections are switched off, and aimeat_mail_aliases
 *     answers the verified addresses, as the node MCP tools do.
 *   2026-12-25 — aimeat_connection_waiting (security review, decisions of portions 53 and 54).
 *   2026-11-13 — aimeat_mail_send forwards template_id, variables, invoice_id, from_name, company_id
 *     and links, and sends subject and body only when given (structure programme 2026-11, unit 3b).
 *   2026-10-16 — aimeat_mail_send forwards locale, image_url and image_alt to POST /v1/outbound/send.
 *   2026-10-15 — aimeat_connection_history (GET /v1/connections/attempts) and aimeat_connection_replies
 *     (POST /v1/connections/attempts/:id/replies); aimeat_connection_start forwards account.
 *   2026-10-08 — aimeat_mail_send sends ai_provenance_id inside ai_disclosure (aiprov D9).
 *   2026-10-05 — read() makes the call with the path written in it, so check:field-reach's CodeQL query
 *     sees the route; the connector MCP serves these tools through here now (secaudit 2026-10, M3).
 *   v1.3.0 — 2026-09-28 — aimeat_mail_read forwards store, filename, mime_type and key: the attachment
 *     is stored as a private file and the answer names it.
 *   v1.2.0 — 2026-09-13 —refuseUnsentSend() reads the SEND_FAILED error a current node answers
 *     (502 or 503, the send-log row in error.details) as well as an older node's 200 'failed', and
 *     returns both as the same error with message_id and reason at the top. The route's contract
 *     changed that day by the developer's decision; the connector still meets older nodes.
 *   v1.1.0 — 2026-09-13 — aimeat_mail_send answers ok:false with SEND_FAILED when the node says the
 *     send did not go out. The 200 envelope used to pass through, so a refused send read as success.
 *     refuseUnsentSend() is shared with the connector MCP door.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import type { ConnectCliToolDefinition, ToolCallContext } from './tool-call-helpers.js';

type ConnectCliToolContextClient = ToolCallContext['client'];
import { requiredString, optionalString, optionalNumber, optionalBoolean, optionalRecord, optionalArray, query } from './tool-call-helpers.js';
import type { ApiResponse } from './api-client.js';

/**
 * The read direction names a RESOURCE; the node builds every URL from the parameters. The call is made
 * here, with the path written in it, so check:field-reach's CodeQL query sees which route it reaches.
 */
const read = (client: ConnectCliToolContextClient, connectionId: string, resource: string, params: Record<string, unknown>) =>
    client.post(`/v1/connections/${encodeURIComponent(connectionId)}/read/${encodeURIComponent(resource)}`, params);

/**
 * A send that did not go out, as one refusal whatever node answered it.
 *
 * A tool caller reads `ok`, and a provider refusal passed through as a success was reported as a sent
 * message (appdev pitfall send-200-is-not-a-delivery). Both connector doors, this dispatch and the
 * connector MCP, answer through here; the node MCP says the same thing from the service's error.
 *
 * TWO SHAPES ARRIVE, because this connector is installed on its own and talks to nodes of other
 * releases:
 *   - a node from 2026-09-13 on answers SEND_FAILED (HTTP 502 or 503) with the send-log id and the
 *     reason in `error.details`;
 *   - an older node answers 200 with `data.status` 'failed' and the reason in `data.message.error`.
 * Both come out as the same error, with `message_id`, `reason`, `status` and `channel` beside the code
 * and the sentence, so an agent reads one shape. Anything else, a sent outcome or a refusal that is
 * not about delivery, is handed back untouched.
 */
export function refuseUnsentSend(resp: ApiResponse): ApiResponse {
    if (!resp.ok) {
        const err = resp.error as { code?: unknown; message?: unknown; details?: unknown } | undefined;
        const details = err?.details as { message_id?: unknown; status?: unknown; channel?: unknown; reason?: unknown } | undefined;
        if (err?.code !== 'SEND_FAILED' || !details || typeof details !== 'object') return resp;
        const refusal = {
            code: 'SEND_FAILED',
            message: typeof err.message === 'string' ? err.message : 'Not sent. Nothing reached the recipient.',
            status: details.status,
            channel: details.channel,
            message_id: typeof details.message_id === 'string' ? details.message_id : null,
            reason: details.reason,
        };
        return { ok: false, error: refusal };
    }
    const data = resp.data as { status?: unknown; channel?: unknown; message?: { id?: unknown; error?: unknown } } | undefined;
    if (!data || typeof data.status !== 'string' || data.status === 'sent') return resp;
    const messageId = typeof data.message?.id === 'string' ? data.message.id : null;
    const reason = typeof data.message?.error === 'string' && data.message.error ? data.message.error : data.status;
    const refusal = {
        code: 'SEND_FAILED',
        message: `Not sent (${reason}). Nothing reached the recipient; the attempt is in the send log`
            + (messageId ? ` as ${messageId}.` : '.'),
        status: data.status,
        channel: data.channel,
        message_id: messageId,
        reason,
    };
    return { ok: false, error: refusal };
}

export const connectionCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/connections/providers
        name: 'aimeat_connection_providers',
        //   The route answers while connections are switched off, for the page that ends one; an agent
        //   asks what it can connect, so for it that is a refusal with the reason.
        handler: async ({ client }) => {
            const resp = await client.get('/v1/connections/providers');
            if ((resp.data as { connections_enabled?: unknown } | undefined)?.connections_enabled !== false) return resp;
            return { ok: false, error: { code: 'CONNECTIONS_DISABLED', message: 'Connecting outside accounts is switched off on this node (AIMEAT_CONNECTIONS_ENABLED). Whoever runs it can turn it on.' } };
        },
    },
    {
        // → GET /v1/connections
        name: 'aimeat_connection_list',
        handler: ({ client }) => client.get('/v1/connections'),
    },
    {
        // → POST /v1/connections/start — returns an address a PERSON opens; nothing here can
        //   approve it, and fetching the address does nothing.
        name: 'aimeat_connection_start',
        handler: ({ client }, input) => client.post('/v1/connections/start', {
            provider: requiredString(input, 'provider'),
            mode: 'personal',
            ...(optionalString(input, 'instance') ? { instance: optionalString(input, 'instance') } : {}),
            ...(optionalString(input, 'return_url') ? { return_url: optionalString(input, 'return_url') } : {}),
            ...(optionalString(input, 'account') ? { account: optionalString(input, 'account') } : {}),
        }),
    },
    {
        // → GET /v1/connections/attempts — the caller's own publishes, newest first.
        name: 'aimeat_connection_history',
        handler: ({ client }, input) => client.get(`/v1/connections/attempts${query({ limit: optionalNumber(input, 'limit') })}`),
    },
    {
        // → GET /v1/connections/waiting, GET and POST /v1/connections/waiting/:id
        name: 'aimeat_connection_waiting',
        handler: ({ client }, input) => {
            const id = optionalString(input, 'attempt_id');
            const decision = optionalString(input, 'decision');
            const fingerprint = optionalString(input, 'fingerprint');
            if (!decision && !fingerprint) {
                return id
                    ? client.get(`/v1/connections/waiting/${encodeURIComponent(id)}`)
                    : client.get(`/v1/connections/waiting${query({ limit: optionalNumber(input, 'limit'), cursor: optionalString(input, 'cursor') })}`);
            }
            return client.post(`/v1/connections/waiting/${encodeURIComponent(requiredString(input, 'attempt_id'))}`, { decision, fingerprint });
        },
    },
    {
        // → POST /v1/connections/attempts/:id/replies — read from the provider now, nothing stored.
        name: 'aimeat_connection_replies',
        handler: ({ client }, input) => {
            const limit = optionalNumber(input, 'limit');
            return client.post(
                `/v1/connections/attempts/${encodeURIComponent(requiredString(input, 'attempt_id'))}/replies`,
                limit !== undefined ? { limit } : {},
            );
        },
    },
    {
        // → POST /v1/connections/:id/read/messages
        name: 'aimeat_mail_search',
        handler: ({ client }, input) => {
            const body: Record<string, unknown> = {};
            const q = optionalString(input, 'query'); if (q) body.query = q;
            const limit = optionalNumber(input, 'limit'); if (limit !== undefined) body.limit = limit;
            const page = optionalString(input, 'page_token'); if (page) body.page_token = page;
            return read(client, requiredString(input, 'connection_id'), 'messages', body);
        },
    },
    {
        // → POST /v1/connections/:id/read/message, or .../attachment when one is named.
        name: 'aimeat_mail_read',
        handler: ({ client }, input) => {
            const connectionId = requiredString(input, 'connection_id');
            const messageId = requiredString(input, 'message_id');
            const attachmentId = optionalString(input, 'attachment_id');
            if (!attachmentId) return read(client, connectionId, 'message', { id: messageId });
            const filename = optionalString(input, 'filename');
            const mimeType = optionalString(input, 'mime_type');
            const key = optionalString(input, 'key');
            return read(client, connectionId, 'attachment', {
                message_id: messageId, attachment_id: attachmentId,
                ...(optionalBoolean(input, 'store') === true ? { store: true } : {}),
                ...(filename ? { filename } : {}),
                ...(mimeType ? { mime_type: mimeType } : {}),
                ...(key ? { key } : {}),
            });
        },
    },
    {
        // → POST /v1/connections/:id/read/sendAs. The verified addresses only; Google's own list beside
        //   them holds the unverified ones too. An older node answers that list alone.
        name: 'aimeat_mail_aliases',
        handler: async ({ client }, input) => {
            const resp = await read(client, requiredString(input, 'connection_id'), 'sendAs', {});
            const data = resp.data as { addresses?: unknown; primary?: unknown } | undefined;
            return resp.ok && Array.isArray(data?.addresses) ? { ...resp, data: { addresses: data.addresses, primary: data.primary ?? null } } : resp;
        },
    },
    {
        // → POST /v1/outbound/send: the policied door, not around it. A send that did not go out
        //   comes back as SEND_FAILED from either node generation, through refuseUnsentSend.
        name: 'aimeat_mail_send',
        handler: async ({ client }, input) => {
            const body: Record<string, unknown> = {
                contact_id: requiredString(input, 'contact_id'),
                kind: optionalString(input, 'kind') || 'transactional',
            };
            // Subject and body may come from a template or an invoice; the route refuses a message
            // that has neither (INVALID_MESSAGE).
            const subject = optionalString(input, 'subject'); if (subject) body.subject = subject;
            const text = optionalString(input, 'body'); if (text) body.body = text;
            const templateId = optionalString(input, 'template_id'); if (templateId) body.template_id = templateId;
            const variables = optionalRecord(input, 'variables'); if (variables) body.variables = variables;
            const invoiceId = optionalString(input, 'invoice_id'); if (invoiceId) body.invoice_id = invoiceId;
            const fromName = optionalString(input, 'from_name'); if (fromName) body.from_name = fromName;
            const companyId = optionalString(input, 'company_id'); if (companyId) body.company_id = companyId;
            const links = optionalArray(input, 'links'); if (links) body.links = links;
            const conn = optionalString(input, 'connection_id'); if (conn) body.connection_id = conn;
            const alias = optionalString(input, 'from_alias'); if (alias) body.from_alias = alias;
            const replyTo = optionalString(input, 'reply_to'); if (replyTo) body.reply_to = replyTo;
            // The record id travels inside ai_disclosure, the shape POST /v1/outbound/send reads.
            const disc = optionalString(input, 'ai_disclosure');
            const provId = optionalString(input, 'ai_provenance_id');
            if (disc) body.ai_disclosure = provId ? { level: disc, provenance_id: provId } : disc;
            const theme = optionalString(input, 'theme'); if (theme) body.theme = theme;
            const locale = optionalString(input, 'locale'); if (locale) body.locale = locale;
            const imageUrl = optionalString(input, 'image_url'); if (imageUrl) body.image_url = imageUrl;
            const imageAlt = optionalString(input, 'image_alt'); if (imageAlt) body.image_alt = imageAlt;
            return refuseUnsentSend(await client.post('/v1/outbound/send', body));
        },
    },
];
