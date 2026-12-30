/**
 * @file src/routes/memory/public-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/memory/:gaii/:key, the cross-owner read: public records for anyone, members
 *   records for a signed-in member, anything else through the shared access guard (consent, group
 *   shares, workspace bindings). Moved out of routes/memory/key.ts (max-file-lines) when the order of
 *   its checks changed (TARGET-082 review, 2026-09-29):
 *   - the visibility gate and the access guard decide FIRST, and the classification reader
 *     (presentMemory) runs only for a reader the gate admitted. It ran first, so an outsider asking
 *     for a key wrote a `refused` classification audit row into its owner's log;
 *   - an organism's record admitted for a reader outside that organism, by a group share or by its
 *     own visibility (public, members), which its classification keeps inside its organism,
 *     answers 403 CLASSIFIED with the label and why (services/classification/group-shares-classification.ts);
 *   - an AI shown a warning-classified record gets `classificationWarning` in the answer.
 * @structure registerPublicReadRoute(router, ctx)
 * @usage registerPublicReadRoute(router, ctx);   // from registerKeyRoutes, last
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-27 — The public memory of an extension kept from the public answers its installer and its
 *     buyers, and nobody else (services/extension/withheld.ts; consumer accounts phase 5).
 *   2026-12-26 — The tool manifest of an app that opens for some answers those people, and anybody else
 *     only with the tools for sale (services/app-rights/tools-manifest-reach.ts appRecordFor).
 *   2026-12-25 — A signed-in account that names itself by its bare name reads its own record under its full
 *     identity when the bare name has none: a cortex's part, or with cortex.private_parts on any record.
 *   2026-12-25 — `ext:<name>` read from a published app is the memory of the app owner's extension of that
 *     name where the app means it (services/component-address/address.ts readExtensionMemory).
 *   2026-12-23 — The answer carries content_risk to an AI reader, and the value of a record held from
 *     that reader is null, as GET /v1/memory/:key answers (security review portion 41, C2). A caller
 *     without a session is not asked.
 *   2026-12-16 — The workspace links of an app behind an access code answer as a missing key to anyone
 *     but the app's account and an operator (services/app-rights/tools-manifest-reach.ts; decision 2026-12-17).
 *   v1.2.0 — 2026-12-11 — A reader the access guard refuses gets 404 NOT_FOUND (or the soft 200), the
 *     answer of a missing key: 403 CONSENT_DENIED and 403 NOT_ORGANISM_MEMBER told anybody that a
 *     private record exists under a known key (f-2026-11-26-public-memory-read-private-record-existence).
 *     403 SCOPE_DENIED now goes only to a reader the guard admits.
 *   v1.1.3 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-28 — The read decision (visibility gate, access guard, organism label, classification
 *     reader) moved unchanged to services/memory/record-read.ts, which the knowledge package export asks
 *     too; the route maps each refusal to the answer it gave (secaudit2026nov26 F7).
 *   2026-11-14 — The tool manifest of an app the operator hid (apps.<file>.tools) answers as absent to
 *     anyone but the app's account and the operator (services/app-rights/tools-manifest-reach.ts; unit 2b, B12).
 *   2026-10-26 — A signed-in account reads its own extension's memory by the short name too:
 *     `ext:<name>` falls back to `ext:<account>/<name>` when the account holds that extension (owner
 *     namespaces, secaudit2026oct22).
 *   2026-10-24 — A 'members' record is read by this node's accounts and the agents and apps acting for
 *     one; a visitor signed in on another node gets the miss unless a share or a consent admits it
 *     (secaudit2026oct22, members-tier-admits-federated-visitor).
 *   2026-10-21 — The anonymous reader asks isAnonymousPrincipal, so the minted anonymous token reads as
 *     the anonymous internet (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-17 — An 'organism:<id>' record is read by that organism's active members and their
 *     admitted agents (audienceAllows through authorizeRead); a signed-in reader outside it gets 403
 *     NOT_ORGANISM_MEMBER, an anonymous one the miss a members record gives (plan doc-mvcn6c7e4e5q, V3.2).
 *   2026-10-16 — A record that is not public needs memory:read from a signed-in caller that is not
 *     the account holder in person: an app grant (whose identity is its owner's GHII) or an agent
 *     without the word gets 403 SCOPE_DENIED (QA audit S3-03).
 *   v1.1.2 — 2026-10-05 — The public and members reads audit the resolved reader (accessorGaii), not
 *     the raw `sub`, so an owner session's audit row names the full identity (secaudit 2026-10, CHK-1).
 *   v1.1.1 — 2026-09-30 — The CLASSIFIED refusal is refuseClassified(): a plain sentence and the way
 *     forward, the label and the reason in details (check:plain-language).
 *   v1.1.0 — 2026-09-30 — TARGET-082 review, item 1: a public or members record under
 *     `organism.<id>.` passes the organism check for a non-member, as a shared one did.
 *   v1.0.0 — 2026-09-29 — Moved from routes/memory/key.ts; the gate now runs before the reader.
 */
import { routeText } from '../../utils/uri-decode.js';
import type { Router } from 'express';
import type { MemoryRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { refuseClassified } from '../../middleware/refusals.js';
import { warningField } from '../../services/classification-answer/exits.js';
import { readStoredRecord } from '../../services/memory/record-read.js';
import { recordsForReader } from '../../services/content/risk-read.js';
import { ownDoorRefusal } from '../../utils/own-door-keys.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { loadServedProvenance, envelopeMeta, setProvenanceHeaders } from '../../services/ai/provenance-marks.js';
import { type MemoryRouteCtx, visibilityToZone } from './shared.js';
import { callerOf } from '../../middleware/caller.js';
import { denyScope403 } from '../../auth/deny.js';
import { readExtensionMemory } from '../../services/component-address/address.js';
import { nameReaderOfRequest } from '../../services/component-address/app-name-context.js';
import { appRecordFor } from '../../services/app-rights/tools-manifest-reach.js';
import { withheldMemoryOpenTo } from '../../services/extension/withheld.js';

export function registerPublicReadRoute(router: Router, ctx: MemoryRouteCtx): void {
  const { config, storage, stats, resolve } = ctx;

  // GET /v1/memory/:gaii/:key — public memory read (no auth for public entries)
  // This allows Tier 0 access to public memory, with consent checking for non-public data
  router.get('/v1/memory/:gaii/:key', async (req, res) => {
    const gaii = routeText(req.params.gaii);
    const key = routeText(req.params.key);

    // Soft read (?soft=1): 200 + { value: null, exists: false } instead of a 404 for keys that
    // legitimately may not exist yet — avoids browser-console 404 noise. SECURITY: the soft
    // response is byte-identical for "missing" and "exists but hidden" so it never reveals
    // the existence of non-public records (mirrors the 404 parity of the hard path).
    const soft = !!req.query.soft;
    const miss = () => {
      if (soft) { res.json(success(config.nodeId, { key, value: null, exists: false })); return; }
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Public memory not found: ${key}`));
    };

    // ONE CAPABILITY, ONE DOOR: a Design Book part is read through the Design Book, which benches a
    // component again before it hands one out. This door names that one (utils/own-door-keys.ts).
    const ownDoor = ownDoorRefusal(gaii, key, config.nodeId);
    if (ownDoor) {
      res.status(403).json(error(config.nodeId, ownDoor.code, ownDoor.message, 403, { door: ownDoor.door }));
      return;
    }

    // A signed-in account that names its own extension's memory by the short name, `ext:weather`
    // for `alice/weather`, reads `ext:alice/weather` (services/component-address/address.ts), as its calls do;
    // so does a published app for its owner's, whoever opens it (app-name-context.ts).
    const signedIn = !!req.auth?.owner && !isAnonymousPrincipal(req.auth);
    const who = gaii.startsWith('ext:')
      ? await nameReaderOfRequest({ storage, config }, { auth: signedIn ? req.auth : undefined, headers: req.headers }, gaii)
      : null;
    // And one that names itself by its bare account name, `alice`, reads its own record under
    // `alice@<node>`: a public cortex keeps its seed data at the first address and one whose parts are
    // private at the second (services/cortex/parts.ts), and its app calls one of them. With
    // cortex.private_parts off only a cortex's own record answers so. readStoredRecord decides below.
    const ownGhii = signedIn && !gaii.includes('@') && ownerGhiiOf(resolve(req)) === `${gaii}@${config.nodeId}`
      ? `${gaii}@${config.nodeId}` : null;
    const own = async (): Promise<MemoryRecord | null> => {
      const record = ownGhii ? await storage.getMemory(ownGhii, key) : null;
      return record && (config.cortexPrivateParts || record.tags?.includes('cortex')) ? record : null;
    };
    const found = await readExtensionMemory(storage, gaii, who, from => storage.getMemory(from, key)) ?? await own();
    // The records of an app the operator hid, and the workspace links of an app behind an access code,
    // answer as absent to anyone but the app's account and the operator, and the tools of an app that opens
    // for some answer them, as the catalogue, the WebMCP listing and the app's config read answer
    // (services/app-rights/tools-manifest-reach.ts).
    const stored = found && await appRecordFor(storage, config, found,
      { owner: signedIn ? req.auth!.owner as string : null, auth: signedIn ? req.auth : null });
    if (!stored) { miss(); return; }

    // The reader, resolved: an OWNER session carries a bare `sub`, while memberships, group shares
    // and consent grants are keyed under the resolved identity (see the non-public branch below).
    const isAnonymousReader = !req.auth?.sub || isAnonymousPrincipal(req.auth);
    const accessorGaii = isAnonymousReader ? 'anonymous' : resolve(req);

    // WHO MAY READ IT, then what the classification reader shows of it: services/memory/record-read.ts,
    // the one read the knowledge package export asks too (secaudit2026nov26 F7). Members, organism and
    // consent records are refused there to a signed-in caller without memory:read (QA audit S3-03): an
    // app grant resolves to its owner's GHII, so authorizeRead answers `owner` for it, and an app granted
    // one unrelated word read the owner's private records by key here.
    const decided = await readStoredRecord({ storage, config }, {
      auth: req.auth, accessorGaii, hasReadWord: () => callerOf(req, config.nodeId, storage).has('memory:read'),
      withheldOpen: async owner => !isAnonymousReader && withheldMemoryOpenTo({ storage, config }, owner, accessorGaii, req.auth),
    }, stored);
    if (!decided.ok) {
      switch (decided.refusal) {
        case 'miss': miss(); return;
        case 'read_word':
          denyScope403(req, res, ['memory:read'],
            'Reading a record that is not public needs the "memory:read" scope. Ask the owner to grant it, or read only public records.');
          return;
        case 'kept_inside':
          // The plain sentence and the way forward come from the builder; the label and the reader's
          // reason are in details (check:plain-language).
          res.status(403).json(refuseClassified(config, {
            thing: 'record',
            done: `handed out ${decided.via}`,
            details: { label: decided.label, reason: decided.reason },
          }));
          return;
      }
    }
    const record = decided.record;
    stats?.increment('memory_reads');

    const ddc = { flagCount: record.flagCount ?? 0, version: record.version, freshness: record.updatedAt, visibility: record.visibility };
    const { records: [asked], warning } = isAnonymousReader
      ? { records: [{ value: record.value, risk: null }], warning: null }
      : await recordsForReader({ storage, config }, callerOf(req, config.nodeId, storage), [record]);
    const body = {
      ...(warning ? { content_risk_warning: warning } : {}),
      key: record.key,
      value: asked!.value,
      ...(asked!.risk ? { content_risk: asked!.risk } : {}),
      visibility: record.visibility,
      zone: visibilityToZone(record.visibility),
      tags: record.tags,
      version: record.version,
      owner_gaii: record.ownerGaii,
      created_at: record.createdAt,
      updated_at: record.updatedAt,
      ...warningField(record),
    };

    if (record.visibility === 'public') {
      // TARGET-058: an anonymous reader of public content gets the public projection of its
      // provenance. This is the SAME record `/v1/provenance/:id` serves them, because the item is
      // public — which is exactly what makes that record resolvable in the first place.
      const prov = await loadServedProvenance(storage, config, record.aiProvenanceId);
      setProvenanceHeaders(res, prov);
      res.json(success(config.nodeId, { ...body, ai_provenance_id: record.aiProvenanceId ?? null, _ddc: ddc }, undefined, envelopeMeta(prov)));
      return;
    }
    res.json(success(config.nodeId, { ...body, _ddc: ddc }));
  });
}
