/**
 * @file src/server-bootstrap/routes-loader-outbound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routers for what this node reaches OUT to: connected outside accounts, the mail
 *   refinery that reads them, and remote MCP servers. A pure move out of routes-loader.ts
 *   (max-file-lines): the one call there stands where the three mounts stood, so what matches first
 *   is unchanged.
 * @structure mountOutboundRouters(app, config, storage)
 * @version-history
 *   v1.6.0 — 2026-12-25 — Mounts connectionsWaitingRouter: the posts that wait for the owner's answer
 *     (security review, decisions of portions 53 and 54).
 *   v1.5.0 — 2026-11-02 — Mounts connectionFilesRouter after connectionsRouter: a connected SharePoint's
 *     file as text, stored, and the write route (routes/connections-files.ts).
 *   v1.4.0 — 2026-10-20 — Mounts contentRouter after the refinery: the content class pipeline, which
 *     shares the refinery's class packs (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.3.0 — 2026-10-15 — Mounts connectionsRepliesRouter: the replies to a published item, and the
 *     short-lived address a provider fetches a file from (Instagram).
 *   v1.2.0 — 2026-10-09 — Mounts connectionsAgentsRouter ahead of connectionsRouter: the owner sees
 *     and revokes the accounts their agents connected (secrets audit 2026-10-09, F2).
 *   v1.1.0 — 2026-10-09 — Mounts oauthRoundsRouter: the owner confirms a sign-in round an agent
 *     started (secrets audit 2026-10-09, chapter 2).
 *   v1.0.0 — 2026-09-29 — Moved from routes-loader.ts, unchanged.
 */
import type express from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { connectionsRouter } from '../routes/connections.js';
import { refineryRouter } from '../routes/refinery.js';
import { mcpServersRouter } from '../routes/mcp-servers.js';
import { oauthRoundsRouter } from '../routes/oauth-rounds.js';
import { connectionsAgentsRouter } from '../routes/connections-agents.js';
import { connectionsWaitingRouter } from '../routes/connections/waiting.js';
import { connectionsRepliesRouter } from '../routes/connections-replies.js';
import { connectionFilesRouter } from '../routes/connections-files.js';
import { contentRouter } from '../routes/content.js';

export function mountOutboundRouters(app: express.Express, config: AimeatConfig, storage: Storage): void {
  app.use(connectionsAgentsRouter(config, storage)); // the owner sees and revokes their agents' connections
  app.use(connectionsWaitingRouter(config, storage)); // the posts that wait on a person's accounts, and the answer
  app.use(connectionsRepliesRouter(config, storage)); // replies to a published item; media a provider fetches
  app.use(connectionsRouter(config, storage));  // TARGET-057: outbound connections + delegations
  app.use(connectionFilesRouter(config, storage)); // a connected SharePoint: a file as text, stored, written
  app.use(refineryRouter(config, storage));     // the refinery: a mail pipeline run on the node
  app.use(contentRouter(config, storage));      // content classes: facts, descriptions, classes, OWL
  app.use(mcpServersRouter(config, storage));   // the remote MCP servers this node connects OUT to
  app.use(oauthRoundsRouter(config, storage));  // the owner confirms a sign-in round an agent started
}
