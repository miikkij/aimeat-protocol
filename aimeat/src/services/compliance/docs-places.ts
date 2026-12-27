/**
 * @file src/services/compliance/docs-places.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One kind of compliance document across every place that keeps it, for the operator
 *   (plan doc-mvlftkh9zmc9, C7.7): the installation's own, each organism's and each app's, each place
 *   with its name, whether the caller may change it, and its entries. The admin Compliance page opens
 *   a row of its records section into this list; aimeat_compliance_register_read with scope "all"
 *   answers the same.
 *
 *   OPERATOR ONLY. Reading every place is reading the installation's compliance documents, which is
 *   the node scope's rule (compliance-docs-access.ts). `may_write` is that place's own write rule:
 *   the operator keeps the node's documents and their own apps', an organism's creator or admin keeps
 *   its, so the page offers a status change only where the same call would be accepted.
 *
 *   AN APP IS NAMED BY ITS FILENAME, which its documents keep (docs.ts); one stored before that names
 *   the app's slug, and an app on the node, parked or hidden too, gives back the filename and title.
 * @structure readAllPlacesOp()
 * @usage const out = await readAllPlacesOp(deps, caller, 'registers');
 * @version-history
 *   v1.1.4 — 2026-12-25 — The processors answer the state an agreement of the node has now (security
 *     review, item 52.4).
 *   v1.1.3 — 2026-12-24 — Security review portion 52: each place answers its document's `record_version`
 *     (F-48c9ec2d49), and two apps whose names give one slug are named each by its own filename (F-2a071410e1).
 *     Every app is read for the names (app-scan.ts, F-1b810a1210).
 *   v1.1.2 — 2026-11-26 — The register drafts read every app's data map and registration record in
 *     batches (report-reads.ts); they were about three reads an app.
 *   v1.1.1 — 2026-11-05 — Moved unchanged from src/services/compliance-docs-places.ts to src/services/compliance/docs-places.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.1.0 — 2026-10-26 — Registers: a place that keeps none and has a draft (the installation's own,
 *     an app with personal data) answers the draft, `draft: true` and `may_write: false`.
 *   v1.0.1 — 2026-10-25 — A parked or hidden app is named by its filename too (adminView listing).
 *   v1.0.0 — 2026-10-24 — Initial (plan doc-mvlftkh9zmc9, C7.7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appSlug } from '../../utils/gaii.js';
import type { OperatorCaller } from '../operator/principal.js';
import { complianceDocAccess } from './docs-access.js';
import { listDocs, readDoc, scopeAllows, type ComplianceScope } from '../compliance-record/docs.js';
import { derivedProcessors, frameworkVerdicts, processorsView, transfersOf } from './derived.js';
import { COMPLIANCE_DOC_KINDS, isComplianceDocKind, type ComplianceDocKind, type ComplianceDocs } from '../compliance-record/docs-schemas.js';
import { ComplianceDocError } from './docs-ops.js';
import { withAgreementState } from './internal/processor-agreement.js';
import { registerDrafts } from './register-drafts.js';
import { reportReads } from './report-reads.js';
import { scanApps } from './app-scan.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** A place as the answer names it. */
interface PlaceName { scope: ComplianceScope['kind']; name: string; organism_id?: string; owner?: string; app?: string }

/** Every place that keeps documents of a kind, with its entries, the installation's first. */
export async function readAllPlacesOp(deps: Deps, caller: OperatorCaller, rawKind: unknown): Promise<Record<string, unknown>> {
  if (!isComplianceDocKind(rawKind)) throw new ComplianceDocError(400, 'INVALID_INPUT', `kind is one of ${COMPLIANCE_DOC_KINDS.join(', ')}.`);
  const kind: ComplianceDocKind = rawKind;
  const { storage, config } = deps;
  const a = await complianceDocAccess(storage, caller, { kind: 'node' }, 'read');
  if (!a.ok) throw new ComplianceDocError(a.status, a.code, a.message);

  const stored = await listDocs(storage, config.nodeId, kind);
  // `version` is the record's (0: nothing stored there), which a whole write of the place may name.
  const places: Array<{ scope: ComplianceScope; doc: ComplianceDocs[typeof kind]; version?: number; draft?: boolean }> = [];
  if (scopeAllows(kind, { kind: 'node' }) && !stored.some(s => s.scope.kind === 'node')) {
    places.push({ scope: { kind: 'node' }, doc: await readDoc(storage, config.nodeId, kind, { kind: 'node' }) });
  }
  places.push(...stored);
  // Registers the node can draft where none is stored: the installation's own in its empty place,
  // and each app with personal data and no register as a place of its own, marked as a draft.
  if (kind === 'registers') {
    // The drafts read every app's data map and registration record: read ahead in batches (report-reads.ts).
    const reads = await reportReads(storage, config, { parties: true });
    for (const d of await registerDrafts({ storage: reads, config }, stored as Array<{ scope: ComplianceScope; doc: { items: unknown[] } }>)) {
      const empty = places.find(p => p.scope.kind === d.scope.kind && d.scope.kind === 'node' && !(p.doc as { items: unknown[] }).items.length);
      if (empty) { empty.doc = { ...(empty.doc as object), items: d.items } as ComplianceDocs[typeof kind]; empty.draft = true; }
      else places.push({ scope: d.scope, doc: { items: d.items } as ComplianceDocs[typeof kind], draft: true });
    }
  }

  // By filename, and by slug for a document stored before the filename was kept with it.
  const listedApps = new Map<string, { filename: string; title?: string }>();
  const named = (places.some(p => p.scope.kind === 'app') ? await scanApps(storage, config) : [])
    .map(({ app, owner }) => ({ owner, filename: app.filename, title: app.manifest?.name }));
  for (const app of named) listedApps.set(`${app.owner}/${appSlug(app.filename)}`, app);
  for (const app of named) listedApps.set(`${app.owner}/${app.filename}`, app);

  const out = [];
  for (const { scope: raw, doc, version, draft } of places) {
    let scope = raw;
    let place: PlaceName;
    if (raw.kind === 'node') place = { scope: 'node', name: config.nodeId };
    else if (raw.kind === 'organism') {
      const org = await storage.getOrganism(raw.organismId);
      place = { scope: 'organism', organism_id: raw.organismId, name: org?.name || raw.organismId };
    } else {
      const listed = listedApps.get(`${raw.ownerName}/${raw.app}`);
      if (listed) scope = { ...raw, app: listed.filename };
      place = { scope: 'app', owner: raw.ownerName, app: listed?.filename ?? raw.app, name: listed?.title || listed?.filename || raw.app };
    }
    const may = await complianceDocAccess(storage, caller, scope, 'write');
    const body = kind === 'processors'
      ? await (async () => { const items = await withAgreementState(storage, config.nodeId, processorsView(derivedProcessors(config), (doc as ComplianceDocs['processors']).items)); return { items, transfers: transfersOf(items) }; })()
      : kind === 'frameworks'
        ? { ...(doc as ComplianceDocs['frameworks']), verdicts: frameworkVerdicts(doc as ComplianceDocs['frameworks'], raw.kind === 'organism' ? 'organism' : 'node') }
        : doc;
    // A draft is not stored, so nothing in it can be changed in place: it is written whole first.
    out.push({ place, may_write: may.ok && !draft, record_version: version ?? 0, ...(draft ? { draft: true } : {}), ...(body as object) });
  }
  return { kind, scope: 'all', places: out };
}
