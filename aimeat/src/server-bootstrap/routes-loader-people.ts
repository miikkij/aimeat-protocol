/**
 * @file src/server-bootstrap/routes-loader-people.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routers for what people do with each other through their AIs: asking someone who
 *   knows, a shared matter, a correction as a rule, and a leaving person's handover. A pure move out of
 *   routes-loader.ts (max-file-lines): the one call there stands where the five mounts stood, after the
 *   secrets and before the app grants, so what matches first is unchanged.
 * @structure mountPeopleRouters(app, config, storage)
 * @version-history
 *   v1.0.0 — 2026-12-24 — Moved from routes-loader.ts.
 */
import type express from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { helpRouter } from '../routes/help/help.js';
import { helpAdminRouter } from '../routes/help/admin.js';
import { mattersRouter } from '../routes/matters/matters.js';
import { learnedRulesRouter } from '../routes/learned-rules/learned-rules.js';
import { handoverRouter } from '../routes/handover/handover.js';

export function mountPeopleRouters(app: express.Express, config: AimeatConfig, storage: Storage): void {
  app.use(helpRouter(config, storage)); // Ask someone who knows (/v1/help/*)
  app.use(helpAdminRouter(config, storage)); // its reports for operators (/v1/admin/help/*)
  app.use(mattersRouter(config, storage)); // one thing two people settle together (/v1/matters)
  app.use(learnedRulesRouter(config, storage)); // a correction as a rule for every AI of the person (/v1/learned-rules)
  app.use(handoverRouter(config, storage)); // a leaving person's handover (/v1/handover, /v1/organisms/:id/handover, /v1/admin/handover)
}
