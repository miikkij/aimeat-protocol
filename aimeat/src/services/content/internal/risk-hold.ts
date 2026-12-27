/**
 * @file src/services/content/internal/risk-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The decisions on content risk marks, for the people who make them: what is marked in
 *   what they decide, the acceptance of a marked item, its withdrawal, and the release of a hold
 *   (docs/internal/content-risk-plan.md, "Hold flow"; docs/internal/content-risk-accept-plan.md).
 *
 *   WHO DECIDES. A person's own items: that person. A workspace's items: the workspace's creator and the
 *   organism's creators and admins (risk-core.ts approversOf). The list reads the caller's own facts and
 *   risk record, and the risk record of every workspace they decide for, one read each.
 *
 *   ACCEPT. A person says a marked item is meant to be so (training or exercise material that instructs
 *   an AI, a runbook they wrote). The item's acceptance takes the fingerprints of its current marks, who
 *   and when; a hold on it is released. Its accepted marks are then listed as accepted, do not warn and do
 *   not make it prepare-only (risk-read.ts). The acceptance names phrases, so it outlives an edit and a
 *   new phrase is marked again. UNACCEPT takes it back. When an agent accepts, the people who decide are
 *   told, so every exception is visible. The operator can forbid acceptance (content_risk.accept deny).
 *
 *   RELEASE. The hold's flag turns to `released`, with who and when; the marks stay, and the content was
 *   never touched. A released hold stays released for the same hash (risk-core.ts).
 *
 *   THE WORD. Accept, unaccept and release need memory:write-reserved, or the account holder in person
 *   (service.ts checks it): an AI that read the marked text must not decide on that text's say, so the
 *   word is one a person grants on purpose, and an agent's refusal carries the address where they do.
 *
 *   A REF names an item: `p:<subject id>` for a person's item, `w:<org>:<ws>:<subject id>` for a
 *   workspace's. The list and the read answer (ContentRisk.ref) give it. The ref of a workspace's
 *   document names who holds the record, since several members can have one at a key; a ref from before,
 *   with the key alone, still names its item (idNamed).
 * @structure RiskItem · listRiskItemsFor · acceptRiskFor · unacceptRiskFor · releaseHeldFor · DECIDE_WORD
 * @usage const items = await listRiskItemsFor(deps, caller, 'open'); await acceptRiskFor(deps, caller, items[0].ref);
 * @version-history
 *   v1.4.0 — 2026-12-23 — A decision is about one member's record: its ref names the holder, and unaccept
 *     takes content_hash as accept and release do; taking back one acceptance at a key took back every
 *     member's (security review portion 41).
 *   2026-12-23 — An entry made from fewer words of an unchanged item is listed with its phrases and decided
 *     by the hash a read gives; the entry of a record in the bin is not listed and not decided (security
 *     review portion 41).
 *   v1.3.0 — 2026-12-23 — An accept and a release can name the words the caller read (content_hash) and
 *     are refused with 409 CONTENT_CHANGED when the item was marked again for other words; the list gives
 *     content_hash, partly_checked and model_skipped, and an item whose label address is not found shows
 *     no words; a decision waits for its own item's check and not for the whole queue (security review
 *     portion 41).
 *   v1.2.0 — 2026-11-22 — The list's newest items carry `place` and `phrases` (the words each mark found,
 *     risk-excerpts.ts) for the Data Wallet's marked-content section; every decision sends the live
 *     change; the acceptance notice links to that section.
 *   v1.1.0 — 2026-11-21 — Every kept item, not only held ones (listRiskItemsFor with a status); accept and
 *     unaccept; an agent's acceptance tells the deciders; RELEASE_WORD became DECIDE_WORD
 *     (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { notify } from '../../notify.js';
import { UNCHANGED } from '../../record-cas.js';
import { workspaceRegistrations } from '../../place/meta-read.js';
import { updateOwnRecord } from '../../content-record/classes.js';
import { allFacts, shardKeyOf } from '../../content-record/facts-store.js';
import { systemOwnerOf } from '../../place/shared-profile-key.js';
import { isApprover, approversOf, openMarks, placeOf, emitRiskChange } from './risk-core.js';
import { contentRiskSettled } from '../risk-intake.js';
import { entryFor } from '../../content-record/risk-entry.js';
import { subjectFromEntry, wordsOf, marksWithWords, type MarkWords } from './risk-excerpts.js';
import { labelAddressOf } from './risk-label.js';
import { readerFor } from '../../classification/reader.js';
import { bindOld, memoryPartsOf, publicIdOf, updateRiskRecord } from '../../content-record/risk-holder.js';
import { isDecidable, isPartial, keysOf, listKept, personRiskKey, riskEntriesAtKey, riskEntryOf, workspaceRiskKey, type RiskHome } from '../../content-record/risk-store.js';
import type { RiskMarks, RiskKind } from '../../content-risk/risk-types.js';
import { ContentError } from './pipeline.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The word that accepts, unaccepts and releases. */
export const DECIDE_WORD = 'memory:write-reserved';

/** held: waits before other people's AIs get it. open: marks nobody accepted. accepted: every mark accepted. */
export type RiskItemStatus = 'held' | 'open' | 'accepted';

export interface RiskItem {
  ref: string;
  /** Where the item lives, in the words a person reads. */
  where: { kind: 'person' } | { kind: 'workspace'; organism_id: string; ws: string };
  /** The id the marks are kept under: `memory:<owner>:<key>`, `comment:<key>`, `dm:<id>` ... */
  subject_id: string;
  status: RiskItemStatus;
  /** The kinds of the marks nobody accepted. */
  kinds: RiskKind[];
  marks: number;
  accepted_marks: number;
  /** When it was marked; for a held item, when the hold began. */
  since: string;
  written_by?: string;
  point: RiskMarks['point'];
  accepted?: { by: string; at: string };
  /** Where the item is, in the words a person reads (risk-core.ts placeOf). */
  place?: string;
  /** Each mark with the phrase it found, rebuilt from the item's words (risk-excerpts.ts); the newest WITH_WORDS items. */
  phrases?: MarkWords[];
  /** The item changed after it was marked: its phrases cannot be shown until it is marked again. */
  changed?: boolean;
  /**
   * The words the marks are about. A decision that names it applies to these words only: when the item
   * was marked again meanwhile, the decision is refused with 409 CONTENT_CHANGED.
   */
  content_hash?: string;
  /** The check did not cover the whole item, or had more marked phrases than it lists. */
  partly_checked?: true;
  /** Why the AI model's part of the check did not run, when the place asks for it. */
  model_skipped?: string;
}

/** How many of the newest items carry their phrases: each costs one read of the item. */
const WITH_WORDS = 50;

function statusOf(m: RiskMarks): RiskItemStatus {
  if (m.hold?.status === 'held') return 'held';
  // An item that was not checked to its end is accepted for its exact words, not for the phrases alone.
  if (isPartial(m) && m.accepted?.hash !== m.contentHash) return 'open';
  return openMarks(m.marks, m.accepted).length ? 'open' : 'accepted';
}

const toItem = (ref: string, where: RiskItem['where'], subjectId: string, m: RiskMarks): RiskItem => {
  const open = openMarks(m.marks, m.accepted);
  return {
    ref, where, subject_id: subjectId, status: statusOf(m), kinds: [...new Set(open.map((x) => x.kind))],
    marks: m.marks.length, accepted_marks: m.marks.length - open.length,
    since: m.hold?.status === 'held' ? m.hold.since : m.at, point: m.point,
    ...(m.writtenBy ? { written_by: m.writtenBy } : {}),
    ...(m.accepted ? { accepted: { by: m.accepted.by, at: m.accepted.at } } : {}),
    content_hash: m.contentHash,
    ...(isPartial(m) ? { partly_checked: true as const } : {}),
    ...(m.modelSkipped ? { model_skipped: m.modelSkipped } : {}),
  };
};

type Source = { kind: string; owner: string; key: string };
interface Found { item: RiskItem; home: RiskHome; id: string; entry: RiskMarks; source?: Source }

/**
 * An entry as it stands for the item's present words (risk-entry.ts), with those words; `about` null when
 * it is about another item that had the same key, or about one that is not stored now.
 */
async function standing(deps: Deps, e: { home: RiskHome; id: string; entry: RiskMarks; source?: Source }): Promise<{ about: RiskMarks | null; hash?: string }> {
  const subject = subjectFromEntry(e.home, e.id, e.source);
  const words = subject ? await wordsOf(deps, subject) : null;
  if (!subject || !words) return { about: e.entry.binned ? null : e.entry };
  return { about: await entryFor(deps, subject, e.entry, words, e.entry.kinds), hash: words.hash };
}

/** Without the entries that stay with a record in the bin, whose item is not there to decide. */
async function withoutBinned(deps: Deps, found: readonly Found[]): Promise<Found[]> {
  const keyOf = (f: Found): string => { const s = subjectFromEntry(f.home, f.id, f.source); return s && 'key' in s ? s.key : ''; };
  const keys = [...new Set(found.filter((f) => f.entry.binned).map(keyOf).filter(Boolean))];
  // One lookup first: most of them are in the bin, and their words are then not asked one by one.
  const stored = new Set(keys.length ? (await deps.storage.getMemoryByKeysAnyOwner(keys)).map((r) => r.key) : []);
  const out: Found[] = [];
  for (const f of found) {
    if (!f.entry.binned || (stored.has(keyOf(f)) && (await standing(deps, f)).about)) out.push(f);
  }
  return out;
}

/**
 * Every kept item the caller decides, newest first; with `status`, only those. The newest WITH_WORDS
 * carry where they are and the phrase of each mark, read from the item itself (risk-excerpts.ts).
 */
export async function listRiskItemsFor(deps: Deps, caller: CallerContext, status?: RiskItemStatus): Promise<RiskItem[]> {
  const found: Found[] = [];
  const me = caller.ownerGhii;
  const self: RiskHome = { kind: 'person', owner: me };
  for (const f of await allFacts(deps.storage, me, { binned: true })) {
    if (isDecidable(f.risk)) found.push({ item: toItem(`p:${f.sourceId}`, { kind: 'person' }, f.sourceId, f.risk), home: self, id: f.sourceId, entry: f.risk, source: f.source });
  }
  for (const h of await listKept(deps.storage, me, personRiskKey)) found.push({ item: toItem(`p:${h.id}`, { kind: 'person' }, h.id, h.marks), home: self, id: h.id, entry: h.marks });
  const name = localAccountName(me);
  const system = systemOwnerOf(deps.config.nodeId);
  for (const m of await deps.storage.listMembershipsByGhii(name)) {
    if (m.status !== 'active') continue;
    const manager = m.role === 'creator' || m.role === 'admin';
    for (const [ws, reg] of await workspaceRegistrations(deps.storage, m.organismId, { nodeId: deps.config.nodeId })) {
      if (!manager && reg.creator !== name) continue;
      const home: RiskHome = { kind: 'workspace', org: m.organismId, ws };
      for (const h of await listKept(deps.storage, system, workspaceRiskKey(m.organismId, ws))) {
        found.push({
          item: toItem(refOf(home, h.id), { kind: 'workspace', organism_id: m.organismId, ws }, publicIdOf(h.id), h.marks),
          home, id: h.id, entry: h.marks,
        });
      }
    }
  }
  const shown = (await withoutBinned(deps, found.filter((f) => !status || f.item.status === status))).sort((a, b) => (a.item.since < b.item.since ? 1 : -1));
  // The words pass the caller's classification reader, as any other read of the content does.
  const reader = readerFor(deps, caller.auth);
  await Promise.all(shown.slice(0, WITH_WORDS).map(async (f) => {
    const subject = subjectFromEntry(f.home, f.id, f.source);
    if (!subject) return;
    f.item.place = placeOf(subject);
    let words = await wordsOf(deps, subject).catch((e: unknown) => {
      logger.warn('contentrisk: the words of a marked item could not be read', { id: f.id, error: String((e as Error)?.message ?? e) });
      return null;
    });
    if (words) {
      const at = await labelAddressOf(deps, subject);
      if (at.target ? !(await reader.show([words], () => at.target)).length : 'unknown' in at) words = null;
    }
    const entry = words ? await entryFor(deps, subject, f.entry, words, f.entry.kinds) : null;
    const { marks, changed } = marksWithWords(entry ?? f.entry, words);
    f.item.phrases = marks;
    if (changed) f.item.changed = true;
  }));
  return shown.map((f) => f.item);
}

const REF_HINT = 'ref names a marked item, as aimeat_content_risk { action: "list" } or a read\'s content_risk.ref gives it: p:<id> or w:<organism>:<workspace>:<id>.';

function parseRef(ref: unknown): { home: RiskHome | 'self'; id: string } {
  if (typeof ref !== 'string' || ref.length > 2048) throw new ContentError('INVALID_INPUT', 400, REF_HINT);
  if (ref.startsWith('p:') && ref.length > 2) return { home: 'self', id: ref.slice(2) };
  const m = /^w:([^:.\s]+):([^:.\s]+):(.+)$/u.exec(ref);
  if (m) return { home: { kind: 'workspace', org: m[1], ws: m[2] }, id: m[3] };
  throw new ContentError('INVALID_INPUT', 400, REF_HINT);
}

/** The ref of an entry of one home. */
const refOf = (home: RiskHome, id: string): string => (home.kind === 'person' ? `p:${id}` : `w:${home.org}:${home.ws}:${id}`);

/** What a decision does to an entry: the entry as it then stands, null to remove it, or UNCHANGED. */
type Change = (m: RiskMarks) => RiskMarks | null | typeof UNCHANGED;

/** The hash a decision names, checked; undefined when the caller names none. */
function wantedHash(given: unknown): string | undefined {
  if (given === undefined || given === null || given === '') return undefined;
  if (typeof given !== 'string' || given.length > 200) throw new ContentError('INVALID_INPUT', 400, 'content_hash is the content_hash that the list or the read\'s content_risk gave with the item.');
  return given;
}

/**
 * A decision on the words the caller saw: refused when the item was marked again for other words.
 * `same` is the entry's own hash when it is about the words `wanted` names (madeForWords).
 */
function onWords(wanted: string | undefined, same: string | undefined, change: Change): Change {
  if (!wanted) return change;
  return (m) => {
    if (m.contentHash !== wanted && m.contentHash !== same) {
      throw new ContentError('CONTENT_CHANGED', 409, 'The item changed after you read it, and its marks are about its new words. Nothing was decided. Read the item or the list again, and decide on what it says now.');
    }
    return change(m);
  };
}

const isChanged = (e: unknown): boolean => e instanceof ContentError && e.code === 'CONTENT_CHANGED';

/**
 * What the entry of a ref is about, when its own hash does not say it. `none`: a deleted item's entry,
 * and no item with its words is stored. `same`: the entry's hash, when it was made from fewer words of
 * the item (risk-entry.ts) and the item's present words are the ones `wanted` names: a read gives their
 * hash, not the entry's.
 */
async function madeForWords(deps: Deps, home: RiskHome, id: string, wanted: string | undefined): Promise<{ none?: true; same?: string }> {
  const kept = await riskEntryOf(deps, home, id);
  const entry = kept?.marks;
  if (!entry || (!entry.binned && (entry.scan || !wanted || wanted === entry.contentHash))) return {};
  const now = await standing(deps, { home, id, entry, source: kept.source });
  if (!now.about) return { none: true };
  return wanted && now.hash === wanted && now.about.contentHash === wanted ? { same: entry.contentHash } : {};
}

/**
 * The id a ref names. A ref from before names a workspace's document by its key alone, and several
 * members can hold a record there (risk-holder.ts): the one that the content_hash names, or the only one
 * that this decision can change (`fits`). When that leaves more than one, the caller says which.
 */
async function idNamed(deps: Deps, home: RiskHome, id: string, wanted: string | undefined, fits: (m: RiskMarks) => boolean): Promise<string | null> {
  const at = home.kind === 'workspace' ? memoryPartsOf(id) : null;
  if (home.kind !== 'workspace' || !at || at.holder) return id;
  const there: Array<{ id: string; entry: RiskMarks; wanted: boolean }> = [];
  for (const { id: one, marks: entry } of await riskEntriesAtKey(deps, home.org, home.ws, at.key)) {
    if (!isDecidable(entry)) continue;
    const { about } = await standing(deps, { home, id: one, entry });
    if (about) there.push({ id: one, entry, wanted: !wanted || entry.contentHash === wanted || about.contentHash === wanted });
  }
  const named = there.filter((e) => e.wanted);
  // None has the words the caller names: the decision on any of them says so (onWords).
  if (named.length < 2) return (named[0] ?? there[0])?.id ?? null;
  const able = named.filter((e) => fits(e.entry));
  if (able.length < 2) return (able[0] ?? named[0]!).id;
  throw new ContentError('INVALID_INPUT', 400, 'Several members have a marked document under this ref, so it does not say which one you mean, and nothing was decided. Take the ref of the one you mean from aimeat_content_risk { action: "list" }, where each has its own, or send the content_hash of its words.');
}

/** A decision that was made: the entry before it, where the item lives, and the item's own ref. */
interface Decided { before: RiskMarks; home: RiskHome; ref: string }

/**
 * One decision, asked again once after the item's own waiting check: a mark found on a read is kept off
 * the request path, so the entry a read's answer is about can still wait in that queue. Null when the
 * caller decides no such entry.
 */
async function decide(
  deps: Deps, caller: CallerContext, ref: unknown, contentHash: unknown, change: Change, fits: (m: RiskMarks) => boolean, done: () => boolean = () => true,
): Promise<Decided | null> {
  const wanted = wantedHash(contentHash);
  const r = parseRef(ref);
  const home: RiskHome = r.home === 'self' ? { kind: 'person', owner: caller.ownerGhii } : r.home;
  if (r.home !== 'self' && !(await isApprover(deps, r.home, caller.principal))) return null;
  const once = async (): Promise<Decided | null> => {
    const id = await idNamed(deps, home, r.id, wanted, fits);
    if (!id) return null;
    const at = await madeForWords(deps, home, id, wanted);
    const before = at.none ? null : await changeEntry(deps, home, id, onWords(wanted, at.same, change));
    return before && { before, home, ref: refOf(home, id) };
  };
  let first: Decided | null = null;
  try {
    first = await once();
  } catch (e) {
    if (!isChanged(e)) throw e;
  }
  if (first && done()) return first;
  await contentRiskSettled(home, r.id);
  return once();
}

/** Apply one decision to an entry, on the version that was read. Answers the entry before the change, or null when there is none. */
async function changeEntry(deps: Deps, home: RiskHome, id: string, change: Change): Promise<RiskMarks | null> {
  let before: RiskMarks | null = null;
  if (home.kind === 'person' && /^(?:file|memory):/u.test(id)) {
    const me = home.owner;
    const writer = { principal: me, ownerGhii: me, scopes: [] as string[], roles: ['owner'] };
    await updateOwnRecord(deps, writer, shardKeyOf(id), (cur) => {
      const shard = { v: 1, items: { ...((cur as { items?: Record<string, { risk?: RiskMarks }> } | undefined)?.items ?? {}) } };
      const f = shard.items[id];
      const risk = f?.risk;
      if (!f || !isDecidable(risk)) return UNCHANGED;
      const next = change(risk);
      before = risk;
      if (next === UNCHANGED) return UNCHANGED;
      if (next) shard.items[id] = { ...f, risk: next };
      else { const rest = { ...f }; delete rest.risk; shard.items[id] = rest; }
      return shard;
    });
  } else {
    const [owner, key] = home.kind === 'person' ? [home.owner, personRiskKey] : [systemOwnerOf(deps.config.nodeId), workspaceRiskKey(home.org, home.ws)];
    await updateRiskRecord(deps.storage, owner, key, async (items) => {
      if (home.kind === 'workspace') await bindOld(deps.storage, items, keysOf(id));
      const cur = items[id];
      if (!isDecidable(cur)) return false;
      before = cur;
      const next = change(cur);
      if (next === UNCHANGED) return false;
      if (next) items[id] = next; else delete items[id];
      return true;
    });
  }
  if (before) await emitRiskChange(deps, home).catch((e: unknown) => logger.warn('contentrisk: the live change was not sent', { error: String((e as Error)?.message ?? e) }));
  return before;
}

const notFound = (): ContentError => new ContentError('NOT_FOUND', 404, 'No marked item of yours, or of a workspace you decide for, has that ref.');

/** Tell the people who decide that an agent accepted marks: every exception is visible. */
async function tellAccepted(deps: Deps, home: RiskHome, ref: string, by: string, count: number): Promise<void> {
  const recipients = home.kind === 'person' ? [home.owner] : await approversOf(deps, home);
  const vars = { ref, by, count: String(count) };
  for (const r of recipients) {
    await notify(deps.storage, r, {
      type: 'content_risk_accepted', title: 'An AI accepted marked content',
      body: `${by} accepted ${count} mark(s) on ${ref}: an AI now uses that text normally. If you did not ask for this, ask your AI to take it back (unaccept).`,
      link: '/v1/profile?tab=dataWallet#dw-risk', i18n: { key: 'content_risk_accepted', vars },
    }).catch((err: unknown) => logger.warn('contentrisk: an acceptance notice was not sent', { recipient: r, error: String(err) }));
  }
}

/**
 * Accept every current mark of one item. A mark found on a read is kept off the request path, so a
 * ref given by a read that is not kept yet waits for that check once. Answers how many marks are now
 * accepted. With `contentHash` (the item's content_hash as the caller read it) the acceptance applies to
 * those words only.
 */
export async function acceptRiskFor(deps: Deps, caller: CallerContext, ref: unknown, contentHash?: unknown): Promise<{ ref: string; accepted: true; marks: number; at: string }> {
  if (deps.config.contentRiskAccept === 'deny') {
    throw new ContentError('ACCEPT_OFF', 403, 'This node does not let anyone accept marked content: its operator decided every mark stays (content_risk.accept deny). A workspace or a person can still switch kinds off in their risk settings.');
  }
  const at = new Date().toISOString();
  let count = 0;
  const change: Change = (m) => {
    const fps = new Set(m.accepted?.fps ?? []);
    for (const x of m.marks) if (x.fp) fps.add(x.fp);
    count = m.marks.filter((x) => x.fp && fps.has(x.fp)).length;
    const hold = m.hold?.status === 'held' ? { ...m.hold, status: 'released' as const, decidedBy: caller.principal, decidedAt: at } : m.hold;
    return { ...m, accepted: { fps: [...fps], by: caller.principal, at, hash: m.contentHash }, ...(hold ? { hold } : {}) };
  };
  const done = await decide(deps, caller, ref, contentHash, change, (m) => statusOf(m) !== 'accepted');
  if (!done) throw notFound();
  if (!caller.inPerson) await tellAccepted(deps, done.home, done.ref, caller.principal, count);
  return { ref: String(ref), accepted: true, marks: count, at };
}

/**
 * Take back an item's acceptance: its marks warn again. An entry left with no marks is removed. With no
 * `contentHash` the acceptance is taken back whatever the item says now; with one, for those words only.
 */
export async function unacceptRiskFor(deps: Deps, caller: CallerContext, ref: unknown, contentHash?: unknown): Promise<{ ref: string; accepted: false; at: string }> {
  const at = new Date().toISOString();
  const done = await decide(deps, caller, ref, contentHash, (m) => {
    if (!m.accepted) return UNCHANGED;
    if (!m.marks.length && !isPartial(m)) return null;
    const rest = { ...m };
    delete rest.accepted;
    return rest;
  }, (m) => !!m.accepted);
  if (!done) throw notFound();
  return { ref: String(ref), accepted: false, at };
}

/**
 * Release one held item. The caller must decide it (its owner, or an approver of its workspace). With
 * `contentHash` (the item's content_hash as the caller read it) the release applies to those words only.
 */
export async function releaseHeldFor(deps: Deps, caller: CallerContext, ref: unknown, contentHash?: unknown): Promise<{ ref: string; released: true; at: string }> {
  const at = new Date().toISOString();
  let held = false;
  const done = await decide(deps, caller, ref, contentHash, (m) => {
    held = false;
    if (m.hold?.status !== 'held') return UNCHANGED;
    held = true;
    return { ...m, hold: { ...m.hold, status: 'released', decidedBy: caller.principal, decidedAt: at } };
  }, (m) => m.hold?.status === 'held', () => held);
  if (!done || !held) throw new ContentError('NOT_FOUND', 404, 'No held item of yours, or of a workspace you decide for, has that ref.');
  return { ref: String(ref), released: true, at };
}
