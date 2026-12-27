/**
 * @file src/mcp/docsign.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for document signing and signature validation.
 *
 *   THEY HOLD NO LOGIC OF THEIR OWN. Every tool calls the function the REST route calls
 *   (services/docsign/records.ts, validate-input.ts) with the session's caller, so who may read,
 *   create, sign or cancel is decided in one place. What this file adds is the convenience an AI
 *   needs: a document named by its storage key is hashed here, so the bytes never pass through the
 *   model.
 *
 *   AN MCP SESSION IS AN AGENT, so aimeat_docsign_sign signs as the agent. A person signs in the
 *   signing app with a passkey; the tool's description says so, and the refusal does too.
 * @structure registerDocsignTools(mcp, storage, config, caller)
 * @usage registerDocsignTools(mcp, storage, config, caller);
 * @version-history
 *   2026-12-23 — aimeat_docsign_wallet_start says which stored file it started from, so its label goes
 *     with it (security review portion 51, C2).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 *   v1.1.0 — 2026-10-10 — aimeat_docsign_wallet_start and _wallet_status (services/docsign/eudi.ts):
 *     the AI prepares a wallet signature for the person, who confirms it in their own wallet
 *     (wish-allekirjoitus-eudi-lompakolla).
 *   v1.2.0 — 2026-10-10 — aimeat_docsign_wallet_start without storage_key uses the PDF the node
 *     already holds for the request.
 *   v1.2.1 — 2026-10-10 — DOCUMENT_NEEDED says why in plain words, as the REST route does.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import {
  getRequest, listRequests, signRequest, cancelRequest, verifyRecordSignatures, lookupWithNodeKey,
  nextPdfToSign, deleteRequest, DocsignError,
} from '../services/docsign/records.js';
import { createRequestAndMail } from '../services/docsign/email-link-mail.js';
import { validateDocument } from '../services/docsign/validate-input.js';
import { ValidationInputError } from '../services/docsign/validate.js';
import { documentFromStorage, readOwnFile } from '../services/docsign-record/files.js';
import { startWalletSignature, walletSessionStatus } from '../services/docsign/eudi.js';

export function registerDocsignTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const ctx = { storage, config };
  const ok = (obj: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(obj) }] });
  const fail = (err: unknown) => {
    if (err instanceof DocsignError || err instanceof ValidationInputError) return toolError(err.code, err.message);
    return withCaughtError(toolError('DOCSIGN_ERROR', err instanceof Error ? err.message : String(err)), err);
  };
  const off = () => (config.docsignEnabled ? null : toolError('FEATURE_DISABLED', 'Document signing is switched off on this node.'));
  const appLink = (id: string) => (config.docsignAppUrl ? `${config.docsignAppUrl}/?request=${encodeURIComponent(id)}` : null);

  mcp.registerTool('aimeat_docsign_validate', { description: descriptionFor('aimeat_docsign_validate'), inputSchema: zodShapeFor('aimeat_docsign_validate'),
    annotations: annotationsFor('aimeat_docsign_validate') },
    async ({ storage_key, document_storage_key, content_base64, online }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        return ok(await validateDocument(ctx, caller(), {
          storageKey: storage_key, documentStorageKey: document_storage_key,
          content: content_base64 ? Buffer.from(String(content_base64), 'base64') : undefined,
          online: online !== false,
        }));
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_lookup', { description: descriptionFor('aimeat_docsign_lookup'), inputSchema: zodShapeFor('aimeat_docsign_lookup'),
    annotations: annotationsFor('aimeat_docsign_lookup') },
    async ({ sha256 }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        return ok(await lookupWithNodeKey(ctx, String(sha256)));
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_request_create', { description: descriptionFor('aimeat_docsign_request_create'), inputSchema: zodShapeFor('aimeat_docsign_request_create'),
    annotations: annotationsFor('aimeat_docsign_request_create') },
    async ({ title, message, storage_key, document: doc, parties, email_parties, company_id, company_signers }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        let document: { sha256: string; name: string; size: number; mediaType: string | null; source?: { owner: string; key: string } };
        if (storage_key && !doc) {
          document = await documentFromStorage(ctx, caller(), String(storage_key));
        } else if (doc && !storage_key) {
          document = { sha256: doc.sha256, name: doc.name, size: doc.size, mediaType: doc.media_type ?? null };
        } else {
          return toolError('INVALID_INPUT', 'Name the document once: storage_key, or document { sha256, name, size }.');
        }
        const { request, links } = await createRequestAndMail(ctx, caller(), {
          title: String(title ?? ''), message: message ? String(message) : null, document, parties: parties as string[],
          ...(email_parties ? { emailParties: email_parties as { email: string; name?: string }[] } : {}),
          ...(company_id ? { company: { id: String(company_id), ...(company_signers ? { signers: company_signers as string[] } : {}) } } : {}),
        });
        return ok({
          request, sign_link: appLink(request.id), ...(links.length ? { links } : {}),
          next: links.length
            ? 'Each person with an account signs in the signing app with a passkey; an agent party signs with aimeat_docsign_sign. Each party named by email got a one-time link by mail: `links` says whether each mail left. An acceptance through that link is recorded as the address and the time; it is not a qualified electronic signature.'
            : 'Each person signs in the signing app with a passkey; an agent party signs with aimeat_docsign_sign.',
        });
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_requests', { description: descriptionFor('aimeat_docsign_requests'), inputSchema: zodShapeFor('aimeat_docsign_requests'),
    annotations: annotationsFor('aimeat_docsign_requests') },
    async ({ state }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        return ok({ requests: await listRequests(ctx, caller(), { state: state as never }) });
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_request_get', { description: descriptionFor('aimeat_docsign_request_get'), inputSchema: zodShapeFor('aimeat_docsign_request_get'),
    annotations: annotationsFor('aimeat_docsign_request_get') },
    async ({ id }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        const request = await getRequest(ctx, caller(), String(id));
        return ok({ request, checks: await verifyRecordSignatures(ctx, request), sign_link: appLink(request.id) });
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_sign', { description: descriptionFor('aimeat_docsign_sign'), inputSchema: zodShapeFor('aimeat_docsign_sign'),
    annotations: annotationsFor('aimeat_docsign_sign') },
    async ({ id, method, signature }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        const request = await signRequest(ctx, caller(), String(id), { method: method as 'session' | 'key', ...(signature ? { signature: String(signature) } : {}) });
        return ok({ request, checks: await verifyRecordSignatures(ctx, request) });
      } catch (err) {
        if (err instanceof DocsignError && err.code === 'NOT_A_PARTY') {
          const link = appLink(String(id));
          return toolError('NOT_A_PARTY', `${err.message}${link ? ` The person signs here: ${link}` : ' The person signs in the signing app with their passkey.'}`);
        }
        return fail(err);
      }
    });

  mcp.registerTool('aimeat_docsign_cancel', { description: descriptionFor('aimeat_docsign_cancel'), inputSchema: zodShapeFor('aimeat_docsign_cancel'),
    annotations: annotationsFor('aimeat_docsign_cancel') },
    async ({ id }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        return ok({ request: await cancelRequest(ctx, caller(), String(id)) });
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_delete', { description: descriptionFor('aimeat_docsign_delete'), inputSchema: zodShapeFor('aimeat_docsign_delete'),
    annotations: annotationsFor('aimeat_docsign_delete') },
    async ({ id }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        return ok({ deleted: await deleteRequest(ctx, caller(), String(id)) });
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_wallet_start', { description: descriptionFor('aimeat_docsign_wallet_start'), inputSchema: zodShapeFor('aimeat_docsign_wallet_start'),
    annotations: annotationsFor('aimeat_docsign_wallet_start') },
    async ({ id, storage_key }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        const c = caller();
        // Without storage_key, the PDF this node already holds for the request (its stored
        // document, or the newest wallet-signed one).
        const file = storage_key
          ? await readOwnFile(ctx, c, String(storage_key))
          : await nextPdfToSign(ctx, c, String(id)).then((f) => f && { ...f, source: undefined });
        if (!file) return toolError('DOCUMENT_NEEDED', 'This server does not have the PDF of this request, because the request was made without the file. Upload the PDF and pass it as storage_key.');
        const started = await startWalletSignature(ctx, c, String(id), { bytes: file.data, name: file.name, source: file.source });
        // The QR image is for a page; in a chat it is kilobytes of base64 nobody reads.
        return ok({
          session_id: started.session_id, wallet_link: started.wallet_link, request_uri: started.request_uri,
          expires_at: started.expires_at, signer: started.signer, test_roots_trusted: config.docsignEudiTestRoots,
          next: 'Give the person wallet_link to open on the phone with the wallet (or as a QR code the wallet scans). Then check aimeat_docsign_wallet_status.',
        });
      } catch (err) { return fail(err); }
    });

  mcp.registerTool('aimeat_docsign_wallet_status', { description: descriptionFor('aimeat_docsign_wallet_status'), inputSchema: zodShapeFor('aimeat_docsign_wallet_status'),
    annotations: annotationsFor('aimeat_docsign_wallet_status') },
    async ({ id, session_id }) => {
      const disabled = off(); if (disabled) return disabled;
      try {
        return ok(walletSessionStatus(caller(), String(id), String(session_id)));
      } catch (err) { return fail(err); }
    });
}
