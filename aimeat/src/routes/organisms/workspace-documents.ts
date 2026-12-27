/**
 * @file src/routes/organisms/workspace-documents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST surface for editing a workspace DOCUMENT in place: append markdown, and
 *   replace one section.
 *
 *   THESE HANDLERS DECIDE NOTHING. The manifest lookup, the access rule, the archive guard, the
 *   schema check, the memory ceilings and the compare-and-swap retry all live in
 *   services/workspace/operations/doc-edit.ts, which the MCP tools and the CLI dispatch call too. That is not
 *   tidiness: the same defect has already been fixed three separate times inside one MCP tool
 *   because a rule lived in one door and not the other.
 *
 *   THE SPACE AND THE DOCUMENT ARE IN THE PATH AND THE WORKSPACE IS IN `?ws=`, matching the row
 *   routes on this same router rather than inventing a second address shape for the same thing.
 * @structure registerOrganismWorkspaceDocumentRoutes(router, config, storage)
 * @usage registerOrganismWorkspaceDocumentRoutes(router, config, storage) in routes/organisms.ts
 * @version-history
 *   2026-12-15 — The two limits are named (workspace.doc-append, workspace.doc-section), so the MCP
 *     twins count in them too (coherence C4, security review M16).
 *   2026-12-10 — The rate limit reads its setting (rate_limits.workspace_writes; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   v1.1.1 — 2026-10-20 — The caller's principal is resolveIdentity's answer, the same value the MCP
 *     tools pass, not the token's `sub`.
 *   v1.1.0 — 2026-10-13 — The caller carries the session's scopes, which the fenced-space rule reads
 *     (services/place/fenced-space.ts): a session that covers organism:direct edits a document of a space
 *     that names extensions directly (ruled by the developer on 2026-10-13).
 *   v1.0.0 — 2026-09-02 — Initial (wish-workspace-append-ja-osiomuokkaus).
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { resolveIdentity } from '../../utils/gaii.js';
import {
    appendToDocument, replaceDocumentSection, WorkspaceDocError, type DocEditCaller, type DocEditResult,
} from '../../services/workspace/operations/doc-edit.js';

export function registerOrganismWorkspaceDocumentRoutes(
    router: Router, config: AimeatConfig, storage: Storage,
): void {
    const deps = { storage, config };

    /**
     * The session, in the shape the service's gate decides on. The principal is the resolved caller,
     * as the MCP tools pass it (caller().principalView): an owner session's `sub` is the bare account
     * name, and a provenance record or the write tally must carry the GHII.
     */
    const callerOf = (req: Request): DocEditCaller => ({
        principal: req.auth ? resolveIdentity(req.auth, config.nodeId) : '',
        owner: (req.auth?.owner as string) ?? '',
        roles: req.auth?.roles ?? [],
        // The fenced-space rule reads the session's scopes (services/place/fenced-space.ts).
        scopes: req.auth?.scopes ?? [],
    });

    /** The workspace id. Required: a document belongs to one workspace, never to the organism at large. */
    const wsOf = (req: Request): string => {
        const ws = req.query.ws;
        return typeof ws === 'string' ? ws.trim() : '';
    };

    /** One place that turns a service refusal into a response, so every door answers the same way. */
    const fail = (res: Response, err: unknown): void => {
        if (err instanceof WorkspaceDocError) {
            res.status(err.statusCode).json(error(config.nodeId, err.code, err.message, err.statusCode, err.details));
            return;
        }
        throw err;
    };

    const needWs = (res: Response, ws: string): boolean => {
        if (ws) return true;
        res.status(400).json(error(config.nodeId, 'WS_REQUIRED', 'Name the workspace with ?ws=<workspace id>.'));
        return false;
    };

    const answer = (req: Request, res: Response, result: DocEditResult): void => {
        res.json(success(config.nodeId, {
            key: result.key, id: result.id, space: result.space, namespace: result.namespace,
            version: result.version, bytes: result.bytes,
            seeded_from_published: result.seededFromPublished,
            ...(result.section ? { section: result.section } : {}),
            attempts: result.attempts,
        }, [{
            description: 'Publish the draft', method: 'POST',
            url: `/v1/organisms/${req.params.id}/publish`,
        }]));
    };

    /** Add markdown to the end of the document, or to the end of one named section. */
    router.post('/v1/organisms/:id/workspace/documents/:space/:docId/append',
        requireAuth(), requireScope('memory:write'),
        rateLimit(usageLimitOptions(config, 'workspaceWrites'), undefined, 'workspace.doc-append'),
        async (req: Request, res: Response) => {
            const ws = wsOf(req);
            if (!needWs(res, ws)) return;
            try {
                const body = req.body ?? {};
                answer(req, res, await appendToDocument(deps, callerOf(req), {
                    organismId: req.params.id as string,
                    wsId: ws,
                    space: req.params.space as string,
                    id: req.params.docId as string,
                    markdown: body.markdown,
                    ...(typeof body.section === 'string' && body.section.trim() ? { section: body.section } : {}),
                    pipeline: 'rest.workspace_doc_append',
                }));
            } catch (err) { fail(res, err); }
        });

    /** Replace one heading and its body; every other byte of the document stays as it was. */
    router.post('/v1/organisms/:id/workspace/documents/:space/:docId/section',
        requireAuth(), requireScope('memory:write'),
        rateLimit(usageLimitOptions(config, 'workspaceWrites'), undefined, 'workspace.doc-section'),
        async (req: Request, res: Response) => {
            const ws = wsOf(req);
            if (!needWs(res, ws)) return;
            try {
                const body = req.body ?? {};
                answer(req, res, await replaceDocumentSection(deps, callerOf(req), {
                    organismId: req.params.id as string,
                    wsId: ws,
                    space: req.params.space as string,
                    id: req.params.docId as string,
                    section: typeof body.section === 'string' ? body.section : '',
                    markdown: body.markdown,
                    pipeline: 'rest.workspace_doc_section',
                }));
            } catch (err) { fail(res, err); }
        });
}
