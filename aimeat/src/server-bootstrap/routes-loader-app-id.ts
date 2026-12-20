/**
 * @file src/server-bootstrap/routes-loader-app-id.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routers addressed by an app's stable id, /v1/apps/{appId}/…: its own space, moving it
 *   to another owner, its organism, and its roles in Central services. A pure move out of
 *   routes-loader.ts (max-file-lines): the one call there stands where the four mounts stood, before
 *   every /v1/apps/:owner/:filename router, so what matches first is unchanged.
 * @structure mountAppIdRouters(app, config, storage)
 * @version-history
 *   v1.0.0 — 2026-12-20 — Moved from routes-loader.ts, with appMscRolesRouter (routes/apps/msc-roles.ts).
 */
import type express from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { appSpaceRouter } from '../routes/apps/app-space.js';
import { appTransferRouter } from '../routes/apps/transfer.js';
import { appOrganismRouter } from '../routes/apps/organism.js';
import { appMscRolesRouter } from '../routes/apps/msc-roles.js';

export function mountAppIdRouters(app: express.Express, config: AimeatConfig, storage: Storage): void {
  app.use(appSpaceRouter(config, storage));       // an app's own space, /v1/apps/{appId}/space — before every /v1/apps/:owner/:filename router
  app.use(appTransferRouter(config, storage));    // moving an app to another owner, /v1/apps/{appId}/transfer and /v1/me/app-offers
  app.use(appOrganismRouter(config, storage));    // an organism's app, /v1/apps/{appId}/organism and /v1/organisms/{id}/app-bindings
  app.use(appMscRolesRouter(config, storage));    // an app's roles in Central services, /v1/apps/{appId}/msc-roles
}
