/**
 * @file src/server-bootstrap/routes-loader-people.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routers for what people do with each other through their AIs: asking someone who
 *   knows, a shared matter, a correction as a rule, a leaving person's handover, and how members' work
 *   reaches their team. A pure move out of
 *   routes-loader.ts (max-file-lines): the one call there stands where the five mounts stood, after the
 *   secrets and before the app grants, so what matches first is unchanged.
 * @structure mountPeopleRouters(app, config, storage)
 * @version-history
 *   v1.5.0 — 2026-12-24 — aiPermissionRouter: the permission to use AI on an organism's material (routes/organisms/ai-permission.ts).
 *   v1.4.0 — 2026-12-24 — teamToolsRouter: the apps a team uses (routes/organisms/team-tools.ts).
 *   v1.3.0 — 2026-12-24 — teamHandoversRouter: work between teams (routes/organisms/team-handovers.ts).
 *   v1.2.0 — 2026-12-24 — teamUnitRouter: a team and the unit it belongs to (routes/organisms/team-unit.ts).
 *   v1.1.0 — 2026-12-24 — teamWorkRouter: a team's proposals and its start message (routes/organisms/team-work.ts).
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
import { teamWorkRouter } from '../routes/organisms/team-work.js';
import { teamUnitRouter } from '../routes/organisms/team-unit.js';
import { teamHandoversRouter } from '../routes/organisms/team-handovers.js';
import { teamToolsRouter } from '../routes/organisms/team-tools.js';
import { aiPermissionRouter } from '../routes/organisms/ai-permission.js';

export function mountPeopleRouters(app: express.Express, config: AimeatConfig, storage: Storage): void {
  app.use(helpRouter(config, storage)); // Ask someone who knows (/v1/help/*)
  app.use(helpAdminRouter(config, storage)); // its reports for operators (/v1/admin/help/*)
  app.use(mattersRouter(config, storage)); // one thing two people settle together (/v1/matters)
  app.use(learnedRulesRouter(config, storage)); // a correction as a rule for every AI of the person (/v1/learned-rules)
  app.use(handoverRouter(config, storage)); // a leaving person's handover (/v1/handover, /v1/organisms/:id/handover, /v1/admin/handover)
  app.use(teamWorkRouter(config, storage)); // how members' work reaches their team (/v1/teams/:id/proposals, /start-message)
  app.use(teamUnitRouter(config, storage)); // a team and the unit it belongs to (/v1/teams/:id/unit)
  app.use(teamHandoversRouter(config, storage)); // work from one team to another (/v1/teams/:id/handovers)
  app.use(teamToolsRouter(config, storage)); // the apps a team uses (/v1/teams/:id/tools)
  app.use(aiPermissionRouter(config, storage)); // which AI may have an organism's material (/v1/organisms/:id/ai-permission)
}
