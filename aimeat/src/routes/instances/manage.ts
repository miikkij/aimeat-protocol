/**
 * @file src/routes/instances/manage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Instance management routes — list instances, live-hash component status,
 *   check-update diff, instance details, and instance removal (optional component cleanup).
 *   Extracted from src/routes/instances.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 — Another account's install reads as one that does not exist, also in its component status
 *     (consumer accounts phase 3).
 *   2026-12-26 — GET /:id/status stores every changed flag in one write, and only while the component
 *     list is the one it read (security review portion 73, F-985e55582c).
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   v1.12.0 — 2026-12-25 — POST /v1/instances/check-updates says `no_source` on a node that exchanges no packages;
 *     it answered checked: 0 alone.
 *   v1.11.0 — 2026-12-05 — GET /v1/instances carries `sets`: the caller's set installs with what each
 *     made and how it stands (services/install/set-view.ts).
 *   v1.10.0 — 2026-12-05 — DELETE /v1/instances/:id runs services/packages/install/package-remove.ts, which
 *     refuses with 409 PACKAGE_NEEDED (and `dependents`) while another install uses this one as its copy of
 *     a package it declares (wish-a-package-install-reuses-an-extension-the-same-author-s-earl).
 *   v1.9.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): packages:read on GET /v1/instances, GET /v1/instances/:id/status, GET /v1/instances/:id; packages:write on GET /v1/instances/:id/check-update. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.8.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.7.0 — 2026-10-05 — PATCH turns automatic updates on only for the owner in person or an agent
 *     holding packages:install-code (secaudit 2026-10, PKG-12).
 *   v1.6.0 — 2026-10-02 — GET /v1/instances/:id carries `approval`: what the install was approved to do
 *     and by whom (services/packages/install/package-approvals.ts). DELETE removes that record with the install.
 *   v1.5.0 — 2026-09-30 — DELETE with removeComponents removes a skill component only when this
 *     instance published it (services/component/package-skill-component.ts).
 *   v1.4.0 — 2026-09-28 — PATCH /v1/instances/:id (label, auto_update) and POST /v1/instances/check-updates
 *     (services/packages/peer/package-upstream-refresh.ts), install packages phase 3.
 *   v1.3.0 — 2026-09-28 — POST /v1/instances/:id/fork: a managed install becomes editable in place and
 *     stops receiving updates (services/managed-install/package-managed.ts).
 *   v1.2.0 — 2026-09-14 — requireLocalSession on every door. Each one compares `instance.owner`
 *     against `req.auth.owner`, and a federated login mints that as the local part of the visitor's
 *     HOME name — so a visitor read, updated and removed the instances of whoever here shares it.
 *   v1.1.1 — 2026-09-12 — The three resolveGhii calls take the node instead of `req.auth!.sub`, so
 *     the coordinate an instance is compared against can no longer be the bare account name.
 *     wish-identity-gate-sees-resolveghii.
 *   v1.1.0 — 2026-09-08 — GET /:id/status answers with the customizedAt it just wrote, not the one
 *     read before the write.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/instances.ts (max-file-lines)
 */

import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireLocalSession } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery } from '../../middleware/single-query.js';
import {
  fetchComponentContent,
  computeHash,
} from '../../services/component/registrar.js';
import { resolveGhii } from '../../utils/ghii-resolver.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { planInstanceUpdate } from '../../services/packages/install/package-update-plan.js';
import { forkPackageInstance, setPackageInstance } from '../../services/managed-install/package-managed.js';
import { refreshInstalledPackages, hasPackageSource, NO_PACKAGE_SOURCE } from '../../services/packages/peer/package-upstream-refresh.js';
import type { PeerInfo } from '../../services/federation.js';
import { listInstancesFor } from '../../services/packages/compose/package-read.js';
import { approvalOf } from '../../services/packages/install/package-approvals.js';
import { INSTALL_CODE_SCOPE } from '../../services/managed-install/scope.js';
import { refuseOtherAccountsInstance } from '../../services/managed-install/instance-known-to.js';
import { removePackageInstance } from '../../services/packages/install/package-remove.js';
import { isOwnerInPerson } from '../../auth/effective-scopes.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { operatorOverride } from '../../services/operator/override.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { ownerSetInstalls } from '../../services/install/set-view.js';

// ── Register instance management routes ───────────────────────────────

export function registerManageRoutes(
  router: Router,
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo> = new Map(),
): void {
  // GET /v1/instances — List my instances
  router.get('/v1/instances', requireAuth(), requireRestScope('packages:read'), requireLocalSession(), singleQuery(config.nodeId, 'status', 'packageGroupId'), async (req, res) => {
    const owner = req.auth!.owner;
    const status = req.query.status as string | undefined;
    const packageGroupId = req.query.packageGroupId as string | undefined;
    const limit = parseInt(req.query.limit as string ?? '50', 10) || 50;
    const offset = parseInt(req.query.offset as string ?? '0', 10) || 0;

    const result = await listInstancesFor(storage, owner, { packageGroupId, status, limit, offset });

    // `sets`: the caller's set installs, each with the shared places and workspaces it made, how many
    // example rows are left and what its removal would take (services/install/set-view.ts). On the
    // first page only, and for every package or the one asked for.
    const sets = offset === 0 && (!status || status === 'installed')
      ? (await ownerSetInstalls({ storage, config }, owner)).filter(s => !packageGroupId || s.group_id === packageGroupId) : [];
    res.json(success(config.nodeId, { instances: result.instances, total: result.total, ...(sets.length ? { sets } : {}) }));
  });

  // GET /v1/instances/:id/status — Component status with live hash comparison
  // (Must be before the generic GET /v1/instances/:id)
  router.get('/v1/instances/:id/status', requireAuth(), requireRestScope('packages:read'), requireLocalSession(), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;

    const instance = await storage.getInstance(id);
    if (!instance) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Instance not found: ${id}`));
      return;
    }
    if (instance.owner !== owner) {
      const refused = await refuseOtherAccountsInstance(storage, owner, id, 'Only the instance owner can view component status');
      res.status(refused.status).json(error(config.nodeId, refused.code, refused.message));
      return;
    }

    const ownerGaii = await resolveGhii(storage, owner, config);

    // Live hash comparison: fetch current content and compare
    const components = await Promise.all(
      instance.installedComponents.map(async (ic) => {
        const currentContent = await fetchComponentContent(
          storage, ic.type, ic.registeredAs, ownerGaii,
        );

        let currentHash: string | null = null;
        let customized = ic.customized;
        // Answered from the value that was just written, not from the record read before the
        // write: until 2026-09-08 the call that DETECTED an edit reported customizedAt as undefined
        // and only the next call carried it (e2e-package-components).
        let customizedAt = ic.customizedAt;

        if (currentContent !== null) {
          currentHash = computeHash(currentContent);
          customized = currentHash !== ic.originalHash;
          if (customized !== ic.customized) customizedAt = customized ? new Date().toISOString() : undefined;
        }

        return {
          componentId: ic.componentId,
          type: ic.type,
          registeredAs: ic.registeredAs,
          status: currentContent !== null ? 'active' : 'missing',
          originalHash: ic.originalHash,
          currentHash,
          customized,
          customizedAt,
        };
      }),
    );

    // One write for every flag that changed, and only while the list is the one read above: an update
    // that finished in between keeps its list, and the next status read finds the edits again.
    if (components.some((c, i) => c.customized !== instance.installedComponents[i]!.customized)) {
      await storage.updateInstance(id, {
        installedComponents: instance.installedComponents.map((ic, i) => ({ ...ic, customized: components[i]!.customized, customizedAt: components[i]!.customizedAt })),
        updatedAt: new Date().toISOString(),
      }, { installedComponents: instance.installedComponents })
        .catch(err => { logger.warn('GET /v1/instances/:id/status: non-critical', { error: String(err) }); });
    }

    res.json(success(config.nodeId, { components }));
  });

  // GET /v1/instances/:id/check-update — Check for available updates
  // (Must be before the generic GET /v1/instances/:id)
  router.get('/v1/instances/:id/check-update', requireAuth(), requireRestScope('packages:write'), requireLocalSession(), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;

    const ownerGhii = await resolveGhii(storage, owner, config);
    const out = await planInstanceUpdate({ storage }, { owner, ownerGhii }, id);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, out.plan));
  });

  // GET /v1/instances/:id — Get instance details
  router.get('/v1/instances/:id', requireAuth(), requireRestScope('packages:read'), requireLocalSession(), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;

    const instance = await storage.getInstance(id);
    if (!instance) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Instance not found: ${id}`));
      return;
    }

    // Must be owner or operator; the operator reading another person's install writes the operator trail.
    if (instance.owner !== owner
      && !(await operatorOverride(storage, config, req.auth, { ownerOf: instance.owner, area: 'instance', action: 'read', subject: id }))) {
      const refused = await refuseOtherAccountsInstance(storage, owner, id, 'Only the instance owner can read it');
      res.status(refused.status).json(error(config.nodeId, refused.code, refused.message));
      return;
    }

    // What the install was approved to do, and by whom (services/packages/install/package-approvals.ts); null for an
    // install made before approvals were recorded.
    const approval = await approvalOf(storage, id);
    res.json(success(config.nodeId, { ...instance, approval }, [
      { description: 'Check component status', method: 'GET', url: `/v1/instances/${id}/status` },
      { description: 'Check for updates', method: 'GET', url: `/v1/instances/${id}/check-update` },
    ]));
  });

  // PATCH /v1/instances/:id — the owner's label for an install, and whether the daily package check
  // updates it by itself (services/managed-install/package-managed.ts).
  router.patch('/v1/instances/:id', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const out = await setPackageInstance(storage, {
      owner: req.auth!.owner,
      mayInstallCode: isOwnerInPerson(req.auth!) || scopeIsCovered(req.auth!.scopes ?? [], INSTALL_CODE_SCOPE),
    }, req.params.id as string, { label: body.label, autoUpdate: body.auto_update });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, out.instance));
  });

  // POST /v1/instances/check-updates — bring the caller's own installs up to what their sources serve
  // now: a newer version is pulled, an install with auto-update on is updated, the rest are reported
  // (services/packages/peer/package-upstream-refresh.ts). The daily core job runs the same for every owner.
  router.post('/v1/instances/check-updates', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
    // Nothing to check is an answer here, because the page goes on to compare with the versions this node
    // has; it says why, so nobody reads 0 as "everything is current".
    if (!(await hasPackageSource(storage, config))) {
      res.json(success(config.nodeId, { checked: 0, outcomes: [], no_source: true, note: NO_PACKAGE_SOURCE }));
      return;
    }
    const outcomes = await refreshInstalledPackages({ storage, config, peers }, { owner: req.auth!.owner }, { notify: false });
    res.json(success(config.nodeId, { checked: outcomes.length, outcomes }));
  });

  // POST /v1/instances/:id/fork — A managed install becomes the owner's own editable copy, in place.
  // Every address and record stays; the package's updates stop (services/managed-install/package-managed.ts).
  router.post('/v1/instances/:id/fork', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
    const id = req.params.id as string;
    const out = await forkPackageInstance(storage, { owner: req.auth!.owner }, id);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, out.instance, [
      { description: 'View instance', method: 'GET', url: `/v1/instances/${id}` },
    ]));
  });

  // DELETE /v1/instances/:id — Remove instance
  router.delete('/v1/instances/:id', requireAuth(), requireLocalSession(), requireScope('packages:write'), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;
    const ownerGaii = await resolveGhii(storage, owner, config);

    const removeComponents = !!(req.body?.removeComponents ?? req.query.removeComponents === 'true');
    // One removal for the route and the install's rollback; refused while another install uses this
    // one as its copy of a package it declares (services/packages/install/package-remove.ts).
    const { roles, scopes = [], federated, app } = req.auth!;
    const out = await removePackageInstance({ storage, config },
      { owner, ownerGhii: ownerGaii, sub: resolveIdentity(req.auth!, config.nodeId), roles, scopes, federated, app }, id, { removeComponents });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.dependents ? { dependents: out.dependents } : undefined));
      return;
    }

    res.json(success(config.nodeId, {
      removed: true,
      id,
      ...(removeComponents ? { componentsRemoved: out.componentsRemoved } : {}),
      ...(out.keptRecords ? { kept_records: out.keptRecords } : {}),
    }, [
      { description: 'List instances', method: 'GET', url: '/v1/instances' },
    ]));
  });
}
