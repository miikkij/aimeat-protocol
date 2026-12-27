/**
 * @file src/services/cultivar/copies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one app has to do with Cultivar: the parts it holds a copy of and where each
 *   copy stands, the parts that were harvested from it, and its sign. Read by the app's page
 *   (section "Parts"), by a builder's AI (aimeat_cultivar_copies) and by the publish answer.
 *
 *   A COPY'S STANDING IS READ FROM THE APP'S LIVE SOURCE, at the moment it is asked. The dependency
 *   map holds the same facts for lists over many apps (which apps hold a part); the reason an app
 *   wrote for its change is only in its source, so this module reads the marks again
 *   (marks.ts blocksIn). For each copy it answers three things: which version was taken; whether
 *   the copy is as taken, or changed and why; and whether a newer version is offered.
 *
 *   A copy changed without a reason is SAID, never refused. The app runs its own code, and it may
 *   change it; the reason line is what lets the next update tell an intended difference from a
 *   fault.
 * @structure appParts · copiesInText · publishStep · CopyRow
 * @usage
 *   const out = await appParts({ storage, config }, caller, 'alice', 'reader.html');
 * @version-history
 *   2026-12-26 — The update offered for a copy of a part offered to the whole node is the version the operator
 *     approved, for a reader other than its offerer and the operator (security review U5, decision 10, F-12e6e2e242).
 *   2026-12-26 — The 404 of appParts names the app without `.html`, so it does not say that the app exists
 *     (consumer accounts phase 3).
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { CallerContext } from '../caller-context.js';
import { localAccountName } from '../../utils/gaii.js';
import { appDisplayName, appFilenameCandidates } from '../app-record/app-ref.js';
import { logger } from '../../utils/logger.js';
import { blocksIn } from './marks.js';
import { summarise } from './internal/promise-run.js';
import { actorOf, canRead, holdersOf, recommendedVersion, refuse, type Actor, type Outcome, type Refusal } from './service.js';
import { signFor, removalByPublish, type AppSign, type Removal } from './internal/sign.js';
import { currentRun, listParts, readPart, type CultivarDeps, type CultivarPart } from './internal/store.js';

export type CopyState = 'as-taken' | 'changed' | 'changed-without-reason';

/** One copied part as it stands in an app. */
export interface CopyRow {
  part: string;
  /** False when this node's registry has no such part the reader can see. */
  known: boolean;
  job?: string;
  use?: string;
  taken: { hash: string; version: number | null };
  state: CopyState;
  /** The reason the app wrote for its change. */
  why: string | null;
  /** The name of the text that stands between the marks now. */
  now: string;
  /** A newer version that is offered, or null. */
  update: null | { hash: string; version: number; what: string; urgent?: string; keeps: { passed: number; of: number } | null };
  retired?: true;
}

const isRefusal = (v: unknown): v is Refusal => !!v && typeof v === 'object' && (v as Refusal).ok === false;

/** Every copied part in a source, with where each stands, for one reader. */
export async function copiesInText(deps: CultivarDeps, actor: Actor, text: string): Promise<CopyRow[]> {
  const rows: CopyRow[] = [];
  const parts = new Map<string, CultivarPart | null>();
  for (const b of blocksIn(text)) {
    if (!parts.has(b.part)) {
      const p = await readPart(deps, b.part);
      parts.set(b.part, p && await canRead(deps, p, actor) ? p : null);
    }
    const part = parts.get(b.part) ?? null;
    const state: CopyState = b.now === b.taken ? 'as-taken' : (b.why ? 'changed' : 'changed-without-reason');
    const held = part?.versions.find((v) => v.hash === b.taken);
    let update: CopyRow['update'] = null;
    if (part && part.status !== 'retired') {
      // For a part offered to the whole node, no version newer than the one the operator approved (decision 10).
      const offered = recommendedVersion(part, actor);
      // An app on a version this node does not hold is offered the recommended one too.
      if (offered && offered.hash !== b.taken && (!held || offered.label > held.label)) {
        const kept = held ? summarise(currentRun(part, offered.hash), held.label) : null;
        const urgent = part.versions.filter((v) => v.urgent && v.label <= offered.label && (!held || v.label > held.label)).map((v) => v.urgent!).join(' ');
        update = { hash: offered.hash, version: offered.label, what: offered.what, ...(urgent ? { urgent } : {}), keeps: kept ? { passed: kept.passed, of: kept.of } : null };
      }
    }
    rows.push({
      part: b.part, known: !!part,
      ...(part ? { job: part.job, use: part.use } : {}),
      taken: { hash: b.taken, version: held?.label ?? null },
      state, why: b.why, now: b.now, update,
      ...(part?.status === 'retired' ? { retired: true as const } : {}),
    });
  }
  return rows;
}

/** The parts whose card says they were harvested from this app, with how many apps hold each. */
async function harvestedFrom(deps: CultivarDeps, actor: Actor, appRef: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const part of await listParts(deps)) {
    if (part.origin.app !== appRef || !(await canRead(deps, part, actor))) continue;
    const holders = await holdersOf(deps, part.name);
    out.push({ part: part.name, job: part.job, use: part.use, status: part.status, versions: part.versions.length, held_by_apps: holders.apps });
  }
  return out;
}

const asText = (app: { mimeType: string; data: Buffer | Uint8Array }): string =>
  (/html|javascript|json|text/i.test(app.mimeType) ? Buffer.from(app.data).toString('utf8') : '');

/**
 * One app: the parts it holds, the parts harvested from it, and its sign. For the app's owner (or
 * one of their agents) and the node's operator. Anyone else meets a missing app, so the answer
 * does not confirm an app the listing would not show them.
 */
export async function appParts(deps: CultivarDeps, c: CallerContext, owner: string, name: string): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  // No owner, or "-" in the route's owner place, is the caller's own account.
  const ownerName = localAccountName(owner && owner !== '-' ? owner : actor.ownerGhii);
  // `name` can arrive with the `.html` that the path middleware or the MCP input rule added, which only an
  // existing app gets, so the message holds the name without it.
  const notFound = refuse(404, 'NOT_FOUND', `No published app "${appDisplayName(name)}" under "${ownerName}" that you own.`);
  let app = null;
  for (const filename of appFilenameCandidates(name)) {
    app = await deps.storage.getAppByOwnerName(ownerName, filename);
    if (app) break;
  }
  if (!app || (app.ownerGaii !== actor.ownerGhii && !actor.operator)) return notFound;
  const ref = `${ownerName}/${app.filename}`;
  const liveText = asText(app);
  const draft = await deps.storage.getAppDraft(app.ownerGaii, app.filename);
  const sizes = await deps.storage.listAppVersionSizes(app.ownerGaii, app.filename);
  const first = sizes[sizes.length - 1]?.createdAt;
  const [holds, harvested, sign] = await Promise.all([
    copiesInText(deps, actor, liveText),
    harvestedFrom(deps, actor, ref),
    signFor(deps, { ownerName, ownerGhii: app.ownerGaii, filename: app.filename, versionNumber: app.versionNumber, createdAt: app.createdAt, ...(first ? { firstPublishedAt: first } : {}) },
      { liveText, ...(draft ? { draftText: asText(draft) } : {}) }),
  ]);
  return { ok: true, data: { app: ref, version: app.versionNumber, holds, harvested, sign } };
}

/**
 * What a publish says about the app's parts, for the publish answer (app/internal/publish-next-steps.ts).
 * A note, never a refusal: each line is something the builder acts on in its own time. Undefined
 * when the app holds no part and nothing large left with this version.
 */
export async function publishStep(
  deps: CultivarDeps, app: { ownerName: string; filename: string; versionNumber: number }, html: string, earlierHtml?: string,
): Promise<Record<string, unknown> | undefined> {
  const ownerGhii = `${app.ownerName}@${deps.config.nodeId}`;
  const rows = await copiesInText(deps, { principal: ownerGhii, ownerGhii, operator: false }, html);
  let removed: Removal | null = null;
  if (earlierHtml) {
    removed = await removalByPublish(deps, { ownerName: app.ownerName, filename: app.filename, version: app.versionNumber }, earlierHtml, html)
      .catch((err) => { logger.warn('cultivar: the removal check did not run; the publish stands', { error: String(err) }); return null; });
  }
  if (!rows.length && !removed) return undefined;
  const notes: string[] = [];
  for (const r of rows) {
    const version = r.taken.version === null ? r.taken.hash : `version ${r.taken.version}`;
    if (!r.known) {
      notes.push(`"${r.part}": the marks name a part this node's Cultivar does not hold (or one you cannot read). The copy runs as the app's own code; nothing is offered for it here.`);
      continue;
    }
    if (r.state === 'changed-without-reason') {
      notes.push(`"${r.part}": the copy differs from ${version}, which its mark says it took, and gives no reason. Add one line under the first mark, /* cultivar:changed <why this copy differs> */, so the next update can tell what you meant from a fault.`);
    }
    if (r.update) {
      notes.push(`"${r.part}": version ${r.update.version} is offered${r.update.urgent ? `, and it is marked urgent: ${r.update.urgent.replace(/[.\s]+$/, '')}` : ''}. `
        + (r.update.keeps ? `It keeps ${r.update.keeps.passed} of the ${r.update.keeps.of} promises of the version this app took. ` : '')
        + `Take it with aimeat_cultivar_take { part: "${r.part}", from: "${r.taken.hash}" } when you judge it worth taking; the app keeps running its copy until then.`);
    }
  }
  if (removed) {
    notes.push(`This version removed about ${Math.round(removed.bytes / 1024)} kB of what version ${removed.from_version} held, and the app is in use. Version ${removed.from_version} still holds it: `
      + 'if a part of it would serve other apps, read that version with the harvest reading (skill aimeat-cultivar) before it is forgotten.');
  }
  return {
    holds: rows.map((r) => ({ part: r.part, taken: r.taken, state: r.state, ...(r.why ? { why: r.why } : {}), ...(r.update ? { update: { version: r.update.version, hash: r.update.hash } } : {}) })),
    ...(removed ? { removed } : {}),
    ...(notes.length ? { notes } : {}),
  };
}

export type { AppSign };
