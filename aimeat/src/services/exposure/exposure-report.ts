/**
 * @file src/services/exposure/exposure-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The exposure report: everything of one person that someone outside can read, at
 *   which level, and how to close each (plan doc-mvcn6c7e4e5q, V6.2). It answers the question a
 *   person asks before they put anything in with their AI: "what can a stranger see of mine?"
 *
 *   ONE IMPLEMENTATION for GET /v1/exposure/mine, the MCP tool aimeat_exposure_report on both MCP
 *   surfaces and the CLI dispatch (which proxies the route), and the operator's node-wide variant
 *   behind GET /v1/admin/exposure, which runs the same sources for every account and keeps only the
 *   numbers.
 *
 *   HONEST ABOUT ITS EDGES. A source that fails is named in `failed` and the rest of the report
 *   stands: a report that went blank because one kind could not be read would say "nothing is
 *   exposed". The item list of a kind stops at EXPOSURE_ITEM_CAP and the kind is named in `capped`;
 *   the counts are always of everything found. `notes` says what the report does not count and why.
 *   On a node set to show its content to its own accounts only (config contentAccess 'signed-in'),
 *   every public and link item is listed as signed-in, and the first note says why.
 *
 *   A RECORD THE CALLER MAY NOT SEE IS NOT LISTED TO THEM. Each record or file item, and each app,
 *   board, organism and workspace share, passes the caller's classification reader before it is
 *   listed, decided on its EFFECTIVE label (classification/effective.ts: its own, raised to its
 *   workspace's, organism's, board's or app's), so an AI is not handed the key of a record the
 *   person's classification hides from AI; it is counted, and `hidden_by_classification` says how
 *   many.
 *   A report with every source failed is no report: exposureUnreadable() says so, and the doors
 *   answer it as a failure.
 *
 *   CONFLICTS FIRST (plan doc-mvdipuyqraas, L4.1). Where classification is on, each item that has a
 *   classification address carries `classification`: its effective label (name, colour, where it came
 *   from), the label's audience cap, and whether the item's level is wider than the cap. Such an item
 *   is a CONFLICT unless the owner's 'audience' exception covers it (then `excepted`), and conflicts
 *   are listed before everything else. `classification` on the report counts them; the node-wide
 *   report counts them for the operator. The report changes nothing (decision 10.3):
 *   exposure-classification.ts decides, and the person or their AI lowers the level.
 * @structure ExposureReport · ReportedItem · NodeExposureReport · buildExposureReport ·
 *   buildNodeExposureReport · exposureUnreadable · EXPOSURE_UNREADABLE_MESSAGE
 * @usage
 *   const report = await buildExposureReport(createExposureContext(storage, config), 'alice', reader);
 * @version-history
 *   v1.8.0 — 2026-11-01 — Each item carries `close` and, where the node words its title, `title_parts`;
 *     the report carries `note_codes` and `item_cap` beside `notes`, so a page says them in its language
 *     while the English sentences stay for an AI (WP9c).
 *   v1.7.0 — 2026-11-01 — An item carries its freshness, a named share's facts (`share`) and an outside
 *     party's (`party`) out of the report; outward() dropped the freshness the sources attached (WP9a).
 *   v1.6.0 — 2026-11-01 — The counts carry the level `named` (outside parties, plan doc-mvwxcas3dom3, D3).
 *   v1.5.0 — 2026-10-25 — On a closed node an app opened to the internet stays public in the report,
 *     with how to close its opening (services/internet-opening/); the node note names the exception.
 *   v1.4.0 — 2026-10-18 — Each item's effective classification and audience cap, the conflicts listed
 *     first, and their number on the report and on the node-wide report (plan doc-mvdipuyqraas, L4.1).
 *   v1.3.0 — 2026-10-18 — The places carry a classification address too, and the reader decides on
 *     the effective label (plan doc-mvdipuyqraas, L1.3).
 *   v1.2.0 — 2026-10-18 — NODE_SIGNED_IN_NOTE says that what is made public now is saved for signed-in accounts (plan V1.6).
 *   v1.1.0 — 2026-10-18 — exposureUnreadable: every source failed is answered as a failure, not as an
 *     empty report (test/unit/node-mcp-error-flag.test.ts).
 *   v1.0.0 — 2026-10-17 — Initial (plan doc-mvcn6c7e4e5q, V6.2).
 */
import { logger } from '../../utils/logger.js';
import { errorFields } from '../../utils/error-fields.js';
import type { ContentReader } from '../classification/reader.js';
import { signedInOnly } from '../../config/visibility.js';
import { openingOfApp } from '../internet-opening/opening-registry.js';
import {
  type ExposureContext, type ExposureFound, type ExposureItem, type ExposureKind, type ExposureLevel,
  KINDS, LEVELS, EXPOSURE_ITEM_CAP, closeAs,
} from '../classification/exposure-types.js';
import { EXPOSURE_SOURCES } from './internal/exposure-sources.js';
import { classifyExposure, type ItemClassification } from './internal/exposure-classification.js';

/** An item as the report lists it: with its classification where classification is on. */
export type ReportedItem = ExposureItem & { classification?: ItemClassification };

/** How many items are over their classification's audience cap; present only where classification is on. */
export interface ExposureConflictCounts {
  /** Items whose level is wider than their effective classification allows, with no exception. */
  conflicts: number;
  /** Items over the cap that the owner's 'audience' exception lets stay. */
  excepted: number;
}

/** How many things, at which level, overall and per kind. */
export interface ExposureCounts {
  total: number;
  by_level: Record<ExposureLevel, number>;
  /** Only the kinds with something exposed. */
  by_kind: Partial<Record<ExposureKind, Record<ExposureLevel, number>>>;
}

export interface ExposureReport {
  /** The account the report is about, as a GHII. */
  owner: string;
  generated_at: string;
  counts: ExposureCounts;
  /** Conflicts first, then the widest level first, then by kind. At most EXPOSURE_ITEM_CAP per kind. */
  items: ReportedItem[];
  /** Present when classification is on for the account or any item: the conflicts, counted. */
  classification?: ExposureConflictCounts;
  /** The kinds whose item list was cut at EXPOSURE_ITEM_CAP. Their counts are complete. */
  capped: ExposureKind[];
  /** The kinds that could not be read this time. Their counts are missing, not zero. */
  failed: ExposureKind[];
  /**
   * How many items are counted but not listed because their classification hides them from this
   * caller (an AI, when the person's or an organism's classification hides content from AI).
   */
  hidden_by_classification: number;
  /** What the report does not count, and why. */
  notes: string[];
  /** The code of each note, in the same order, and the item cap one of them names: a page's own words. */
  note_codes: string[];
  item_cap: number;
}

export interface NodeExposureReport {
  generated_at: string;
  /** Accounts read. */
  owners: number;
  /** True when the node holds more accounts than one report reads (NODE_OWNER_CAP). */
  owners_capped: boolean;
  /** Each thing once, however many accounts can close it. */
  counts: ExposureCounts;
  /** The accounts with the most exposed, widest first: numbers only, no item. */
  top_owners: Array<{ owner: string; total: number; by_level: Record<ExposureLevel, number> }>;
  /** The kinds that could not be read for at least one account, with how many accounts. */
  failed: Partial<Record<ExposureKind, number>>;
  /** Present when classification is on for any account: each conflicting thing counted once. */
  classification?: ExposureConflictCounts;
  notes: string[];
}

/** The most accounts the node-wide report reads in one run. */
export const NODE_OWNER_CAP = 5000;
/** How many accounts the node-wide report names. */
const TOP_OWNERS = 50;

/** Kinds whose item id is unique only within one account (a memory key, a filename). */
const ACCOUNT_SCOPED_IDS: ReadonlySet<ExposureKind> = new Set(['memory', 'file', 'app', 'knowledge', 'skill', 'portfolio']);

export const EXPOSURE_NOTES: readonly string[] = [
  'A download address made to give out one file (a presigned link) is not counted: it ends by itself, and the person gave it to someone on purpose.',
  'An app with an access code, an app an operator hid, and a workspace share behind a password are not counted: a stranger needs the code or the password as well.',
  'Sharing groups, workspace rosters and records shared into a workspace are not counted: each names the people who read.',
  'A shared workspace page is counted as an anonymous visitor would be given it. It is listed for the workspace\'s creator and for the organism\'s creator, owners and admins, because each of them can close it.',
  'An EXCHANGE offering or need stays a public record after it leaves the market; it is counted until the record is deleted.',
  `Each kind lists at most ${EXPOSURE_ITEM_CAP} items. The counts include everything found.`,
  'Some lists are read up to a limit of the store: EXCHANGE offerings and needs (5000 each on this server) and the records of one shared workspace space (5000).',
];

function emptyLevels(): Record<ExposureLevel, number> {
  return { public: 0, link: 0, 'signed-in': 0, organism: 0, named: 0 };
}

/**
 * An item as a node set to signed-in content access serves it: no wider than its own accounts, except
 * an app opened to the internet (services/internet-opening/), which everyone reads until its opening ends.
 */
function lowerToSignedIn(f: ExposureFound, ownerName: string): ExposureFound {
  if (f.kind === 'app' && (f.level === 'public' || f.level === 'link')) {
    const opening = openingOfApp(ownerName, f.id);
    if (opening) {
      return {
        ...f, level: 'public',
        how_to_close: `It is open to everyone on the internet until ${(opening.until ?? '').slice(0, 10)}, by an opening with its own reason and history. `
          + `Close it with aimeat_app_internet_close (DELETE /v1/apps/${encodeURIComponent(ownerName)}/${encodeURIComponent(f.id)}/internet-opening); it then reads as signed-in again.`,
        close: closeAs('app-internet', {
          date: (opening.until ?? '').slice(0, 10), tool: 'aimeat_app_internet_close',
          route: `DELETE /v1/apps/${encodeURIComponent(ownerName)}/${encodeURIComponent(f.id)}/internet-opening`,
        }),
      };
    }
  }
  return f.level === 'public' || f.level === 'link' ? { ...f, level: 'signed-in' } : f;
}

/** The notes, with the node's own setting when it narrows every level. */
function notesFor(ctx: ExposureContext): string[] {
  return signedInOnly(ctx.config)
    ? [NODE_SIGNED_IN_NOTE, ...EXPOSURE_NOTES]
    : [...EXPOSURE_NOTES];
}

/** The code of each EXPOSURE_NOTES sentence, in order: what a page says in its language. */
export const EXPOSURE_NOTE_CODES: readonly string[] = ['presigned', 'access-code', 'named-readers', 'workspace-page', 'market-record', 'item-cap', 'store-limit'];

/** The notes' codes, in the order of notesFor. */
function noteCodesFor(ctx: ExposureContext): string[] {
  return signedInOnly(ctx.config) ? ['signed-in-node', ...EXPOSURE_NOTE_CODES] : [...EXPOSURE_NOTE_CODES];
}

export const NODE_SIGNED_IN_NOTE = 'This server shows its content to its own signed-in accounts only (the operator\'s setting), so nothing here is open to strangers or to someone who only holds a link: what would otherwise be public is listed as signed-in, and what is made public now is saved for signed-in accounts. The one exception is an app opened to the internet, with the forms it uses: it is listed as public until its opening ends.';

/**
 * An item as the report hands it out: the content address a source attached stays behind, and the
 * classification exposure-classification.ts decided for it comes along.
 */
function outward(f: ExposureFound, cls?: ItemClassification): ReportedItem {
  return {
    kind: f.kind, id: f.id, title: f.title, level: f.level,
    ...(f.title_parts ? { title_parts: f.title_parts } : {}),
    ...(f.organism_id ? { organism_id: f.organism_id } : {}),
    ...(f.url ? { url: f.url } : {}),
    how_to_close: f.how_to_close,
    ...(f.close ? { close: f.close } : {}),
    ...(f.freshness ? { freshness: f.freshness } : {}),
    ...(f.share ? { share: f.share } : {}),
    ...(f.party ? { party: f.party } : {}),
    ...(cls ? { classification: cls } : {}),
  };
}

function countItems(items: Iterable<ExposureItem>): ExposureCounts {
  const counts: ExposureCounts = { total: 0, by_level: emptyLevels(), by_kind: {} };
  for (const it of items) {
    counts.total++;
    counts.by_level[it.level]++;
    (counts.by_kind[it.kind] ??= emptyLevels())[it.level]++;
  }
  return counts;
}

/** Every source over one account: what each found, and which could not be read. */
async function readAll(
  ctx: ExposureContext, ownerName: string, ownerGhii: string,
): Promise<{ found: Map<ExposureKind, ExposureFound[]>; failed: ExposureKind[] }> {
  const found = new Map<ExposureKind, ExposureFound[]>();
  const failed: ExposureKind[] = [];
  // One source after another: on SQLite every read shares one connection, and the memo lets a later
  // source reuse what an earlier one read.
  // A node that shows its content to its own accounts only serves nothing to a stranger or to a
  // link holder (middleware/content-access-gate.ts), so what would be public or link is signed-in.
  const lower = signedInOnly(ctx.config);
  for (const source of EXPOSURE_SOURCES) {
    try {
      const items = await source.list(ctx, ownerName, ownerGhii);
      found.set(source.kind, lower ? items.map(f => lowerToSignedIn(f, ownerName)) : items);
    } catch (err) {
      logger.warn('exposure: a source could not be read', { ...errorFields(err), kind: source.kind, owner: ownerName });
      failed.push(source.kind);
    }
  }
  return { found, failed };
}

/**
 * True when no source could be read at all. Such a report would say "nothing is exposed" about an
 * account nobody looked at, so the doors answer it as a failure instead (503, an MCP error).
 */
export function exposureUnreadable(report: { failed: readonly unknown[] }): boolean {
  return report.failed.length > 0 && report.failed.length >= EXPOSURE_SOURCES.length;
}

/** The sentence both doors answer an unreadable report with. */
export const EXPOSURE_UNREADABLE_MESSAGE = 'None of the places where your content is stored could be read just now, so no report was made. Try again in a moment.';

/** Conflicts first, then the widest level, then the order of KINDS, then the title. */
function byExposure(a: ReportedItem, b: ReportedItem): number {
  return Number(!!b.classification?.conflict) - Number(!!a.classification?.conflict)
    || LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)
    || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)
    || a.title.localeCompare(b.title);
}

/**
 * Everything of one account that someone outside can read. `ownerName` is the bare account name;
 * `reader` is the caller's classification reader (services/classification/reader.ts): a record or a
 * file whose classification hides it from this caller is counted and not listed.
 */
export async function buildExposureReport(ctx: ExposureContext, ownerName: string, reader: ContentReader): Promise<ExposureReport> {
  const ownerGhii = `${ownerName}@${ctx.config.nodeId}`;
  const { found, failed } = await readAll(ctx, ownerName, ownerGhii);
  const all: ExposureFound[] = [...found.values()].flat();
  // Every item found, hidden ones included: the conflict counts are of everything, as the counts are.
  const cls = await classifyExposure(ctx, ownerGhii, all);
  const shown: ReportedItem[] = [];
  const capped: ExposureKind[] = [];
  let hidden = 0;
  for (const [kind, items] of found) {
    const visible = await reader.show(items, f => f.content ?? null);
    hidden += items.length - visible.length;
    const ordered = visible.map(f => outward(f, cls.items.get(f))).sort(byExposure);
    if (ordered.length > EXPOSURE_ITEM_CAP) capped.push(kind);
    shown.push(...ordered.slice(0, EXPOSURE_ITEM_CAP));
  }
  return {
    owner: ownerGhii,
    generated_at: new Date(ctx.nowMs).toISOString(),
    counts: countItems(all),
    items: shown.sort(byExposure),
    ...(cls.on ? { classification: { conflicts: cls.conflicts, excepted: cls.excepted } } : {}),
    capped,
    failed,
    hidden_by_classification: hidden,
    notes: notesFor(ctx),
    note_codes: noteCodesFor(ctx),
    item_cap: EXPOSURE_ITEM_CAP,
  };
}

/**
 * The node-wide numbers for the operator: every account read with the same sources, each thing
 * counted once however many accounts can close it, and the accounts with the most exposed. No item
 * leaves this function, only counts.
 */
export async function buildNodeExposureReport(ctx: ExposureContext): Promise<NodeExposureReport> {
  const owners = await ctx.storage.listOwners();
  const read = owners.slice(0, NODE_OWNER_CAP);
  const unique = new Map<string, ExposureItem>();
  // The things over their cap, each once, keyed as `unique` is: true a conflict, false excepted.
  const overCap = new Map<string, boolean>();
  let classificationOn = false;
  const perOwner: NodeExposureReport['top_owners'] = [];
  const failed: Partial<Record<ExposureKind, number>> = {};
  for (const o of read) {
    const ghii = `${o.name}@${ctx.config.nodeId}`;
    const { found, failed: f } = await readAll(ctx, o.name, ghii);
    for (const k of f) failed[k] = (failed[k] ?? 0) + 1;
    const mine: ExposureItem[] = [];
    const cls = await classifyExposure(ctx, ghii, [...found.values()].flat());
    classificationOn ||= cls.on;
    for (const items of found.values()) {
      for (const it of items) {
        mine.push(it);
        const key = `${it.kind}|${ACCOUNT_SCOPED_IDS.has(it.kind) ? o.name : ''}|${it.id}|${it.level}`;
        unique.set(key, it);
        const c = cls.items.get(it);
        if (c?.conflict || c?.excepted) overCap.set(key, c.conflict);
      }
    }
    if (mine.length) {
      const c = countItems(mine);
      perOwner.push({ owner: o.name, total: c.total, by_level: c.by_level });
    }
  }
  perOwner.sort((a, b) => LEVELS.reduce((d, lv) => d || b.by_level[lv] - a.by_level[lv], 0) || b.total - a.total);
  return {
    generated_at: new Date(ctx.nowMs).toISOString(),
    owners: read.length,
    owners_capped: owners.length > read.length,
    counts: countItems(unique.values()),
    top_owners: perOwner.slice(0, TOP_OWNERS),
    failed,
    ...(classificationOn ? { classification: {
      conflicts: [...overCap.values()].filter(Boolean).length,
      excepted: [...overCap.values()].filter(v => !v).length,
    } } : {}),
    notes: notesFor(ctx),
  };
}
