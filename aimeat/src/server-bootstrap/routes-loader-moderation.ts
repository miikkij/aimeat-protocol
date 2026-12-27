/**
 * @file src/server-bootstrap/routes-loader-moderation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routers of moderation: the reports on content, the moderators' reading and decisions,
 *   and the appeals. A pure move out of routes-loader.ts (max-file-lines): the one call there stands where
 *   the three mounts stood, so what matches first is unchanged.
 * @structure mountModerationRouters(app, config, storage)
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from routes-loader.ts.
 */
import type express from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { flagsRouter } from '../routes/flags.js';
import { moderationRouter } from '../routes/moderation/moderation.js';
import { appealsRouter } from '../routes/appeals.js';

export function mountModerationRouters(app: express.Express, config: AimeatConfig, storage: Storage): void {
  app.use(flagsRouter(config, storage)); // a report on content (/v1/flags)
  app.use(moderationRouter(config, storage)); // a moderator reads and decides, anybody reports (/v1/moderation, /v1/reports)
  app.use(appealsRouter(config, storage)); // an owner's appeal against a decision (/v1/appeals)
}
