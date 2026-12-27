/**
 * @file src/services/content/internal/risk-held.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is this item held from this AI reader: the one decision, for every read that gives
 *   content out. risk-read.ts asks it for the answers that carry `content_risk` beside an item and for
 *   the ones that carry nothing (a file download, an export).
 *
 *   WHO IS NEVER HELD FROM. The account holder in person, the person whose item it is, the person who
 *   wrote it, and the people who release it (risk-core.ts isApprover).
 *
 *   WHAT HOLDS AN ITEM. Its stored entry, when the entry is about the words in hand. When it has none,
 *   the marking has not reached the item, could not keep it, or the process stopped before it: then the
 *   rule of the item's home decides here as it does at the write. The home's rule for the point the
 *   words came by is `hold`, somebody else wrote them, and the rules find an open mark: held, and the
 *   item is queued at that point so that the hold is kept and the people who release it are told. An
 *   item that was held and changed stays held while the check of its new words waits, and afterwards
 *   while it has the phrases it was held for, an approver's change included: a hold ends by a release or
 *   by new words without the phrase. A release covers exactly the words that were released: other words
 *   with a phrase the rules find are held again. A home with no hold rule is as open as it always was.
 *
 *   WHERE THE WORDS CAME BY. The waiting write knows (risk-intake.ts contentRiskWaiting). Without one,
 *   an account of this node wrote a shared write, and anything else (a receiver, another node, an
 *   extension) brought it in from outside.
 *
 *   ONE COPY AS THE OTHER. A publish stores the same words under `.latest` and under `.version.N`. The
 *   version record takes the entry of the published copy while the words are the same, and it follows
 *   the workspace's rules. An older version with other words has no entry of its own and nobody could
 *   release it, so it is given with its marks and is not held.
 * @structure ReadItem · RiskReader · rulesFor · placeOfItem · HoldRead (exempt, decide)
 * @usage const holds = new HoldRead(deps, reader); const d = await holds.decide({ place, stored, text, hash, resolved, from });
 * @version-history
 *   2026-12-23 — A released item with other words and the same phrase is held again, by the rule of its home
 *     (security review portion 41).
 *   2026-12-23 — An approver's change ends a hold only when the phrase is gone, as its check decides
 *     (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41): the three copies of the decision in
 *     risk-read.ts made one, and an item the marking has not reached is decided by its home's rule.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { detectRiskRules } from '../../content-record/risk-rules.js';
import { isApprover, marksKnownTo, openMarks } from './risk-core.js';
import { hasPhraseOf, releaseCovers } from '../../content-record/risk-entry.js';
import { contentRiskWaiting, type ArrivedAt } from '../risk-intake.js';
import { homeOf, type RiskHome, type RiskSubject } from '../../content-record/risk-store.js';
import { workspaceDocCopyOfKey, systemOwnerOf } from '../../place/shared-profile-key.js';
import type { ResolvedRisk, RiskMark, RiskMarks } from '../../content-risk/risk-types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/**
 * One item of an answer: what it is, and the words the reader gets. `hash` when the words are not the
 * hashed content (a file's bytes). `from` is who wrote or sent the words when the caller knows it (a
 * message's sender, a post's or comment's author, a record's provenance principal): words from the
 * reading person or their own agents are not checked on the read.
 */
export interface ReadItem {
  subject: RiskSubject; text: string; hash?: string; from?: string | null;
  /** The item's provenance record: its principal names the writer when `from` is not given (one query per answer). */
  provenanceId?: string | null;
  /** A file whose bytes are not its words (a PDF, a picture): `text` is empty and the rules read nothing. */
  noWords?: true;
}

/** Who reads: the caller object (services/caller-context.ts) has these three, and so does riskReaderOf's answer. */
export type RiskReader = Pick<CallerContext, 'inPerson' | 'ownerGhii' | 'principal'>;

/** What the rules find in a text. */
export interface Found { marks: RiskMark[]; truncatedAt?: number; more?: true }

const CACHE_SIZE = 2000;
// process-local: the rules' answer for a hash is the same in every process; a second process computes its own once.
const cache = new Map<string, Found>();

/** The rules on a text, kept by the hash of its words. */
export function rulesFor(text: string, hash: string, r: ResolvedRisk): Found {
  const id = `${hash}|${r.kinds.join(',')}`;
  const hit = cache.get(id);
  if (hit) { cache.delete(id); cache.set(id, hit); return hit; }
  const found = detectRiskRules(text, r.kinds);
  cache.set(id, found);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return found;
}

/** Whose rules apply to an item, and which entry is its own. `version`: a history copy of a published document. */
export interface ItemPlace { subject: RiskSubject; home: RiskHome; version: boolean }

export function placeOfItem(subject: RiskSubject): ItemPlace {
  const m = subject.kind === 'memory' ? /^(organism\.[^.]+\.w\.[^.]+\..+)\.version\.\d+$/u.exec(subject.key) : null;
  if (m && subject.kind === 'memory' && workspaceDocCopyOfKey(`${m[1]}.latest`)) {
    const latest: RiskSubject = { ...subject, key: `${m[1]}.latest` };
    return { subject: latest, home: homeOf(latest), version: true };
  }
  return { subject, home: homeOf(subject), version: false };
}

const homeKey = (h: RiskHome): string => (h.kind === 'person' ? `p:${h.owner}` : `w:${h.org}/${h.ws}`);

/** An account of this node or an agent or an app of one: `alice@n`, `claude#alice@n`, `eco:shop#alice@n`. */
const ACCOUNT = /^(?:eco:)?[^:/@\s]+@[^:/@\s]+$/u;

export interface HoldInput {
  place: ItemPlace;
  /** The entry kept for the item, whatever words it is about. */
  stored: RiskMarks | null;
  text: string;
  hash: string;
  /** What is in force for the item's home. */
  resolved: ResolvedRisk;
  /** Who wrote the words, when the caller knows it. */
  from?: string | null;
}

export interface HoldAnswer {
  /** The item is held from this reader, since then. */
  since: string | null;
  /**
   * The home's rule holds the item and no entry says so yet: it is to be marked at this point. Set for a
   * reader it is not held from too, because their read must not leave an entry with no hold.
   */
  arrived?: ArrivedAt;
  /** The home's rule is to hold, and the check that a model makes of these words has not answered. */
  waits?: true;
}

const FREE: HoldAnswer = { since: null };

/** The hold decision for one reader, for all the items of one answer: each home's approver is asked once. */
export class HoldRead {
  private readonly approvers = new Map<string, Promise<boolean>>();

  constructor(private readonly deps: Deps, private readonly reader: RiskReader) {}

  private approver(home: RiskHome, principal: string): Promise<boolean> {
    const key = `${homeKey(home)}\u0000${ownerGhiiOf(principal)}`;
    if (!this.approvers.has(key)) this.approvers.set(key, isApprover(this.deps, home, principal));
    return this.approvers.get(key)!;
  }

  /** Whether nothing of this home is ever held from the reader, the item's writer being `writer`. */
  async exempt(home: RiskHome, writer?: string): Promise<boolean> {
    if (this.reader.inPerson) return true;
    if (home.kind === 'person' && home.owner === this.reader.ownerGhii) return true;
    if (writer && ownerGhiiOf(writer) === this.reader.ownerGhii) return true;
    return this.approver(home, this.reader.principal);
  }

  /** The point an item with no entry came by, or null when the node itself wrote it. */
  private arrivedAt(subject: RiskSubject, from: string | null | undefined): ArrivedAt | null {
    const { nodeId } = this.deps.config;
    const who = from || ((subject.kind === 'memory' || subject.kind === 'file') && subject.owner) || '';
    if (!who) return { point: 'shared-write' };
    if (who === systemOwnerOf(nodeId)) return null;
    return ACCOUNT.test(who) && ownerGhiiOf(who).endsWith(`@${nodeId}`) ? { point: 'shared-write', writer: who } : { point: 'intake' };
  }

  async decide(input: HoldInput): Promise<HoldAnswer> {
    const { place, stored, text, hash, resolved: r } = input;
    if (this.reader.inPerson || place.subject.kind === 'external') return FREE;
    const held = async (since: string, writer?: string, more: Partial<HoldAnswer> = {}): Promise<HoldAnswer> =>
      ({ since: await this.exempt(place.home, writer) ? null : since, ...more });

    // An entry that a read or a request made of new words can carry the release of the earlier ones: it
    // decides nothing about these (risk-entry.ts releaseCovers), and the home's rule is asked.
    const decided = stored?.contentHash === hash && (stored.hold?.status !== 'released' || releaseCovers(stored, hash));
    if (stored && decided) return stored.hold?.status === 'held' ? held(stored.hold.since, stored.writtenBy) : FREE;
    if (place.version) return FREE;
    const waiting = contentRiskWaiting(place.subject);
    const wasHeld = stored?.hold?.status === 'held';
    let arrived = waiting ?? this.arrivedAt(place.subject, input.from);
    const holds = !!arrived && (arrived.point === 'intake' ? r.on_intake : r.on_shared_write) === 'hold' && r.kinds.length > 0;
    if (!arrived || (!holds && !wasHeld)) return FREE;

    const found = rulesFor(text, hash, r);
    const open = openMarks(found.marks, stored?.accepted);
    const marked = open.length > 0 || (!!found.more && stored?.accepted?.hash !== hash);
    // Nothing marked now, and no write waits: the words that were held are gone.
    if (!marked && !waiting) return FREE;
    if (!waiting && !input.from) arrived = await this.publisherOf(place.subject, arrived);
    // What an approver wrote is not held. An earlier hold on the item ends with it, unless a phrase it was
    // held for is still there (risk-intake.ts writtenOverHeld).
    if (arrived.writer && await this.approver(place.home, arrived.writer)) {
      if (wasHeld && hasPhraseOf(stored!, open)) return held(stored!.hold!.since, stored!.writtenBy, waiting ? {} : { arrived });
      return wasHeld && !waiting ? { since: null, arrived } : FREE;
    }
    // Held before its words changed, and the check of the new ones waits.
    if (waiting && wasHeld) return held(stored!.hold!.since, waiting.writer ?? stored!.writtenBy);
    // No write waits, and the entry has every phrase that is open: a hold stands. An entry that holds nothing
    // stands for the words it was decided on, and other words are decided by the home's rule below.
    if (stored && !waiting && !found.more && marksKnownTo(stored, open)) {
      if (wasHeld) return held(stored.hold!.since, stored.writtenBy);
      if (releaseCovers(stored, hash)) return FREE;
    }
    if (!holds) return FREE;
    if (marked) return held(new Date().toISOString(), arrived.writer, waiting ? {} : { arrived });
    return r.detect === 'rules+ai' && !(await this.exempt(place.home, arrived.writer)) ? { since: null, waits: true } : FREE;
  }

  /**
   * Who published a workspace document last, for one whose provenance names nobody: its published copy
   * stays with the account that published it first, and each version is kept by the one who published it.
   */
  private async publisherOf(subject: RiskSubject, arrived: ArrivedAt): Promise<ArrivedAt> {
    const at = subject.kind === 'memory' ? workspaceDocCopyOfKey(subject.key) : null;
    if (subject.kind !== 'memory' || at?.copy !== 'latest') return arrived;
    const prefix = `${subject.key.slice(0, -'latest'.length)}version.`;
    let newest: { n: number; owner: string } | null = null;
    for (const { key, ownerGaii } of await this.deps.storage.listMemoryKeysByPrefix(prefix)) {
      const n = Number(key.slice(prefix.length));
      if (Number.isInteger(n) && (!newest || n > newest.n)) newest = { n, owner: ownerGaii };
    }
    return newest ? this.arrivedAt(subject, newest.owner) ?? arrived : arrived;
  }
}
