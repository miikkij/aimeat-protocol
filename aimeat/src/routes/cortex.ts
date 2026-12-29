/**
 * @file cortex.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST routes for the Cortex extension system — install (POST), idempotent
 *   upsert/redeploy (PUT), inspect, activate/deactivate, visibility, prompts/ontology/export,
 *   uninstall (DELETE), and public lib-file serving. Cortex extensions materialise schemas,
 *   prompts, actions, boards, ontologies, seed-data, and browser lib bundles.
 * @structure cortexRouter() — all /v1/cortex* routes; activateExtension()/deactivateExtension() — init helpers;
 *   upsertCortex() (services/cortex/upsert.ts): the redeploy, shared with aimeat_cortex_install
 *   update:true; cortexLibUrls() (services/cortex/lib-urls.ts): each lib's address.
 * @usage app.use(cortexRouter(config, storage)) in server.ts
 * @version-history
 *   2026-12-29 — Activating an active cortex also answers code_loaded: false and how new code is shipped
 *     (services/cortex/already-active.ts, curated appdev pitfall cortex-register-reactivate).
 *   2026-12-28 — The answer of a visibility change names the boards that opened with it and the parts that
 *     stayed closed (security review portion 87, C-1).
 *   2026-12-28 — A library request tells the holder question the name in the address, so a freed plain name
 *     that another account's library answers asks too (security review portions 85 and 86, F-3).
 *   2026-12-27 — A cortex the caller may not see is named in the 404 as the caller wrote it, so a stored
 *     name is not told (consumer accounts phase 5).
 *   2026-12-27 — An operator's switch-off or delete of somebody's cortex is kept as a decision, and the switch-on asks it (consumer accounts phase 5).
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-26 — `used_by` names the apps the app list shows the caller (security review portion 63, CB1).
 *   2026-12-26 — GET /v1/cortex answers `owner`, `full_name` and `stored_name` on each row, as the detail does.
 *   2026-12-25 — GET /:name/libs/:libFile answers every failed read with one sentence, so the address does
 *     not say that a private cortex exists (consumer accounts phase 1, row 7).
 *   2026-12-25 — POST /v1/cortex/:name/visibility answers 403 BOARD_QUOTA when the cortex's boards would
 *     pass the account's number of public boards (services/cortex/parts.ts).
 *   2026-12-25 — A plain cortex name in a published app's prompts, ontology and detail request is read
 *     for the app's owner (services/component-address/app-name-context.ts).
 *   2026-12-25 — Activate, deactivate, uninstall, visibility and export answer another account's private
 *     cortex as a missing name, 404 NOT_FOUND; one the caller may read stays 403
 *     (services/cortex/lifecycle.ts notYoursRefusal).
 *   2026-12-20 — DELETE /v1/cortex/:name takes `force` (body `force: true` or `?force=true`) and answers
 *     409 CORTEX_IN_USE with `details` (apps, app_names) while published apps load the cortex
 *     (services/cortex/lifecycle.ts deleteCortex).
 *   2026-12-19 — GET /:name/libs/:libFile serves a file as its extension says (a script, a stylesheet,
 *     JSON, a WebAssembly module from its base64 text), and an operator's presigned address takes a
 *     library for the node's shelf (services/cortex-record/library.ts).
 *   2026-12-14 — POST /v1/cortex mode presigned asks the publish gate and the upload address carries the
 *     answer, so an app grant's cortex ZIP waits for the owner's approval as its inline install does.
 *   2026-11-13 — upsertCortex (from ./cortex/upsert.ts) and cortexLibUrls move unchanged to
 *     services/cortex/, so mcp/cortex.ts imports no route file (structure programme 2026-11, unit 2).
 *   2026-11-13 — activateExtension is re-exported from services/cortex/activation.ts, where the
 *     activation logic moved from ./cortex/activation.ts (structure programme 2026-11, unit 4).
 *   2026-10-29 — A lib request from an app that loaded the name from an earlier holder answers 404 until
 *     the app's owner allowed the new holder (services/cortex-holder-change.ts; secaudit2026oct26 round 8c).
 *   2026-10-25 — Names live in the owner's namespace (services/component-address.ts): `:name` takes
 *     `<owner>/<name>` encoded as one segment, the alias of a bare record, or a bare name (reads take the
 *     bare record first, the managing routes the caller's own); GET /v1/cortex/:owner/:name/libs/:libFile serves a namespaced cortex's file;
 *     lib_urls carry that address (owner namespaces wish, secaudit2026oct22).
 *   2026-10-25 — GET /:name/versions asks canSeeCortex like the detail read, so another owner's private
 *     cortex answers the same 404 as a missing name (secaudit2026oct22).
 *   2026-10-18 — POST /v1/cortex, PUT /v1/cortex/:name (a new name) and POST /v1/cortex/:name/visibility
 *     ask the publish gate: a cortex made public by an agent without publish:public stays private and
 *     the answer is 202 with `publish_request` (services/cortex-visibility.ts; plan doc-mvcn6c7e4e5q, V4).
 *     The install answers say the cortex's `visibility`.
 *   2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): catalogue:read on GET /v1/cortex/:name, GET /v1/cortex/:name/prompts, GET /v1/cortex/:name/prompts/:promptName, GET /v1/cortex/:name/ontology. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   2026-10-05 — POST /v1/cortex with mode presigned answers the upload offer for a cortex ZIP
 *     (services/cortex-upload-offer.ts), as POST /v1/extensions does (secaudit 2026-10, M3).
 *   v1.8.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.7.0 — 2026-09-27 — GET /v1/cortex/:name and its /export call services/cortex-read.ts, which
 *     aimeat_cortex_list calls too for `name` and `include_source`. The answers are unchanged.
 *   v1.6.3 — 2026-09-26 — The caller is built with this node's id, so it carries the resolved
 *     identity an activation publishes a cortex's actions under (secaudit 2026-09, R3 7c).
 *   v1.6.2 — 2026-09-24 — upsertCortex() and CortexUpsertResult moved to ./cortex/upsert.ts and are
 *     re-exported from here (pure move, max-file-lines).
 *   v1.6.1 — 2026-09-13 — upsertCortex refuses a lib component with no content (INVALID_MANIFEST,
 *     naming the file) before anything is written, on create and on replace, as installCortex does.
 *   v1.6.0 — 2026-09-13 — The install and upsert answers carry `lib_urls`, each lib's absolute address
 *     keyed by filename. The address follows the record's name, and nothing said which name, so an
 *     author guessed the script src and a wrong guess was an app that loaded nothing. The PUT body
 *     moves unchanged into upsertCortex(), which aimeat_cortex_install calls with update:true: the
 *     tool could only create, and told an MCP-only agent to use this route.
 *   v1.5.0 — 2026-09-05 — The four detail reads and the list ask canSeeCortex. `visibility` was a
 *     field this file stored, showed on every read and enforced on none: any signed-in principal
 *     read the full component map, prompts, ontology and activation artifacts of another owner's
 *     PRIVATE cortex by name, and `?visibility=private` on the list returned everyone's, because the
 *     query string went to storage as a filter with nobody asking whose. Not a scope word — the
 *     question is whose, and the rule (services/cortex-lifecycle.ts) has a third answer a naive
 *     owner fence misses: the bundled cortexes are seeded as system@<nodeId> and default to
 *     private, so they stay readable by everyone. A refused read is the same 404 a missing name
 *     gets. GET /:name/libs/:libFile is deliberately untouched: it is the address a <script> tag
 *     loads, it carries no credential by construction, and it already serves only ACTIVE cortexes.
 *   v1.4.0 — 2026-09-03 — used_by on the list, versions on the detail and GET /:name/versions; a lib address may pin a version (name@version, served immutably); PUT refreshes the dependency map and snapshots the version.
 *   v1.3.0 — 2026-08-11 — Install, activate, deactivate and uninstall call
 *     services/cortex-lifecycle.ts, which the MCP tools call too. Each of the four had a second
 *     copy in mcp/cortex.ts doing something different; the service header says what. What stays
 *     here is the envelope and the hints. PUT /v1/cortex/:name is untouched and still holds its own
 *     copy of the manifest parse and the namespace check.
 *   v1.2.0 — 2026-07-10 — Security (TARGET-020): per-resource ownership guard on activate,
 *     deactivate, DELETE and export — owner sessions bypass requireScope, so without it any signed-in
 *     owner could destroy (or, in the community namespace, replace) another owner's extension.
 *   v1.1.0 — 2026-06-05 — Add PUT /v1/cortex/:name idempotent upsert: redeploy in place with no
 *     live gap (libs swapped, never deleted-then-recreated), re-runs init on an active cortex,
 *     and never consumes a quota slot when updating an existing cortex.
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope, requireAnyScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { cortexCallerOf } from './cortex/caller.js';
import { isOperatorCaller, operatorOverride } from '../services/operator/override.js';
import {
  installCortex, activateCortex, deactivateCortex, deleteCortex, canSeeCortex, missingCortex, notYoursRefusal,
} from '../services/cortex/lifecycle.js';
import { listVisibleCortexes } from '../services/cortex/cortex-list.js';
import { upsertCortex } from '../services/cortex/upsert.js';
import { cortexLibUrls } from '../services/cortex/lib-urls.js';
import { cortexUploadOffer } from '../services/cortex/upload-offer.js';
import { resolveIdentity } from '../utils/gaii.js';
import { cortexDetail, cortexSource } from '../services/cortex/read.js';
import { dependencyIndex, visibleAppRefs, usedBySummary } from '../services/dependency-map.js';
import { heldForRequest } from '../services/cortex/holder-change.js';
import { resolveCortexLib, listVersions, splitPinnedName } from '../services/component-address/versions.js';
import { findCortex, nameFieldsOf } from '../services/component-address/address.js';
import { nameReaderOfRequest } from '../services/component-address/app-name-context.js';
import { libFileType, libFileBody, nodeShelfNames, libraryFactsOf, licenceStatusOf } from '../services/cortex-record/library.js';
import { cortexActGate } from '../services/content-review/cortex-acts.js';
import { actDone } from '../services/moderation/decision.js';
import { cortexOntologyToSkos } from '../services/cortex/ontology-skos.js';
import { requireRestScope } from '../auth/rest-scope-gate.js';
import { callerOf as requestCaller } from '../middleware/caller.js';
import { cortexPublishAsk, fileCortexAsk, cortexAskedFields, setCortexVisibility } from '../services/cortex/visibility.js';
import { partsPublicRefusal } from '../services/cortex/parts.js';
import { capByOf } from '../services/classification/audience-cap.js';
import type { PublishGateInput } from '../services/publish-requests/door.js';
import { publishAskOf } from '../services/publish-requests/ask.js';
import { alreadyActiveAnswer } from '../services/cortex/already-active.js';

// Re-exported so existing consumers (e.g. services/generator-registration.ts) keep importing
// `activateExtension` from '../routes/cortex.js' unchanged after the activation logic moved out.
export { activateExtension } from '../services/cortex/activation.js';

export function cortexRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** Who is asking. In ./cortex/caller.ts, which says why a federated session is not the namesake. */
  const callerOf = (req: Parameters<typeof cortexCallerOf>[0]) => cortexCallerOf(req, config.nodeId, storage);
  /** The caller the publish gate asks about (services/cortex/visibility.ts): the session, and an app grant's app. */
  const publishGateOf = (req: Request): PublishGateInput =>
    ({ caller: requestCaller(req, config.nodeId, storage), ...(req.auth?.app ? { app: req.auth.app } : {}) });

  // ── GET /v1/cortex — list installed cortex extensions ──
  router.get('/v1/cortex', requireAuth(), requireScope('catalogue:read'), singleQuery(config.nodeId, 'status', 'namespace', 'visibility'), async (req, res) => {
    const status = req.query.status as string | undefined;
    const namespace = req.query.namespace as string | undefined;
    const visibility = req.query.visibility as string | undefined;
    // `?visibility=` is the caller's FILTER, not their permission: asking for `private` used to
    // return every owner's private cortexes, because nothing between the query string and storage
    // asked whose they were. The filter still narrows; canSeeCortex decides what it may narrow
    // over — public, the node's own bundled ones, the caller's own, and everything for an operator.
    const caller = await callerOf(req);
    const extensions = await listVisibleCortexes(storage, caller, config.nodeId, {
      status: status || undefined,
      namespace: namespace || undefined,
      visibility: visibility || undefined,
    });
    // Who loads each cortex, from the dependency map: one read for the whole list.
    const deps = await dependencyIndex(storage);
    const { visible } = await visibleAppRefs(storage, { auth: req.auth, operator: caller.isOperator, nodeId: config.nodeId });
    // The libraries the operator put on the node's own shelf (services/cortex-record/library.ts).
    const onShelf = await nodeShelfNames(storage, extensions);
    const libraryOf = (e: (typeof extensions)[number]) => {
      if (!onShelf.has(e.name)) return {};
      const facts = libraryFactsOf(e);
      return { node_library: true, library: { licence: facts.licence, copyright: facts.copyright, source: facts.source, licence_status: licenceStatusOf(facts) } };
    };

    res.json(success(config.nodeId, {
      extensions: extensions.map(e => ({
        used_by: usedBySummary(deps.byCortex.get(e.name), visible),
        ...libraryOf(e),
        // `owner`, `full_name` and `stored_name` as on the detail (services/component-address/address.ts). `name`
        // stays the stored name here, as this list has always answered it.
        ...nameFieldsOf(e),
        name: e.name,
        namespace: e.namespace,
        short_name: e.shortName,
        version: e.version,
        description: e.description,
        author: e.author,
        status: e.status,
        visibility: e.visibility,
        tags: e.tags,
        component_types: [...new Set(e.components.map(c => c.type))],
        installed_at: e.installedAt,
        activated_at: e.activatedAt,
        installed_by: e.installedBy,
      })),
      total: extensions.length,
    }, [
      { description: 'Install an extension', method: 'POST', url: '/v1/cortex' },
    ]));
  });

  // ── POST /v1/cortex — install a cortex extension from manifest ──
  // Owner role bypasses scope checks; agents need 'cortex:write' (or 'cortex:*' / '*').
  router.post('/v1/cortex', requireAuth(), requireScope('cortex:write'), async (req, res) => {
    // PRESIGNED MODE, as POST /v1/extensions has it: the upload URL for a cortex ZIP, which the PUT
    // installs. aimeat_cortex_install without a manifest answers the same offer on every MCP surface.
    if ((req.body as { mode?: string } | undefined)?.mode === 'presigned') {
      // The gate's answer for this session travels in the token: an app grant's address names the
      // owner, whom the PUT alone would read as the owner in person (publish-requests/door.ts).
      const gate = publishGateOf(req);
      const ask = publishAskOf({ storage, config }, gate.caller, gate.app, { quiet: true });
      res.json(success(config.nodeId, await cortexUploadOffer(config, resolveIdentity(req.auth!, config.nodeId), ask, (await callerOf(req)).isOperator)));
      return;
    }
    const { manifest, libs } = req.body ?? {};
    // A manifest asking for `public` asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4).
    const out = await installCortex({ storage, config }, await callerOf(req), { manifest, libs, publishGate: publishGateOf(req) });
    if (!out.ok) {
      res.status(out.refusal.status).json(
        error(config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
      return;
    }

    const { record, warnings, asked } = out.value;
    // 202 when the cortex was installed private and making it public waits for the owner.
    res.status(asked?.publishRequest ? 202 : 201).json(success(config.nodeId, {
      name: record.name,
      namespace: record.namespace,
      version: record.version,
      status: record.status,
      visibility: record.visibility,
      installed_at: record.installedAt,
      installed_by: record.installedBy,
      component_count: record.components.length,
      warnings,
      ...cortexAskedFields(asked, warnings),
      lib_urls: cortexLibUrls(config.baseUrl, record),
    }, [
      { description: 'Activate this extension', method: 'POST', url: `/v1/cortex/${encodeURIComponent(record.name)}/activate` },
      { description: 'View extension details', method: 'GET', url: `/v1/cortex/${encodeURIComponent(record.name)}` },
    ]));
  });

  // ── PUT /v1/cortex/:name — idempotent upsert (create, or replace in place) ──
  // Same scope as POST /v1/cortex (cortex:write); owner/operator bypass scope, and only the
  // installing owner may update. The upsert itself is upsertCortex() (./cortex/upsert.ts), which
  // aimeat_cortex_install update:true calls too; this handler renders its answer.
  router.put('/v1/cortex/:name', requireAuth(), requireScope('cortex:write'), async (req, res) => {
    const name = decodeURIComponent(req.params.name as string);
    const { manifest, libs } = req.body ?? {};
    const out = await upsertCortex({ storage, config }, await callerOf(req), { name, manifest, libs, publishGate: publishGateOf(req) });
    if (!out.ok) {
      res.status(out.refusal.status).json(
        error(config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
      return;
    }
    const done = out.value;
    const lib_urls = cortexLibUrls(config.baseUrl, done.record);

    if (done.action === 'created') {
      const record = done.record;
      res.status(done.asked?.publishRequest ? 202 : 201).json(success(config.nodeId, {
        name: record.name,
        namespace: record.namespace,
        version: record.version,
        status: record.status,
        visibility: record.visibility,
        action: 'created',
        installed_at: record.installedAt,
        installed_by: record.installedBy,
        component_count: record.components.length,
        warnings: done.warnings,
        ...cortexAskedFields(done.asked, done.warnings),
        lib_urls,
      }, [
        { description: 'Activate this extension', method: 'POST', url: `/v1/cortex/${encodeURIComponent(record.name)}/activate` },
        { description: 'View extension details', method: 'GET', url: `/v1/cortex/${encodeURIComponent(record.name)}` },
      ]));
      return;
    }

    if (done.action === 'unchanged') {
      res.json(success(config.nodeId, {
        name: done.record.name,
        version: done.record.version,
        status: done.record.status,
        action: 'unchanged',
        message: 'Cortex is already up to date',
        lib_urls,
      }, [
        { description: 'View extension details', method: 'GET', url: `/v1/cortex/${encodeURIComponent(name)}` },
      ]));
      return;
    }

    res.json(success(config.nodeId, {
      name: done.record.name,
      namespace: done.record.namespace,
      version: done.record.version,
      status: done.record.status,
      action: 'updated',
      reinitialized: done.reinitialized,
      component_count: done.record.components.length,
      warnings: done.warnings,
      lib_urls,
    }, [
      { description: 'View extension details', method: 'GET', url: `/v1/cortex/${encodeURIComponent(name)}` },
    ]));
  });

  // ── GET /v1/cortex/:name — get extension details ──
  router.get('/v1/cortex/:name', requireAuth(), requireRestScope('catalogue:read'), async (req, res) => {
    const name = decodeURIComponent(req.params.name as string);
    // One 404 for "no such cortex" and "not yours to see" (services/cortex/read.ts), which
    // aimeat_cortex_list answers with too.
    let out = await cortexDetail(storage, config, await callerOf(req), name);
    if (!out.ok) {
      // A published app's plain name that means nothing to the caller may be its owner's.
      const meant = await findCortex(storage, name, await nameReaderOfRequest({ storage, config }, req, name));
      if (meant && meant.name !== name) out = await cortexDetail(storage, config, await callerOf(req), meant.name);
    }
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, out.data, [
      ...(out.status === 'inactive'
        ? [{ description: 'Activate this extension', method: 'POST', url: `/v1/cortex/${encodeURIComponent(name)}/activate` }]
        : [{ description: 'Deactivate this extension', method: 'POST', url: `/v1/cortex/${encodeURIComponent(name)}/deactivate` }]),
      { description: 'Uninstall this extension', method: 'DELETE', url: `/v1/cortex/${encodeURIComponent(name)}` },
    ]));
  });

  // ── DELETE /v1/cortex/:name — uninstall extension ──
  // 409 CORTEX_IN_USE while published apps load it; `force: true` in the body or `?force=true` deletes anyway.
  router.delete('/v1/cortex/:name', requireAuth(), requireScope('cortex:write'), async (req, res) => {
    const name = decodeURIComponent(req.params.name as string);
    const force = (req.body as { force?: unknown } | undefined)?.force === true || req.query.force === 'true';
    // Somebody else's cortex: the act needs a reason and is kept as the node's decision (moderation/decision.ts).
    const reason = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason;
    const gate = await cortexActGate({ storage, config }, req.auth!, name, 'delete', reason);
    if (gate.refusal) {
      res.status(gate.refusal.status).json(error(config.nodeId, gate.refusal.code, gate.refusal.message));
      return;
    }
    const out = await deleteCortex({ storage, config }, await callerOf(req), name, { force });
    if (!out.ok) {
      res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
      return;
    }
    if (gate.target) await actDone({ storage, config }, req.auth!, gate.target, 'delete', reason);

    res.json(success(config.nodeId, {
      uninstalled: true,
      name: out.value.name,
    }, [
      { description: 'List extensions', method: 'GET', url: '/v1/cortex' },
    ]));
  });

  // ── POST /v1/cortex/:name/activate — activate extension ──
  router.post('/v1/cortex/:name/activate', requireAuth(), requireScope('cortex:write'), async (req, res) => {
    const name = decodeURIComponent(req.params.name as string);
    const gate = await cortexActGate({ storage, config }, req.auth!, name, 'on');
    if (gate.refusal) {
      res.status(gate.refusal.status).json(error(config.nodeId, gate.refusal.code, gate.refusal.message));
      return;
    }
    const out = await activateCortex({ storage, config }, await callerOf(req), name);
    if (!out.ok) {
      res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
      return;
    }

    // Idempotent — already active, so nothing was materialised and there are no new artifacts.
    const { extension, activatedAt, artifacts, alreadyActive } = out.value;
    if (alreadyActive) {
      res.json(success(config.nodeId, alreadyActiveAnswer(extension.name, activatedAt), [
        { description: 'Ship new code to this cortex', method: 'PUT', url: `/v1/cortex/${encodeURIComponent(name)}` },
      ]));
      return;
    }

    // Capability aggregation deferred to explicit admin trigger to avoid race conditions
    res.json(success(config.nodeId, {
      name: extension.name,
      status: 'active',
      activated_at: activatedAt,
      artifacts,
    }, [
      { description: 'Deactivate this extension', method: 'POST', url: `/v1/cortex/${encodeURIComponent(name)}/deactivate` },
      { description: 'View extension details', method: 'GET', url: `/v1/cortex/${encodeURIComponent(name)}` },
    ]));
  });

  // ── POST /v1/cortex/:name/deactivate — deactivate extension ──
  router.post('/v1/cortex/:name/deactivate', requireAuth(), requireScope('cortex:write'), async (req, res) => {
    const name = decodeURIComponent(req.params.name as string);
    // Somebody else's cortex: the act needs a reason and is kept as the node's decision (moderation/decision.ts).
    const reason = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason;
    const gate = await cortexActGate({ storage, config }, req.auth!, name, 'off', reason);
    if (gate.refusal) {
      res.status(gate.refusal.status).json(error(config.nodeId, gate.refusal.code, gate.refusal.message));
      return;
    }
    const out = await deactivateCortex({ storage, config }, await callerOf(req), name);
    if (!out.ok) {
      res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
      return;
    }
    if (gate.target) await actDone({ storage, config }, req.auth!, gate.target, 'off', reason);

    // Idempotent — if already inactive, return success
    const { extension, alreadyInactive } = out.value;
    if (alreadyInactive) {
      res.json(success(config.nodeId, {
        name: extension.name,
        status: 'inactive',
        message: 'Extension is already inactive',
      }));
      return;
    }

    res.json(success(config.nodeId, {
      name: extension.name,
      status: 'inactive',
    }, [
      { description: 'Activate this extension', method: 'POST', url: `/v1/cortex/${encodeURIComponent(name)}/activate` },
    ]));
  });

  // ── POST /v1/cortex/:name/visibility — toggle visibility ──
  router.post('/v1/cortex/:name/visibility', requireAuth(), requireScope('cortex:write'), async (req, res) => {
    const address = decodeURIComponent(req.params.name as string);
    const ext = await findCortex(storage, address, req.auth?.owner, 'manage');
    if (!ext) {
      const missing = missingCortex(address);
      res.status(missing.status).json(error(config.nodeId, missing.code, missing.message));
      return;
    }
    const name = ext.name;
    // Operator can touch any. Otherwise: the cortex's installedBy must match
    // the caller's owner name (so cross-owner cortexes are protected) — both
    // the owner and any of their agents with cortex:write satisfy this
    // because `req.auth!.owner` is the owner's bare name for both.
    if (ext.installedBy !== req.auth!.owner && !(await operatorOverride(storage, config, req.auth,
      { ownerOf: ext.installedBy, area: 'cortex', action: 'visibility', subject: name }))) {
      // 403 for a cortex this caller may read, the missing name's 404 for one they may not.
      const no = notYoursRefusal({ ownerName: req.auth!.owner, isOperator: false }, ext, address, config.nodeId) ?? missingCortex(address);
      res.status(no.status).json(error(config.nodeId, no.code, no.message));
      return;
    }
    const { visibility } = req.body ?? {};
    if (visibility !== 'public' && visibility !== 'private') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'visibility must be "public" or "private"'));
      return;
    }
    // Making it public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4): on an ask the
    // cortex keeps its level and the answer is 202 with the request.
    const gate = publishGateOf(req);
    const ask = cortexPublishAsk({ storage, config }, gate, ext.visibility, visibility);
    if (ask?.kind === 'refused') {
      res.status(ask.status).json(error(config.nodeId, ask.code, ask.message));
      return;
    }
    if (ask) {
      const asked = await fileCortexAsk({ storage, config }, gate, ask, ext);
      res.status(asked.publishRequest ? 202 : 200).json(success(config.nodeId, {
        name, visibility: ext.visibility, ...cortexAskedFields(asked, undefined),
      }));
      return;
    }
    // Its boards open with it, inside the number of public boards an account may keep.
    const full = visibility === 'public' && ext.visibility !== 'public'
      ? await partsPublicRefusal({ storage, config }, ext, (await callerOf(req)).isOperator) : null;
    if (full) {
      res.status(full.status).json(error(config.nodeId, full.code, full.message));
      return;
    }
    const updated = await setCortexVisibility({ storage, config }, name, visibility, capByOf(gate.caller));
    res.json(success(config.nodeId, {
      name, visibility: updated?.visibility,
      // Going public: the boards that opened with it, and the parts that stayed closed.
      ...(updated?.boardsOpened ? { boards_opened: updated.boardsOpened } : {}),
      ...(updated?.partsKeptClosed ? { parts_kept_closed: updated.partsKeptClosed } : {}),
    }));
  });

  /** The cortex whose prompts or ontology a request uses: a plain name in a published app's page is the
   *  app owner's (services/component-address/app-name-context.ts), anybody else's is read for the caller. */
  const usedCortex = async (req: Request, address: string) =>
    findCortex(storage, address, await nameReaderOfRequest({ storage, config }, req, address));

  // ── GET /v1/cortex/:name/prompts — list prompts from extension ──
  router.get('/v1/cortex/:name/prompts', requireAuth(), requireRestScope('catalogue:read'), async (req, res) => {
    const address = decodeURIComponent(req.params.name as string);
    const ext = await usedCortex(req, address);
    const name = ext?.name ?? address;

    if (!ext || !canSeeCortex(await callerOf(req), ext, config.nodeId)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Cortex extension not found: ${address}`));
      return;
    }

    const prompts = ext.components.filter(c => c.type === 'prompt');

    res.json(success(config.nodeId, {
      extension: name,
      prompts: prompts.map(p => ({
        name: p.name,
        variables: p.variables,
        content_length: p.content.length,
      })),
      total: prompts.length,
    }));
  });

  // ── GET /v1/cortex/:name/prompts/:promptName — get prompt with variable substitution ──
  router.get('/v1/cortex/:name/prompts/:promptName', requireAuth(), requireRestScope('catalogue:read'), async (req, res) => {
    const address = decodeURIComponent(req.params.name as string);
    const promptName = decodeURIComponent(req.params.promptName as string);
    const ext = await usedCortex(req, address);
    const name = ext?.name ?? address;

    if (!ext || !canSeeCortex(await callerOf(req), ext, config.nodeId)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Cortex extension not found: ${address}`));
      return;
    }

    const prompt = ext.components.find(c => c.type === 'prompt' && c.name === promptName);
    if (!prompt || prompt.type !== 'prompt') {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Prompt "${promptName}" not found in extension "${name}"`));
      return;
    }

    // Variable substitution
    let content = prompt.content;
    content = content.replace(/\{\{node_url\}\}/g, config.baseUrl);
    content = content.replace(/\{\{owner_name\}\}/g, req.auth!.owner);
    content = content.replace(/\{\{gaii\}\}/g, req.auth!.sub);

    res.json(success(config.nodeId, {
      extension: name,
      prompt_name: promptName,
      content,
      variables: prompt.variables,
    }));
  });

  // ── GET /v1/cortex/:name/ontology — get ontology data ──
  router.get('/v1/cortex/:name/ontology', requireAuth(), requireRestScope('catalogue:read'), async (req, res) => {
    const address = decodeURIComponent(req.params.name as string);
    const ext = await usedCortex(req, address);
    const name = ext?.name ?? address;

    if (!ext || !canSeeCortex(await callerOf(req), ext, config.nodeId)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Cortex extension not found: ${address}`));
      return;
    }

    const ontologies = ext.components.filter(c => c.type === 'ontology');

    res.json(success(config.nodeId, {
      extension: name,
      ontologies: ontologies.map(o => ({
        name: o.name,
        description: o.description,
        concepts: o.concepts,
        // The same content under the names a SKOS reader knows. `concepts` stays exactly as it was,
        // so nothing that reads this endpoint today has to change; a reader that speaks SKOS now has
        // something to speak to. Rendered here rather than stored, so it follows the manifest even
        // for a cortex activated before this existed.
        skos: cortexOntologyToSkos(o, `${name}/${o.name}`),
      })),
      total: ontologies.length,
    }));
  });

  // ── GET /v1/cortex/:name/export — export manifest + lib files for editing ──
  router.get('/v1/cortex/:name/export', requireAuth(), requireScope('cortex:write'), async (req, res) => {
    const name = decodeURIComponent(req.params.name as string);
    // Only the installing owner (or an operator) reads the source, so a non-owner cannot load
    // someone else's extension into the editor to overwrite it (services/cortex/read.ts).
    const out = await cortexSource(storage, config, { ownerName: req.auth!.owner as string, isOperator: await isOperatorCaller(storage, req.auth) }, name);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, out.data, [
      { description: 'Re-install after editing', method: 'POST', url: '/v1/cortex' },
      { description: 'Uninstall this extension', method: 'DELETE', url: `/v1/cortex/${encodeURIComponent(name)}` },
    ]));
  });

  // ── GET /v1/cortex/:name/libs/:libName.js — serve JS lib file (public, no-cache) ──
  // The address carries no version, and PUT /v1/cortex/:name swaps libs in place at that same
  // address, so anything cacheable here would serve yesterday's code after a redeploy.
  // `:name` may carry a pinned version (`name@1.5.0`): then the bytes come from the kept snapshot
  // of that version, while the bare name keeps serving the latest. An app built against one version
  // keeps loading it after the cortex moves on.
  // `/v1/cortex/<owner>/<name>/libs/<file>` is the same file of a cortex named `<owner>/<name>`
  // (services/component-address/address.ts): four segments, which no other cortex route has.
  const serveLib = async (req: Request, res: Response, raw: string): Promise<void> => {
    const libFile = req.params.libFile as string;

    const found = await resolveCortexLib(storage, raw, libFile);
    if (!found.ok) {
      // One sentence for every reason: the address takes no sign-in, so a reason of its own would tell
      // anyone that another account's private cortex exists.
      res.status(404).json(error(config.nodeId, 'NOT_FOUND',
        `No file "${libFile}" at cortex "${raw}": the cortex is not found or not active, or this version of it is not kept, or it has no such file.`));
      return;
    }
    // An app that loaded this name from an earlier holder loads the new holder's library only after its
    // owner allowed it (services/cortex/holder-change.ts).
    const asked = splitPinnedName(raw).name;
    if (await heldForRequest({ storage, config }, found.name, { origin: req.get('origin'), referer: req.get('referer') }, asked)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND',
        `The library "${asked}" now belongs to another account, and the owner of this app has not allowed it yet. The owner was asked with a notification.`));
      return;
    }

    // The file's extension decides what it is served as: a script (as every lib file was until
    // 2026-12-19), a stylesheet, JSON or a WebAssembly module, whose stored text is base64
    // (services/cortex-record/library.ts). The node's helmet sets nosniff, so the type is what a browser uses.
    res.setHeader('Content-Type', libFileType(libFile).contentType);
    // A pinned version never changes, so it may be cached; the bare address is swapped in place by
    // PUT and must not be.
    res.setHeader('Cache-Control', found.pinned ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.send(libFileBody(libFile, found.content));
  };
  router.get('/v1/cortex/:name/libs/:libFile', async (req, res) => {
    await serveLib(req, res, decodeURIComponent(req.params.name as string));
  });
  router.get('/v1/cortex/:owner/:name/libs/:libFile', async (req, res) => {
    await serveLib(req, res, `${req.params.owner as string}/${req.params.name as string}`);
  });

  // ── GET /v1/cortex/:name/versions — the kept versions, newest first ──
  router.get('/v1/cortex/:name/versions', requireAuth(), requireAnyScope('memory:read', 'app:write', 'cortex:write'), async (req, res) => {
    const address = decodeURIComponent(req.params.name as string);
    const ext = await findCortex(storage, address, req.auth?.owner);
    const name = ext?.name ?? address;
    // The same fence as the detail read: another owner's private cortex answers as missing.
    if (!ext || !canSeeCortex(await callerOf(req), ext, config.nodeId)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Cortex extension not found: ${address}`));
      return;
    }
    const versions = await listVersions(storage, 'cortex', name);
    res.json(success(config.nodeId, {
      name, current: ext.version,
      versions: versions.map(v => ({ version: v.version, created_at: v.createdAt, created_by: v.createdBy, bytes: v.bytes, lib_url: `/v1/cortex/${encodeURIComponent(name)}@${v.version}/libs/{file}` })),
      total: versions.length,
    }));
  });

  return router;
}
