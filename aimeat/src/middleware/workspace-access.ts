/**
 * @file workspace-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Express wrapper over the organism-namespace access rule. The rule itself lives in
 *   services/place/namespace-access.ts, because it is not about HTTP: the MCP write path needs
 *   the same answer and could not call a RequestHandler. This file turns a request into a caller and
 *   a refusal into a response, and decides nothing on its own.
 * @structure
 *   - workspaceAccessMiddleware(config, storage) — RequestHandler that allows or 401/403/404s
 *   - keyFormsOf(raw) — the organism keys a request's `:key` can name, decoded once and twice
 * @usage const ws = workspaceAccessMiddleware(config, storage); router.get('/v1/memory/:key', ws, ...);
 * @version-history
 *   v1.1.0 -- 2026-12-03 -- A write meets the organism's and the workspace's agent policy
 *     (services/place/agent-policy.ts); a DELETE meets it in the delete gate.
 *   v1.0.0 -- 2026-02 -- Phase 2.3 organism workspace access control.
 *   v1.1.0 -- 2026-06-07 -- Key the membership lookup by bare owner name (was full GHII → 403'd members).
 *   v1.2.0 -- 2026-06-09 -- A same-owner agent (the workspace creator's own agent) bypasses the consent
 *     check, like the human owner session — so a CrewAI sub-agent can write to its owner's workspace.
 *   v1.3.0 -- 2026-06-09 -- Workspace CONTENT writes require the creator's 'contributor' role grant only
 *     (revocable); 'viewer' is read-only. Flat organism namespaces still use the writer's own contribution
 *     consent. Splits the consent check by workspace key vs flat key.
 *   v1.4.0 -- 2026-07-15 -- An org manager (creator/admin) bypasses the consent check for organism keys —
 *     full read+write access to every workspace under the organism (the member.{owner}.* self-write and
 *     meta.* admin-role gates still apply).
 *   v2.0.0 -- 2026-08-11 -- The rule moves to services/organism-namespace-access.ts so every door gets
 *     it. This file keeps its behaviour and becomes the Express half of it.
 *   v2.1.0 -- 2026-10-13 -- The caller carries the session's scopes, which the fenced-space rule reads
 *     (a session that covers organism:direct writes a record space that names extensions directly,
 *     ruled by the developer on 2026-10-13), and a refusal is sent with its details.
 *   v2.2.0 -- 2026-12-12 -- The rule is asked for the key as Express decoded it and decoded once more
 *     (keyFormsOf), because GET, PUT, DELETE and restore of /v1/memory/:key decode it again: an
 *     `organism.` prefix encoded twice passed this check and was read as organism data (unit review
 *     2026-12-10, F-ea48329c9c).
 *   v2.3.0 -- 2026-12-12 -- A PUT and a PATCH pass `valueFollows`: their services ask the agent policy
 *     about a structure write with its value, so it is not held here without one
 *     (wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 */
import type { RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { error } from './envelope.js';
import { checkOrganismNamespaceAccess } from '../services/place/namespace-access.js';
import { decodeUriSegment } from '../utils/uri-decode.js';

/**
 * Workspace access middleware — Phase 2.3
 *
 * Intercepts memory operations on organism.* namespace keys
 * and enforces membership + role-based access control.
 *
 * Namespace conventions:
 *   organism.{id}.shared.*  — All members + organism agents can read/write
 *   organism.{id}.meta.*    — All members can read, only admins/creators can write
 *   organism.{id}.member.{owner}.* — All members can read, only the specific member can write
 */
export function workspaceAccessMiddleware(
  config: AimeatConfig,
  storage: Storage,
): RequestHandler {
  return async (req, res, next) => {
    // Memory routes use :key param in URLs like /v1/memory/:key
    const keys = keyFormsOf((req.params as Record<string, string>).key);
    if (!keys.length) return next();

    // The session's scopes ride along for the fenced-space rule (services/place/fenced-space.ts): a session
    // that covers organism:direct writes a record space that names extensions directly. No value is
    // handed over here, because this runs before the route has validated one: a PUT, PATCH, DELETE
    // or restore of a workspace's manifest record is therefore read as the removal of every fence,
    // and is refused to a caller that may not change one.
    for (const key of keys) {
      const refusal = await checkOrganismNamespaceAccess({ storage, config }, {
        principal: req.auth?.sub ?? '',
        owner: (req.auth?.owner as string) ?? '',
        roles: req.auth?.roles ?? [],
        scopes: req.auth?.scopes ?? [],
      }, key, ['GET', 'HEAD'].includes(req.method) ? 'read' : 'write', undefined,
        // A write meets the agent policy here (services/place/agent-policy.ts); a DELETE meets it in
        // the delete gate the route asks (services/team-record/action-gate.ts teamDeleteGate), as a delete.
        // A PUT and a PATCH ask again with the value they write (services/memory/write.ts,
        // services/memory-patch/patch.ts), and a structure write is asked about its value there, once.
        ['GET', 'HEAD', 'DELETE'].includes(req.method) ? undefined : { act: 'auto', valueFollows: ['PUT', 'PATCH'].includes(req.method) });

      if (refusal) {
        res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message, refusal.status, refusal.details));
        return;
      }
    }
    next();
  };
}

/**
 * The organism keys a request's `:key` can name. Express decodes the path once, and some memory
 * routes decode the key a second time (routes/memory/key.ts) while others do not (patch.ts), so a key
 * whose `organism.` prefix was encoded twice was organism data to the route and not to this check.
 * Both forms are asked; a form that does not decode is not a key any route reads.
 */
export function keyFormsOf(raw: string | undefined): string[] {
  if (!raw) return [];
  const twice = decodeUriSegment(raw);
  return [...new Set([raw, twice].filter((k): k is string => !!k && k.startsWith('organism.')))];
}
