/**
 * @file src/services/transparency/transparency-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The documentation duty, answered from data instead of from a spreadsheet
 *   (TARGET-058 Phase 8). Section 2, Commitment 2 of the GPAI Code of Practice asks a provider to
 *   keep documentation of what it marks and how; this rolls that up out of the provenance records
 *   the node already holds, so the answer is what the node actually did rather than what somebody
 *   remembered to write down.
 *
 *   ONE ROLL-UP, THREE SURFACES. The operator report, the per-owner "what my agents published" view
 *   and the scheduled sweep all read from here, and all three ask the storage layer the SAME
 *   question — `aiProvenanceFacets` for the counts, `listAiProvenance` for the rows. If the sweep
 *   counted one population while the report displayed another, the disagreement would surface as a
 *   contradiction in front of a regulator, which is the worst possible place to find it.
 *
 *   THE NUMBER THAT MATTERS IS `unlabelled`. Publicly readable content, produced with nobody
 *   reading the substance, carrying no computed disclosure. That is the Article 50(4) failure case,
 *   and on the evidence of Phases 4, 5 and 6 it keeps arriving through a door nobody thought of.
 *
 *   ABSENCE IS NOT INNOCENCE, AND THE REPORT SAYS SO. Content with NO provenance record at all does
 *   not appear in these counts — it cannot, there is nothing to count. `scope` carries that
 *   sentence, because a total that reads as "everything on this node" would be the one misleading
 *   number in a compliance artefact.
 *
 *   ONE POPULATION, READ ONCE. The facet query and the share scan evaluate the public test over
 *   every record of the window, and a node mints a record per AI write (81 000 in thirty days on
 *   the node this was measured on, 2026-11-26). A caller that builds a report and its detail list
 *   passes one `provenancePopulations()` reader to both, so each is one statement per request.
 * @structure
 *   - AiTransparencyReport — the shape both surfaces serve
 *   - provenancePopulations(storage, config) — a request's reader: each population is read once
 *   - buildAiTransparencyReport(storage, opts) — the roll-up
 *   - listUnlabelledPublic(storage, opts) — the sweep's population, as rows
 * @usage
 *   const populations = provenancePopulations(storage, config);
 *   const report = await buildAiTransparencyReport(storage, { sinceDays: 30, config, populations });
 *   const detail = await listUnlabelledPublic(storage, { sinceDays: 30, config, populations });
 *   res.json(success(config.nodeId, report));
 * @version-history
 *   v1.4.0 — 2026-12-23 — One decision for "unlabelled" in the count and the list: a model had a part,
 *     nobody read it, no label is owed. The window is 1 to 3650 days in the report and the list. The
 *     apps with a disclosure gap are read past the first thousand, and a served page counts as public
 *     (security review portion 38, F-043f310389, F-d516b3e088, F-696576e5ff, coherence C1).
 *   v1.3.0 — 2026-11-26 — provenancePopulations(): a report and its detail list read the facets and
 *     the share scan once. listUnlabelledPublic reads its rows in one statement, by the fact
 *     combinations the facets counted as unlabelled, and without the count: it read every public
 *     unreviewed row 500 at a time with a count per page, and stopped after 5 000 rows, so
 *     unlabelled rows older than 5 000 labelled ones were never listed.
 *   v1.2.1 — 2026-11-05 — Moved unchanged from src/services/ai-transparency-report.ts to src/services/transparency/transparency-report.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.2.0 — 2026-10-16 — With `config`, content an open workspace share serves to anyone counts as
 *     public in the roll-up and in the unlabelled list (services/share-provenance.ts
 *     sharePublicInScope); the SQL rule sees no share, so a shared page an AI wrote was counted as
 *     private while every surface serving it labelled it.
 *   v1.1.0 — 2026-10-08 — `labelled` and `unlabelled` count the label each public record owes NOW
 *     (the serve-time decision), not the `required` flag stored at mint: content made public after
 *     its record was minted had counted as unlabelled while every surface labelled it. The options
 *     take the node's `labelPolicy`.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 8.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AiProvenanceRecordRow, AiProvenanceFacet, AiProvenanceFacts } from '../../storage/interface.js';
import { sharePublicInScope, SHARE_SCAN_LIMIT } from '../workspace/shared-provenance.js';
import { servedPageProvenanceIn } from '../page-provenance/served-page.js';
import { AI_PROVENANCE_SPEC_V1, levelInvolvesModel, type AiProvenance, type AiProvenanceLevel } from '../../models/ai-provenance-schemas.js';
import { disclosureFor, type DisclosureLabelPolicy } from '../ai-provenance/disclosure.js';
import { servedContext } from '../ai-provenance/disclosure-served.js';

/** The most rows the storage listing answers at once (AiProvenanceListQuery.limit). */
const LIST_PAGE = 500;

/** The window the trend is computed over when a caller does not choose one. */
export const DEFAULT_TREND_DAYS = 30;

export interface AiTransparencyReport {
  /** What population these numbers describe. Read this before reading the numbers. */
  scope: {
    owner_ghii: string | null;
    since: string | null;
    /** The sentence that stops a total being read as "everything published on this node". */
    note: string;
  };
  /** Every provenance record in scope. */
  total: number;
  /** Records whose content an anonymous visitor can read right now. */
  public_total: number;
  /** Public items by how much a person was involved. The Article 50(4) axis. */
  public_by_human_involvement: Record<string, number>;
  /** Public items by what the record says the content is. */
  public_by_level: Record<string, number>;
  /**
   * THE number: public, nobody read the substance, and no label was computed as required. Each one
   * is an item a visitor is reading without being told a model wrote it.
   */
  unlabelled: number;
  /** Public items where a label WAS computed as required — the working case, for contrast. */
  labelled: number;
  /** Daily counts over the window: `{ day, public, unlabelled }`, oldest first. */
  trend: Array<{ day: string; public: number; unlabelled: number }>;
  /** Apps that declare they generate content while the publish check recorded a disclosure gap. */
  apps_declaring_generation_with_gap: Array<{ owner: string; filename: string; gap: string }>;
}

export interface ReportOptions {
  /** Restrict to one account — the per-owner view. */
  ownerGhii?: string;
  /** Trend + filter window in days. */
  sinceDays?: number;
  /** The node's label posture, `config.aiLabelPublic`. Each label is decided under it. */
  labelPolicy?: DisclosureLabelPolicy;
  /**
   * The node's configuration. With it, content an open workspace share serves to anyone counts as
   * public (services/workspace/shared-provenance.ts sharePublicInScope), as every surface that serves it now
   * decides its label; without it only the SQL rule counts, which sees no share.
   */
  config?: AimeatConfig;
  /**
   * The request's population reader (provenancePopulations). A caller that builds a report and its
   * detail list passes the same one to both, so the facet query and the share scan run once. The
   * reader carries its own configuration; without one, each call reads its population itself.
   */
  populations?: ProvenancePopulations;
}

/** What a report counts: the facets of one account or the node since a day, and what open shares add. */
export interface ProvenancePopulation {
  /** The start of the window, or undefined for every record. */
  since: string | undefined;
  facets: AiProvenanceFacet[];
  /** The records an open workspace share serves to anyone; null when the reader has no configuration. */
  shared: { rows: AiProvenanceRecordRow[]; facts: CountedFacts[]; capped: boolean } | null;
}

/** Reads a population the first time it is asked for, and answers the same one after that. */
export type ProvenancePopulations = (scope: { ownerGhii?: string; days?: number }) => Promise<ProvenancePopulation>;

/**
 * A reader for one request. `days` absent is every record. Two reads of the same account and
 * window share one facet query and one share scan; the window starts when it is first read.
 */
export function provenancePopulations(storage: Storage, config?: AimeatConfig): ProvenancePopulations {
  const read = new Map<string, Promise<ProvenancePopulation>>();
  return (asked) => {
    const scope = { ownerGhii: asked.ownerGhii, days: windowDays(asked.days) };
    const key = `${scope.ownerGhii ?? ''}|${scope.days ?? 'all'}`;
    let population = read.get(key);
    if (!population) {
      population = (async () => {
        const since = scope.days === undefined ? undefined : sinceIso(scope.days);
        const facets = await storage.aiProvenanceFacets({ ownerGhii: scope.ownerGhii, since });
        const shared = config ? await shareOpenedFacts(storage, config, { ownerGhii: scope.ownerGhii, since }) : null;
        return { since, facets, shared };
      })();
      read.set(key, population);
    }
    return population;
  };
}

/** One record's facts, as the facet query groups them: what a share-public record adds to the counts. */
type CountedFacts = { humanInvolvement: string; level: string; day: string; mediaKind: string | null; reason: string | null; count: number };

/**
 * The records in scope an open workspace share serves to anyone, as facts the roll-up counts. The
 * facet query counted each of them in `total` as not public, so they are added to the public counts
 * only. A welcome page and a company's page are served to anyone from an owner-only file, which the
 * facet query cannot see either, so their records are read here too. `capped` when the candidates of
 * either kind ran past the scan limit.
 */
async function shareOpenedFacts(
  storage: Storage, config: AimeatConfig, scope: { ownerGhii?: string; since?: string },
): Promise<{ rows: AiProvenanceRecordRow[]; facts: CountedFacts[]; capped: boolean }> {
  const [shared, pages] = await Promise.all([
    sharePublicInScope(storage, config, scope),
    servedPageProvenanceIn(storage, config, { scan: scope }),
  ]);
  const ids = new Set([...shared.ids, ...pages.ids]);
  const capped = shared.capped || pages.capped;
  const rows = ids.size ? await storage.getAiProvenanceMany([...ids]) : [];
  const facts = rows.map(r => ({
    humanInvolvement: r.record.humanInvolvement ?? 'unstated', level: r.record.level ?? 'unstated',
    day: r.generatedAt.slice(0, 10), mediaKind: r.record.mediaKind ?? null, reason: r.record.disclosure?.reason ?? null, count: 1,
  }));
  return { rows, facts, capped };
}

/** The longest window a caller may ask for: ten years. */
const MAX_WINDOW_DAYS = 3650;

/** The window every reader of these numbers uses, 1 to 3650 days; absent stays absent, every record. */
function windowDays(days: number | undefined): number | undefined {
  return days === undefined || Number.isNaN(days) ? undefined : Math.min(Math.max(days, 1), MAX_WINDOW_DAYS);
}

function sinceIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

/** Did nobody read the substance? The population the storage query `unreviewedPublicOnly` lists. */
const unreviewed = (humanInvolvement: string): boolean => humanInvolvement === 'none' || humanInvolvement === 'light-review';

/**
 * Is a PUBLIC record with these facts an item a visitor reads without being told a model made it?
 * Asked by the count and by the list, so the number and the rows under it are one population. Three
 * things at once: a model had a part in it, nobody read the substance, and no label is owed as it is
 * served now. What a person wrote alone (`original`) or a program produced (`machine`) has no model
 * to disclose. A level the record does not state counts, because nobody said there was no model.
 */
function isUnlabelled(f: CountedFacts | AiProvenanceFacet, policy: DisclosureLabelPolicy): boolean {
  return unreviewed(f.humanInvolvement) && levelInvolvesModel(f.level as AiProvenanceLevel) && !owedWhenPublic(f, policy);
}

/**
 * Does a PUBLIC record with these facts owe a label now? The same decision a serving surface makes
 * (services/ai/provenance-marks.ts servedDisclosure), from the facts the facet query groups by: the
 * stored `required` flag was decided against the surface the content had at mint, and content made
 * public afterwards would otherwise count as unlabelled while every surface labels it.
 */
function owedWhenPublic(
  f: { level: string; humanInvolvement: string; mediaKind: string | null; reason: string | null },
  policy: DisclosureLabelPolicy,
): boolean {
  const record = {
    spec: AI_PROVENANCE_SPEC_V1, level: f.level, humanInvolvement: f.humanInvolvement,
    generatedAt: new Date(0).toISOString(),
    ...(f.mediaKind ? { mediaKind: f.mediaKind } : {}),
    ...(f.reason ? { disclosure: { required: false, reason: f.reason, short: { en: '-' } } } : {}),
  } as AiProvenance;
  // An unknown level or medium fails the schema in disclosureFor and reads as unstated: not owed.
  return disclosureFor(record, servedContext(record, { visibility: 'public' }), policy).required;
}

/**
 * Roll the provenance records up into the report.
 *
 * `sinceDays` narrows the whole report, not only the trend: an operator asking "what did we publish
 * this month" should get a month's numbers, not a month's chart under a lifetime total.
 */
export async function buildAiTransparencyReport(
  storage: Storage, opts: ReportOptions = {},
): Promise<AiTransparencyReport> {
  const days = opts.sinceDays ?? DEFAULT_TREND_DAYS;
  const population = await (opts.populations ?? provenancePopulations(storage, opts.config))({ ownerGhii: opts.ownerGhii, days });
  const { facets } = population;
  const policy = opts.labelPolicy ?? 'light';

  const report: AiTransparencyReport = {
    scope: {
      owner_ghii: opts.ownerGhii ?? null,
      since: population.since ?? null,
      note: 'Counts describe content this node holds a provenance record for. Content with NO record '
        + 'is UNSTATED and does not appear here — absence of a record is not evidence that a person '
        + 'wrote something.',
    },
    total: 0,
    public_total: 0,
    public_by_human_involvement: {},
    public_by_level: {},
    unlabelled: 0,
    labelled: 0,
    trend: [],
    apps_declaring_generation_with_gap: [],
  };

  const byDay = new Map<string, { day: string; public: number; unlabelled: number }>();
  const countPublic = (f: CountedFacts): void => {
    report.public_total += f.count;
    report.public_by_human_involvement[f.humanInvolvement] =
      (report.public_by_human_involvement[f.humanInvolvement] ?? 0) + f.count;
    report.public_by_level[f.level] = (report.public_by_level[f.level] ?? 0) + f.count;

    // A reviewed item without a label is not a failure (Art. 50(4) exempts it), so counting it
    // here would inflate the one number an operator is meant to act on.
    const unlabelled = isUnlabelled(f, policy) ? f.count : 0;
    report.unlabelled += unlabelled;
    if (owedWhenPublic(f, policy)) report.labelled += f.count;

    const bucket = byDay.get(f.day) ?? { day: f.day, public: 0, unlabelled: 0 };
    bucket.public += f.count;
    bucket.unlabelled += unlabelled;
    byDay.set(f.day, bucket);
  };
  for (const f of facets) {
    report.total += f.count;
    if (f.publiclyLinked) countPublic(f);
  }
  // What an open workspace share serves to anyone: counted in `total` above as not public.
  const shared = population.shared;
  if (shared) {
    for (const f of shared.facts) countPublic(f);
    if (shared.capped) {
      report.scope.note += ` More workspace share candidates were found than one report reads (${SHARE_SCAN_LIMIT}); `
        + 'some shared items may be counted as not public.';
    }
  }
  report.trend = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  report.apps_declaring_generation_with_gap = await appsWithDisclosureGap(storage, opts.ownerGhii);
  return report;
}

/**
 * Apps whose own `<meta name="aimeat-ai">` says they generate content while the publish check
 * recorded a gap — the app-side half of the same question, which no provenance record can answer
 * because the gap is about what the app does at RUNTIME rather than about how its bytes were made.
 *
 * The gap is owner-only information (publicPosture() strips it from the catalogue), so this is only
 * ever reached from an operator route or from an owner's own view.
 */
async function appsWithDisclosureGap(
  storage: Storage, ownerGhii?: string,
): Promise<Array<{ owner: string; filename: string; gap: string }>> {
  // The owner's own view sees their parked and operator-hidden apps (viewerGhii); the operator's
  // view sees every app on the node (adminView). Neither may quietly omit a hidden app: a gap on
  // something currently hidden is exactly what has to be fixed BEFORE it goes back up.
  const page = (limit: number) => storage.listApps(ownerGhii
    ? { ownerGaii: ownerGhii, viewerGhii: ownerGhii, limit }
    : { adminView: true, limit });
  const first = await page(1000);
  // The listing says how many there are: a node with more reads them all, so no gap is left out unsaid.
  const { apps } = first.total > first.apps.length ? await page(first.total) : first;
  const out: Array<{ owner: string; filename: string; gap: string }> = [];
  for (const app of apps) {
    const posture = app.manifest?.aiPosture;
    if (!posture?.gap) continue;
    // Only the ones that actually say they generate something: an app with a gap and no declared
    // modality is the node's guess, and listing guesses beside measurements devalues both.
    if (!posture.generates?.length && !posture.usesAi) continue;
    out.push({ owner: app.ownerName, filename: app.filename, gap: posture.gap.code });
  }
  return out;
}

/**
 * The sweep's population as rows: public items nobody reviewed, carrying no computed label.
 *
 * Newest first, and capped — this feeds a notification and a detail list, both of which a person
 * reads. `total` beside it is the honest count, so a truncated list never reads as the whole story.
 */
export async function listUnlabelledPublic(
  storage: Storage, opts: ReportOptions & { limit?: number } = {},
): Promise<{ items: AiProvenanceRecordRow[]; total: number }> {
  const policy = opts.labelPolicy ?? 'light';
  // No window when the caller names none: every record, as before.
  const population = await (opts.populations ?? provenancePopulations(storage, opts.config))(
    { ownerGhii: opts.ownerGhii, ...(opts.sinceDays !== undefined ? { days: opts.sinceDays } : {}) });
  const since = population.since;
  // The honest total comes from the facets, which cover the whole population in SQL. When it is
  // zero (the usual case, since every public surface decides its label when it serves) no row is
  // read at all.
  const unlabelled = population.facets.filter((f) => f.publiclyLinked && isUnlabelled(f, policy));
  let total = unlabelled.reduce((n, f) => n + f.count, 0);
  const limit = opts.limit ?? 25;
  const items: AiProvenanceRecordRow[] = [];
  // The rows, newest first, in one statement: the label is decided by four facts, and the facets
  // above already say which combinations of them are unlabelled, so the list asks for exactly those
  // rows. Deciding row by row in the process read every public unreviewed row to find a few, and
  // had to stop somewhere; it stopped after 5 000, and whatever was older was never listed.
  if (total > 0) {
    const facts = new Map<string, AiProvenanceFacts>();
    for (const f of unlabelled) {
      facts.set(JSON.stringify([f.humanInvolvement, f.level, f.mediaKind, f.reason]),
        { humanInvolvement: f.humanInvolvement, level: f.level, mediaKind: f.mediaKind, reason: f.reason });
    }
    // One statement for the lists a person reads; a longer list (the sweep) goes on from the last row.
    for (let page = Math.min(limit, LIST_PAGE); page > 0; page = Math.min(limit - items.length, LIST_PAGE)) {
      const last = items.at(-1);
      const { items: rows } = await storage.listAiProvenance({
        ownerGhii: opts.ownerGhii, ...(since ? { since } : {}),
        unreviewedPublicOnly: true, facts: [...facts.values()], noTotal: true, limit: page,
        ...(last ? { before: { generatedAt: last.generatedAt, id: last.id } } : {}),
      });
      items.push(...rows);
      if (rows.length < page) break;
    }
  }
  // What an open workspace share serves to anyone, which the SQL population above cannot see.
  const shared = population.shared;
  if (shared) {
    shared.facts.forEach((f, i) => {
      if (!isUnlabelled(f, policy)) return;
      total += 1;
      if (items.length < limit) items.push(shared.rows[i]!);
    });
  }
  return { items, total };
}
