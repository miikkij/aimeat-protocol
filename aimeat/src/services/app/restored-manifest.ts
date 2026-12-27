/**
 * @file src/services/app/restored-manifest.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The manifest an app version from a backup is stored with. A manifest in an archive is
 *   text somebody can write by hand, so it is read three ways here:
 *   its SHAPE is the stored manifest's (storage/app-manifest-shape.ts), with the fields every app has;
 *   the owner's own TEXTS and SETTINGS are kept as the archive has them, and a legal page passes the
 *   check a legal page passes when it is set (legal.ts parseLegalInput);
 *   the FACTS the node states about a version are stated here again, from the version's bytes and from
 *   the records this node holds: who put the version here, the AI posture, the data map and the design
 *   spec's stamp. The archive's word for those is not used.
 * @structure archivedManifest(value, filename) · restoreFactsOf(storage, app) · restoredManifest(facts, version, live)
 * @usage
 *   const facts = await restoreFactsOf(storage, { owner, ownerGhii, filename });
 *   const { manifest, leftOut } = restoredManifest(facts, version, live);
 * @version-history
 *   v1.0.1 — 2026-12-26 — A version handed over without a tags list is stored with an empty one.
 *   v1.0.0 — 2026-12-26 — Initial, with the author and search rules moved from apps-backup/import.ts
 *     (security review portion 63).
 */
import type { AppLegalDoc, AppManifest, AppRecord, Storage } from '../../storage/interface.js';
import { appManifestShape } from '../../storage/app-manifest-shape.js';
import { TOLL_MORSELS_MAX } from '../../models/offer-schemas.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { lintAppAiDisclosure } from './ai-posture.js';
import { designSpecStamp, readAppDesignSpec, type AppDesignSpecStamp } from './design-spec.js';
import { parseLegalInput } from './legal.js';
import { accountOf } from '../app-members/members.js';
import { readAppRoadmap } from './roadmap.js';
import { parseStatementFacts } from './internal/accessibility-statement.js';
import { parseAppScopes } from '../subdomain/protected-resource.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { stampFor } from '../data-map/data-map-check.js';
import type { DataMap } from '../data-map-record/data-map-types.js';

const FEEDBACK = ['off', 'on', 'hidden'];

/** A manifest as an archive carries it: in the stored shape, with the fields every app has filled in. */
export function archivedManifest(value: unknown, filename: string): AppManifest {
  const m = appManifestShape(value);
  const out: AppManifest = {
    ...m,
    name: m.name || filename, description: m.description ?? '', version: m.version ?? '1.0.0', category: m.category ?? 'tool',
    tags: m.tags ?? [], authorDisplay: m.authorDisplay ?? '', usesCortex: m.usesCortex ?? [],
  };
  if (out.tollMorsels !== undefined) out.tollMorsels = Math.min(Math.floor(out.tollMorsels), TOLL_MORSELS_MAX);
  if (out.licenseType !== 'single' && out.licenseType !== 'lifetime') delete out.licenseType;
  if (out.track !== 'classic' && out.track !== 'atelier') delete out.track;
  if (out.marks?.feedback !== undefined && !FEEDBACK.includes(out.marks.feedback)) {
    out.marks = { ...out.marks };
    delete out.marks.feedback;
  }
  return out;
}

/** What this node holds about the app a restore writes: read once, used for each of its versions. */
export interface RestoreFacts {
  owner: string;
  ownerGhii: string;
  filename: string;
  dataMap: DataMap | null;
  designSpec: AppDesignSpecStamp | undefined;
  hasRoadmap: boolean;
}

export async function restoreFactsOf(
  storage: Storage, app: { owner: string; ownerGhii: string; filename: string },
): Promise<RestoreFacts> {
  const appId = `${app.owner}/${app.filename}`;
  return {
    ...app,
    dataMap: await readAppDataMap(storage, app.ownerGhii, appDataMapId(app.filename)),
    designSpec: designSpecStamp(await readAppDesignSpec(storage, appId)),
    hasRoadmap: !!(await readAppRoadmap(storage, appId)),
  };
}

/** `value` when it is a time that has passed, as an ISO string; otherwise now. */
export function pastTime(value: unknown): string {
  const now = Date.now();
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return new Date(Number.isFinite(at) && at <= now ? at : now).toISOString();
}

/** The archive's legal pages, each through the check it passes when it is set; `leftOut` names the others. */
function restoredLegal(legal: NonNullable<AppManifest['legal']>, ownerGhii: string, leftOut: string[]): AppManifest['legal'] {
  const kept: NonNullable<AppManifest['legal']> = {};
  for (const [kind, doc] of Object.entries(legal) as Array<[keyof typeof kept, AppLegalDoc]>) {
    const checked = parseLegalInput({ [kind]: { format: doc.format, content: doc.content } }, ownerGhii);
    const page = 'error' in checked ? null : checked.legal[kind];
    if (!page) {
      leftOut.push(`The legal page "${kind}" was left out of the restored app: ${'error' in checked ? checked.error : 'it has no content'}`);
      continue;
    }
    const facts = kind === 'accessibility' && doc.statement ? parseStatementFacts(doc.statement as unknown as Record<string, unknown>) : null;
    kept[kind] = {
      ...page,
      updatedAt: pastTime(doc.updatedAt),
      updatedBy: doc.updatedBy && accountOf(doc.updatedBy) === accountOf(ownerGhii) ? doc.updatedBy : ownerGhii,
      ...(doc.aiProvenanceId ? { aiProvenanceId: doc.aiProvenanceId } : {}),
      ...(facts && 'facts' in facts ? { statement: facts.facts } : {}),
    };
  }
  return Object.keys(kept).length ? kept : undefined;
}

/**
 * The manifest a restored version is stored with. The author is the caller, who restores in person, so
 * the version is the caller's publish as a rollback is. The search settings are the live app's when the
 * version stacks on one, as a publish carries them (services/app/publish.ts); a new app keeps the
 * owner's own search switches from the ZIP but no operator's approval, which only the operator's review
 * sets (routes/admin/seo.ts). `forkedFrom` stays: it names somebody else's work as the source.
 *
 * `leftOut` has one sentence for each part of the archive's manifest that was not kept.
 */
export function restoredManifest(
  facts: RestoreFacts, version: { manifest: AppManifest; mimeType: string; data: Buffer }, live: AppRecord | null,
): { manifest: AppManifest; leftOut: string[] } {
  const { owner, ownerGhii, filename } = facts;
  const leftOut: string[] = [];
  // Every reader expects a list of tags, whichever caller hands the version over.
  const tags: unknown = version.manifest.tags;
  const out: AppManifest = {
    ...version.manifest, authorDisplay: owner, publishedBy: ownerGhii,
    tags: Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string') : [],
  };
  delete out.publishedByApp;
  delete out.draftNotice;
  if (live) {
    if (live.manifest?.seo) out.seo = live.manifest.seo;
    else delete out.seo;
  } else if (out.seo) {
    const ownersPart = { ...out.seo };
    delete ownersPart.approvedBy;
    delete ownersPart.approvedAt;
    out.seo = ownersPart;
  }
  if (out.legal) {
    out.legal = restoredLegal(out.legal, ownerGhii, leftOut);
    if (!out.legal) delete out.legal;
  }
  // The person who restores is the one who declares the reviewer now (AppAuthorship: 1-120 characters).
  const reviewer = out.authorship?.name.trim() ?? '';
  if (reviewer && reviewer.length <= 120) out.authorship = { name: reviewer, declaredBy: ownerGhii, declaredAt: pastTime(out.authorship!.declaredAt) };
  else delete out.authorship;
  if (facts.designSpec) out.designSpec = facts.designSpec;
  else delete out.designSpec;
  if (!facts.hasRoadmap) delete out.roadmap;

  // Measured from the bytes, as a publish measures them; what the app declared before survives a page
  // that forgot to declare it, by the publish's own rule.
  if (/html/i.test(version.mimeType)) {
    const html = version.data.toString('utf8');
    out.aiPosture = lintAppAiDisclosure(html, out.aiPosture).posture;
    out.dataMap = stampFor(facts.dataMap, appDataMapId(filename), new Date().toISOString(), parseAppScopes(html));
  } else {
    delete out.aiPosture;
    delete out.dataMap;
  }
  return { manifest: out, leftOut };
}
