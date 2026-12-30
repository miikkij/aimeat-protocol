/**
 * @file src/routes/instances/install.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Package install route — the HTTP door onto services/packages/install/package-install.ts. The work
 *   itself (dry_run validation, component registration, @activate-cron firing, rollback on failure)
 *   lives in the service, so this door and the MCP tool run the same code.
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   v1.16.1 — 2026-12-06 — A set install's next step names GET /v1/instances, the one list of set installs.
 *   v1.16.0 — 2026-12-05 — A set install answers `set_id`, `continued`, `places` (each shared place and
 *     workspace it made, with where to open it), `fill` and `next_step` (services/install/set-view.ts).
 *   v1.15.0 — 2026-12-05 — `dependency_instances` names the copy of each package the package names to use;
 *     409 DEPENDENCY_CHOICE_NEEDED carries `choices`. `new_install_name` installs a set a second time,
 *     separately, under that name (bundle-owner.ts).
 *   v1.14.0 — 2026-12-05 — The install takes the federation peers and answers `dependencies`: the packages
 *     this one names in expects.packages, the copy its apps use, and which it installed (package-dependencies.ts).
 *   v1.13.0 — 2026-10-29 — The answer names each extension component installed switched off and waiting
 *     for an operator, `extension_code_awaiting_operator` (secaudit2026oct26 round 8c).
 *   v1.12.1 — 2026-10-10 — An INSTALL_FAILED answer keeps its sentence past the 500 filter, with
 *     key-shaped text taken out (secrets audit 2026-10-09, d4).
 *   v1.12.0 — 2026-10-04 — The body takes `grant_apps` and the 201 answer carries `app_grants`: the
 *     owner's grant recorded for each app the install approved (package-install-requests.ts).
 *   v1.11.0 — 2026-10-02 — A package that carries an install bundle installs as a set for the caller's
 *     owner: its packages, organisms and workspaces (services/install-bundle-owner.ts); the body takes
 *     `organism_names`, and `config` is per package group. Package sale design, phase 4.
 *   v1.10.0 — 2026-10-01 — The 201 answer carries `agents_proposed`: the package's agents, each waiting
 *     for the owner's approval (services/app-agent-propose.ts).
 *   v1.9.0 — 2026-09-30 — The 201 answer carries `warnings` when the install left out a skill because
 *     the owner has one of that name of their own (services/component/package-skill-component.ts).
 *   v1.8.0 — 2026-09-28 — The body takes `mode` (managed | editable) and `config` (each part's config),
 *     handed to the service unchanged.
 *   v1.7.0 — 2026-09-25 — An agent or an app grant lacking the words a memory part needs gets 202 and
 *     a request for the owner instead of 403 (services/packages/install/package-install-requests.ts installOrRequest).
 *   v1.6.0 — 2026-09-24 — The session's roles and scopes go to installPackage, which asks them for a
 *     package whose memory component writes into the owner's memory.
 *   v1.5.0 — 2026-09-14 — requireLocalSession, as on every other instance door: the install files
 *     the instance under `req.auth.owner`, which a federated session carries as the local part of
 *     the visitor's HOME name.
 *   v1.4.1 — 2026-09-12 — resolveGhii takes the node rather than a fallback identity from here, so
 *     an owner session can no longer file the install under the bare account name. The `sub` still
 *     handed to installPackage is a different thing: the principal recorded on the schedules the
 *     manifest brings. wish-identity-gate-sees-resolveghii.
 *   v1.4.0 — 2026-08-23 — The body moved to services/packages/install/package-install.ts so the node's own MCP
 *     surface can install too. Pure extraction: same statuses, same messages, same shape.
 *   v1.3.0 — 2026-08-16 — Manifest schedules go through services/extension-schedules.ts, the one
 *     builder every install door now shares. The hand-built copy here left out `ownerScope`, without
 *     which the job refuses at run time.
 *   v1.2.0 — 2026-08-15 — A PRIVATE package is refused here the way it already was on every read
 *     door. Install asked only "is it published", so any registered owner could install another
 *     owner's private package and have its components registered under their own identity, while
 *     GET, versions and export answered them 404. E2E test-quality audit finding A21.
 *   v1.1.0 — 2026-08-10 — Passes node config to registerComponent (the extension builder needs it).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/instances.ts (max-file-lines)
 */

import { routeText } from '../../utils/uri-decode.js';
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireLocalSession } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { installOrRequest, requestedBody } from '../../services/packages/install/package-install-requests.js';
import { resolveGhii } from '../../utils/ghii-resolver.js';
import type { Scheduler } from '../../services/scheduler.js';
import { actCallerOf } from './install-requests.js';
import type { PeerInfo } from '../../services/federation.js';
import { bundleInstallOf, installSetForOwner } from '../../services/install/bundle-owner.js';
import { keepErrorMessage } from '../../middleware/internal-error-text.js';
import { redactCredentialText } from '../../utils/redact-credentials.js';

export function registerInstallRoutes(
  router: Router,
  config: AimeatConfig,
  storage: Storage,
  scheduler?: Scheduler,
  peers: Map<string, PeerInfo> = new Map(),
): void {
  // POST /v1/packages/:groupId/install — Install package as instance.
  //
  // A22 (E2E test-quality audit). Installing REGISTERS things under the caller's identity — an app,
  // a cortex, an extension, and any @activate cron the manifest declares — so it is a write with a
  // long tail, and it asked for no permission at all. `packages:write` is that permission: it says
  // on the consent screen what this actually is, instead of arriving inside whatever single scope an
  // owner happened to approve. Owner sessions are waved through by requireScope, so the Packages tab
  // and the gallery installs are untouched; the word is in GRANDFATHERED_SCOPES, so every agent and
  // every live app grant already carries it and nothing in flight breaks.
  router.post('/v1/packages/:groupId/install', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
    const groupId = routeText(req.params.groupId);
    const owner = req.auth!.owner;
    const ownerGhii = await resolveGhii(storage, owner, config);

    const {
      label, version, dry_run: dryRun, mode, config: installConfig, organism_names: organismNames, grant_apps: grantApps,
      dependency_instances: dependencyInstances, new_install_name: newInstallName,
    } = req.body ?? {};
    if (grantApps !== undefined && typeof grantApps !== 'boolean') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'grant_apps is true (approve the apps now) or false (each app asks on its first visit).'));
      return;
    }

    // A package that carries an install bundle is a set: its packages, its organisms and workspaces,
    // for this owner (services/install/bundle-owner.ts). `config` is then per package group.
    if (await bundleInstallOf({ storage, config, peers }, groupId, owner)) {
      const set = await installSetForOwner({ storage, config, peers, scheduler }, actCallerOf(req, owner, ownerGhii), {
        groupId, config: installConfig, organismNames, dryRun: dryRun === true, grantApps,
        ...(newInstallName !== undefined ? { newInstallName } : {}),
      });
      if (!set.ok) {
        res.status(set.status).json(error(config.nodeId, set.code, set.message, set.status, set.problems ? { problems: set.problems } : undefined));
        return;
      }
      if (set.kind === 'set-plan') { res.json(success(config.nodeId, { set: true, ...set.plan })); return; }
      if (set.kind === 'set-waiting') {
        res.status(202).json(success(config.nodeId, { set: true, status: 'awaiting_owner', record: set.record, requests: set.requests }));
        return;
      }
      // `places`: what the install made and how it stands; `next_step`: what the person's AI does next
      // (services/install/set-view.ts). `continued`: the owner had this install already, and nothing was made twice.
      res.status(201).json(success(config.nodeId, {
        set: true, record: set.record, set_id: set.state.set_id, continued: set.continued, places: set.state.places, fill: set.state.fill, next_step: set.state.next_step,
        ...(set.warnings.length ? { warnings: set.warnings } : {}), ...(set.agents_proposed.length ? { agents_proposed: set.agents_proposed } : {}),
      }, [{ description: 'What your set installs made and how they stand (`sets`)', method: 'GET', url: '/v1/instances' }]));
      return;
    }

    const out = await installOrRequest(
      { storage, config, scheduler, peers },
      actCallerOf(req, owner, ownerGhii),
      { groupId, label, version, dryRun: dryRun === true, mode, config: installConfig, grantApps, dependencyInstances },
    );

    if (!out.ok) {
      // INSTALL_FAILED is a sentence the install wrote for the installer: which component was refused
      // and whether the rollback was complete. It is kept past the 500 filter
      // (middleware/internal-error-text.ts), with any key-shaped text a component's own error carried
      // taken out (secrets audit 2026-10-09, d4).
      const envelope = error(config.nodeId, out.code, out.code === 'INSTALL_FAILED' ? redactCredentialText(out.message) : out.message,
        out.status, 'choices' in out && out.choices ? { choices: out.choices } : undefined);
      res.status(out.status).json(out.code === 'INSTALL_FAILED' ? keepErrorMessage(envelope) : envelope);
      return;
    }

    if (out.kind === 'dry-run') {
      res.json(success(config.nodeId, out.preview));
      return;
    }

    // Accepted, not done: the owner decides. The request's own door is where it can be read.
    if (out.kind === 'requested') {
      res.status(202).json(success(config.nodeId, requestedBody(out), [
        { description: 'Where this request stands', method: 'GET', url: `/v1/package-install-requests/${out.request.id}` },
      ]));
      return;
    }

    // `warnings` names a skill the install left out because the owner has one of that name of their own.
    // `agents_proposed`: the agents the package's apps bring, each now waiting on the owner's open items.
    res.status(201).json(success(config.nodeId, {
      ...out.instance,
      ...(out.warnings.length ? { warnings: out.warnings } : {}),
      ...(out.agentsProposed?.length ? { agents_proposed: out.agentsProposed } : {}),
      // The owner's grant recorded for each app the install registered, when the install approved them.
      ...(out.appGrants ? { app_grants: out.appGrants } : {}),
      // Extension components installed switched off, each waiting for an operator's one press (install role operator).
      ...(out.awaitingOperator ? { extension_code_awaiting_operator: out.awaitingOperator } : {}),
      // The packages this one names in expects.packages: the owner's copy its apps use, and which this install installed.
      ...(out.dependencies ? { dependencies: out.dependencies } : {}),
    }, [
      { description: 'View instance', method: 'GET', url: `/v1/instances/${out.instance.id}` },
      { description: 'Check component status', method: 'GET', url: `/v1/instances/${out.instance.id}/status` },
    ]));
  });
}
