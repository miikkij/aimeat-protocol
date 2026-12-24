/**
 * @file src/routes/scim/scim-agents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The read-only agent list on the SCIM endpoint: GET /v1/scim/v2/:id/Agents and
 *   GET /v1/scim/v2/:id/Agents/:agent, for a security tool that holds the connection's SCIM token.
 *   The resource type and its schema are in services/sso/scim-agents.ts; this file is the
 *   authorization boundary and the two additions to the discovery answers.
 *
 *   WHO GETS AN ANSWER. The list answers only when `sso.enabled` and `sso.scim_agent_list` are both
 *   on AND the presented bearer is the SCIM token of the connection the path names.
 *   - Any other caller (no token, an unknown token, another connection's token, a sign-in
 *     credential) leaves this router unanswered and gets the node's own 404 for an address that does
 *     not exist, the same one whether the list is on or off. So a caller without this connection's
 *     token cannot tell a node with the list on from a node with it off, a wrong token and another
 *     connection's token are refused alike, and another connection's token learns nothing about
 *     this one.
 *   - The connection's own token while the list is off goes on to the User routes' chain, which
 *     answers this address as it answers every address it does not serve (SCIMMY's 404).
 *
 *   NEVER SESSION AUTHENTICATION. Like the User routes (routes/scim.ts), the gate reads the bearer's
 *   SHA-256 against the stored connection record and never reads or sets req.auth. A JWT or a
 *   personal access token is not a SCIM token, so it resolves to no connection.
 *
 *   READ ONLY. A method other than GET answers 501 in the SCIM error shape (RFC 7644 section 3.12:
 *   the service provider does not support the operation), to the connection's own token only.
 *
 *   DISCOVERY. While the list is on, /ResourceTypes and /Schemas of the same connection also name
 *   the Agent type, and /ResourceTypes/Agent and /Schemas/<the schema id> answer; while it is off,
 *   those answers are exactly what they were. That part runs behind the User routes' own gate.
 * @structure scimAgentList(config, storage) · scimAgentDiscovery(config)
 * @usage
 *   router.use('/v1/scim/v2/:id/Agents', scimAgentList(config, storage));        // before the SCIM gate
 *   router.use('/v1/scim/v2/:id', requireScimConnection(...), scimAgentDiscovery(config), scimmy);
 * @version-history
 *   v1.0.3 — 2026-12-24 — The request path is read in one pass (stripTrailingSlashes).
 *   v1.0.2 — 2026-12-06 — The service is imported from services/sso/scim-agents.ts, where it moved.
 *   v1.0.1 — 2026-12-06 — Moved from src/routes/scim-agents.ts into the scim domain folder; nothing
 *     else changed.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agentit-n-kyviin-tunnistuspalveluun-ja-siemiin).
 */
import { createHash } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import SCIMMY from 'scimmy';
import type { AimeatConfig } from '../../config.js';
import type { Storage, SsoConnectionRecord } from '../../storage/interface.js';
import { AGENT_SCHEMA_ID, agentResourceType, agentSchema, readScimAgents, noteAgentListRead } from '../../services/sso/scim-agents.js';
import { logger } from '../../utils/logger.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';

const SCIM_JSON = 'application/scim+json';

const scimError = (status: number, detail: string, scimType?: string) => ({
  schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status), ...(scimType ? { scimType } : {}), detail,
});

/** The connection whose SCIM token the request presents, when it is the connection the path names. */
async function ownConnection(storage: Storage, req: Request): Promise<SsoConnectionRecord | null> {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const conn = await storage.getSsoConnectionByScimTokenHash(createHash('sha256').update(token).digest('hex'));
  return conn && conn.id === (req.params.id as string) ? conn : null;
}

/**
 * The agent list. Mounted on the SCIM router itself, before the User routes' gate, so that a caller
 * it does not answer leaves the router with `next('router')` and reaches the node's answer for an
 * unknown address.
 */
export function scimAgentList(config: AimeatConfig, storage: Storage): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let conn: SsoConnectionRecord | null = null;
    try {
      conn = await ownConnection(storage, req);
    } catch (err) {
      logger.warn('scim agents: the connection could not be read', { error: String(err) });
    }
    // Not this connection's token: the node's answer for an address that does not exist, whatever
    // the settings are.
    if (!conn) { next('router'); return; }
    // This connection's token while the list is off: on to the User routes' chain, which answers
    // this address exactly as it answers any address it does not serve.
    if (!config.ssoEnabled || !config.ssoScimAgentList) { next(); return; }

    res.setHeader('Content-Type', SCIM_JSON);
    if (req.method !== 'GET') {
      res.status(501).send(JSON.stringify(scimError(501, 'The agent list is read only: this server supports GET on it and no other operation.')));
      return;
    }
    // '/v1/scim/v2/<connection>/Agents' without its last segment is the connection's SCIM base path.
    const base = req.baseUrl.slice(0, req.baseUrl.lastIndexOf('/'));
    try {
      const segment = stripTrailingSlashes(req.path).replace(/^\/+/, '');
      const id = segment ? decodeURIComponent(segment) : undefined;
      const body = await readScimAgents({ storage, config, conn }, base, req.query as Record<string, unknown>, id);
      noteAgentListRead(conn.id);
      res.status(200).send(JSON.stringify(body));
    } catch (err) {
      if (err instanceof SCIMMY.Types.Error) {
        const e = err as unknown as { status: number; scimType?: string | null; message: string };
        res.status(e.status).send(JSON.stringify(scimError(e.status, e.message, e.scimType ?? undefined)));
        return;
      }
      if (err instanceof URIError || err instanceof TypeError) {
        res.status(400).send(JSON.stringify(scimError(400, err.message, 'invalidValue')));
        return;
      }
      logger.error('scim agents: the list could not be read', { connection: conn.id, error: String(err) });
      res.status(500).send(JSON.stringify(scimError(500, 'The agent list could not be read on this server')));
    }
  };
}

/**
 * The Agent type in the discovery answers of a connection, while the list is on. Runs after the User
 * routes' gate and before SCIMMY's routers: it answers the two single-entry addresses itself and adds
 * one entry to the two lists SCIMMY builds. While the list is off it does nothing.
 */
export function scimAgentDiscovery(config: AimeatConfig): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!config.ssoScimAgentList || req.method !== 'GET') { next(); return; }
    const base = req.baseUrl;
    const path = stripTrailingSlashes(req.path);
    const lower = path.toLowerCase();
    const sendOne = (body: unknown): void => {
      res.setHeader('Content-Type', SCIM_JSON);
      res.status(200).send(JSON.stringify(body));
    };

    if (lower === '/resourcetypes/agent') { sendOne(agentResourceType(base)); return; }
    // The schema id holds only characters a path takes as they are, so it is compared undecoded; a
    // client that encodes the colons is answered too.
    if (lower.startsWith('/schemas/')) {
      const named = lower.slice('/schemas/'.length).replace(/%3a/g, ':');
      if (named === AGENT_SCHEMA_ID.toLowerCase()) { sendOne(agentSchema(base)); return; }
    }
    if (lower === '/resourcetypes' || lower === '/schemas') {
      const extra = lower === '/schemas' ? agentSchema(base) : agentResourceType(base);
      const send = res.send.bind(res);
      // SCIMMY sends its ListResponse object once; the entry is added to that object and to its total.
      res.send = ((body?: unknown) => {
        const list = body as { Resources?: unknown[]; totalResults?: number; itemsPerPage?: number } | null;
        if (list && typeof list === 'object' && Array.isArray(list.Resources) && typeof list.totalResults === 'number') {
          list.Resources.push(extra);
          list.totalResults += 1;
          if (typeof list.itemsPerPage === 'number') list.itemsPerPage = Math.max(list.itemsPerPage, list.Resources.length);
        }
        return send(body);
      }) as Response['send'];
    }
    next();
  };
}
