/**
 * @file src/services/classification/regulated-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content reader's part of a regulated data domain (plan doc-mwnnp9xz9814, feature
 *   audit item 1.3): what a model outside this server gets of content whose register names a domain,
 *   by the domain's mode (data/compliance-domains.ts RegulatedAiMode; which content and which mode:
 *   compliance/regulated-ai.ts). reader.ts asks it after its own label decisions, for what those let
 *   through, so a refusal by the label is never turned into a pass here.
 *
 *   WHO IS OUTSIDE. In show() and leave(), an AI or anonymous reader that did not report a local model
 *   (external-ai.ts isOutside). In useForAi(), the model: anything but a `local:` model, whoever asked.
 *   A person on their own screen is never a model, so nothing here changes what a person reads.
 *
 *   PER MODE, for an outside model (block for every model):
 *     notify   passes, and a mark is written;
 *     protect  identifying details are replaced first (pseudonymise.ts) and the mark says
 *              how many of each kind; an AI call whose caller does not apply protect() (`redacts`) is
 *              refused, so no path sends it unprotected without saying so;
 *     drop     the same, with the details removed instead of replaced (Jouni, 2026-11-21);
 *     local    held back from an outside model;
 *     block    held back from every model.
 *   A person's 'ai-send' exception in force for the item (Data Wallet) opens protect and drop (the
 *   content goes with its details) and local, and its use is recorded. It does not open block: the attempt is written as
 *   an `exception` mark that says so (Jouni, 2026-11-21). It is the person's for their own AI: an
 *   anonymous reader is never opened by it, as the reader's label rule decides (coherence review C5).
 *
 *   A PATH THAT PASSES THE CONTENT AS IT IS (secaudit 2026-12, F-d7a78859b5; coherence review C4).
 *   leave() answers the caller's own items, and a show() caller that only asks yes or no and then
 *   serves the original rows or bytes says `whole`. On such a path nothing replaces or removes the
 *   details, so protect and drop content is held back from an outside AI reader like local, with a
 *   reason that names the exception; a notify item that leave() lets go is marked.
 *
 *   LONG LISTS. Marks of one scope, action and domain set past MARK_ROWS items are one audit row with
 *   their count, as the reader does for shown rows.
 * @structure RegulatedFact · RegulatedSource · setRegulatedSource() · REGULATED_LABEL · regulatedMarkPurpose() ·
 *   HELD · Covers · RegulatedRefusal · RegulatedUse · ShowPath · RegulatedGate · regulatedRefusalMessage() · regulatedGate()
 * @usage
 *   const gate = regulatedGate(deps, who, external);
 *   const out = await gate.show(items, targets, covers);       // HELD for what is held back
 *   const use = await gate.use(targets, { model, capability, redacts }, covers);
 * @version-history
 *   v1.6.0 — 2026-12-30 — An AI use says which items go only protected (protectsItem), and protect() takes the
 *     record a text was taken out of (security review portion 98).
 *   v1.5.0 — 2026-12-29 — ShowPath.asking: show() answers what is held back and writes no mark.
 *   v1.4.0 — 2026-12-28 — modelRule(): whether the modes in force depend on the model, for a call that says which
 *     models may answer it (ai-record/models-of-call.ts; security review portion 89).
 *   v1.3.0 — 2026-12-24 — RegulatedFact.unavailable: content waits for an outside model while the
 *     registers cannot be read on a node with a stricter mode, and the reason says to try again (security
 *     review portion 52, F-4cc63dfc0a).
 *   v1.2.0 — 2026-12-14 — leave() holds protect and drop content back from an outside AI reader unless
 *     the person's exception opens it, and marks a notify item it lets go (F-d7a78859b5); show() takes
 *     `whole` for a caller that serves the original, and holds protect and drop for it the same way
 *     (coherence review C4); a person's 'ai-send' exception no longer opens content to an anonymous
 *     reader (C5). One rule decides all three (heldWithout).
 *   v1.1.0 — 2026-11-21 — The drop mode: the details removed instead of replaced; an exception opens it.
 *   v1.0.0 — 2026-11-21 — Initial (plan doc-mwnnp9xz9814, feature audit item 1.3).
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { ReaderKind } from './reader-kind.js';
import type { ClassificationAuditReaderKind } from '../../storage/types/classification-audit.js';
import { ownerOfScope } from './policy.js';
import { isLocalModelRef, type ExternalAiCheck } from './external-ai.js';
import { activeExceptionsFor, recordExceptionUse, type ClassificationException } from './exceptions.js';
import { recordClassificationAudit } from './audit.js';
import { pseudonymKey } from '../security/pseudonym-key.js';
import { protectValue, type Protected } from './internal/pseudonymise.js';
import { logger } from '../../utils/logger.js';

/** What makes one piece of content regulated, and the mode that holds for it (compliance/regulated-ai.ts). */
export interface RegulatedFact {
  domains: string[];
  mode: 'notify' | 'protect' | 'drop' | 'local' | 'block';
  /** The registers that name its container. */
  registers: string[];
  /** The container a register named (its label address as targetId), the nearest first. */
  container: string;
  /**
   * The registers could not be read, so nothing says whether this content is regulated: `mode` is
   * `local` until they can be, and no exception opens it (compliance/regulated-ai.ts).
   */
  unavailable?: true;
}

/** Answers, for each target, what makes it regulated, or null. */
export type RegulatedSource = (deps: Deps, targets: ReadonlyArray<ContentLabelTarget | null>) => Promise<Array<RegulatedFact | null>>;

// process-local: the function that answers which content is regulated, set once at start by every process that serves reads.
let source: RegulatedSource | null = null;
// process-local: whether this process has said once that no source is set.
let saidMissing = false;

/**
 * Set where the regulated domains come from. The compliance family registers its index at start
 * (compliance/regulated-ai.ts registerRegulatedSource, called by server-bootstrap/process-buffers.ts),
 * so the classification family imports nothing of compliance.
 */
export function setRegulatedSource(fn: RegulatedSource | null): void {
  source = fn;
}

async function regulatedOf(deps: Deps, targets: ReadonlyArray<ContentLabelTarget | null>): Promise<Array<RegulatedFact | null>> {
  if (source) return source(deps, targets);
  if (!saidMissing) {
    saidMissing = true;
    logger.warn('classification: no source of regulated data domains is set in this process; their modes are not applied here');
  }
  return targets.map(() => null);
}

/** The label column of a mark: the domains, so the audit groups them apart from any label. */
export const REGULATED_LABEL = (f: Pick<RegulatedFact, 'domains'>): string => `domain:${f.domains.join('+')}`.slice(0, 120);

/** What a mark says: the domains and mode, then what happened. */
export function regulatedMarkPurpose(f: Pick<RegulatedFact, 'domains' | 'mode' | 'unavailable'>, what: string): string {
  return `regulated ${f.domains.join(', ')} (${f.unavailable ? 'the registers could not be read' : f.mode}): ${what}`.slice(0, 500);
}

/** Write one mark; `count` stands for that many items of one scope and mode. Buffered by audit.ts. */
function recordRegulatedMark(
  target: ContentLabelTarget, fact: Pick<RegulatedFact, 'domains' | 'mode' | 'unavailable'>, reader: { principal: string; kind: ClassificationAuditReaderKind },
  action: 'regulated' | 'refused' | 'exception', what: string, ownerGaii: string | null, count = 1,
): void {
  recordClassificationAudit({
    scope: target.scope, ownerGaii, kind: target.kind, key: target.key, label: REGULATED_LABEL(fact),
    reader: reader.principal || 'anonymous', readerKind: reader.kind, action, purpose: regulatedMarkPurpose(fact, what), count,
  });
}

/** What show() answers for an item held back. */
export const HELD = Symbol('regulated-held');

/** Whether a person's exception still covers the item at this index (reader.ts stillCovers). */
export type Covers = (e: ClassificationException, index: number) => boolean;

interface Deps {
  storage: Storage;
  config: Pick<AimeatConfig, 'nodeId' | 'classificationMode'> & { regulatedAiModes?: readonly string[] };
}

interface Who { kind: ReaderKind | 'system'; principal: string }

/** One item of an AI call this gate refused, and why in words. */
export interface RegulatedRefusal { target: ContentLabelTarget; fact: RegulatedFact; why: 'block' | 'local' | 'protect' | 'drop' | 'unavailable' }

/** What is said while the registers cannot be read. */
const UNAVAILABLE = 'The node could not read its registers of processing just now, so it cannot tell whether this content is in a regulated data domain, and it keeps it from an AI model outside this server. Try again in a moment, or use a local: model.';

/** Protect and drop change the content before it goes; the others pass it whole or hold it back. */
const changesContent = (f: Pick<RegulatedFact, 'mode'>): boolean => f.mode === 'protect' || f.mode === 'drop';
/** What a mark says was done to the details. */
const doneTo = (f: Pick<RegulatedFact, 'mode'>): string => (f.mode === 'drop' ? 'details removed' : 'protected');

export interface RegulatedUse {
  refused: RegulatedRefusal[];
  /** Write the marks and the exception uses of an accepted call. Call once, after every check passed. */
  accept(): void;
  /** True when some item goes only protected; protect() changes nothing otherwise. */
  protects: boolean;
  /** Whether this item goes only protected. */
  protectsItem(target: ContentLabelTarget): boolean;
  /**
   * The value of `target` as it may go to the model: protected under protect, unchanged otherwise.
   * `takenFrom`: the record a text was taken out of, whose names are protected in the text too.
   */
  protect<V>(target: ContentLabelTarget, value: V, takenFrom?: unknown): V;
}

/** What a show() caller says about its path. */
export interface ShowPath {
  /**
   * The caller serves the content as it is (a yes/no gate before the original rows or bytes), so it
   * cannot pass on what show() would protect: protect and drop content is held back like local.
   */
  whole?: boolean;
  /**
   * The caller only asks which items this reader may see and serves none of them (unread-delete.ts):
   * no audit row or mark is written, no exception counts as used, and no item is changed.
   */
  asking?: boolean;
}

export interface RegulatedGate {
  show<T>(items: readonly T[], targets: ReadonlyArray<ContentLabelTarget | null>, covers: Covers, opts?: ShowPath): Promise<Array<T | typeof HELD>>;
  /** Null when the model changes nothing here; `localOnly`: only a model on this server may have the content. */
  modelRule(targets: ReadonlyArray<ContentLabelTarget | null>, use: { redacts?: boolean }, covers: Covers): Promise<{ localOnly: boolean } | null>;
  use(targets: ReadonlyArray<ContentLabelTarget | null>, use: { capability: string; model?: string; redacts?: boolean }, covers: Covers): Promise<RegulatedUse>;
  /** leave(): for each target, the reason it stays behind, or null. */
  leave(targets: ReadonlyArray<ContentLabelTarget | null>, covers: Covers): Promise<Array<string | null>>;
}

/** What a refused AI call says: which items, which domain, and what the person can do. */
export function regulatedRefusalMessage(refused: readonly RegulatedRefusal[]): string {
  const domains = [...new Set(refused.flatMap(r => r.fact.domains))].join(', ');
  const keys = `${refused.slice(0, 5).map(r => r.target.key).join(', ')}${refused.length > 5 ? ', …' : ''}`;
  const why = new Set(refused.map(r => r.why));
  if (why.has('unavailable')) return `${UNAVAILABLE} Held back: ${keys}.`;
  return [
    `${refused.length} of the items for this AI call are in the regulated data domain ${domains}: ${keys}.`,
    ...(why.has('block') ? ['The setting of that domain keeps them from every AI model, and an exception does not open that. Leave them out.'] : []),
    ...(why.has('local') ? ['The setting of that domain lets only a model on this server (a local: model) read them. Leave them out, use a local: model, or ask the person who owns them for an exception in their Data Wallet.'] : []),
    ...(why.has('protect') ? ['The setting of that domain replaces identifying details before they go to a model outside this server, and this AI call cannot do that. Leave them out, use a local: model, or ask the person who owns them for an exception in their Data Wallet.'] : []),
    ...(why.has('drop') ? ['The setting of that domain removes identifying details before they go to a model outside this server, and this AI call cannot do that. Leave them out, use a local: model, or ask the person who owns them for an exception in their Data Wallet.'] : []),
  ].join(' ');
}

/** Marks of one group past this many items are one row with the count. */
const MARK_ROWS = 3;

const kindLabel = (who: Who): ClassificationAuditReaderKind => who.kind;

/**
 * The 'ai-send' exceptions in force for these targets, one read per scope, by index. A person's
 * exception lets THEIR AI send the item, so an anonymous reader is never opened by one, as the label
 * rule of the same reader decides (reader.ts; coherence review 2026-12, C5).
 */
async function aiSendExceptions(deps: Deps, who: Who, targets: ReadonlyArray<ContentLabelTarget | null>, wanted: readonly number[], covers: Covers): Promise<Map<number, ClassificationException>> {
  const out = new Map<number, ClassificationException>();
  if (who.kind === 'anonymous') return out;
  const byScope = new Map<string, number[]>();
  for (const i of wanted) {
    const t = targets[i];
    if (t) byScope.set(t.scope, [...(byScope.get(t.scope) ?? []), i]);
  }
  await Promise.all([...byScope].map(async ([scope, idx]) => {
    const found = await activeExceptionsFor(deps, scope, idx.map(i => targets[i]!));
    for (const i of idx) {
      const t = targets[i]!;
      const e = (found.get(`${t.kind}\u0000${t.key}`) ?? []).find(x => x.action === 'ai-send' && covers(x, i));
      if (e) out.set(i, e);
    }
  }));
  return out;
}

interface Mark { target: ContentLabelTarget; fact: RegulatedFact; action: 'regulated' | 'refused' | 'exception'; what: string }

/** Write marks, a long group of one scope, action and domains as one row with its count. */
function writeMarks(who: Who, marks: readonly Mark[]): void {
  const groups = new Map<string, Mark[]>();
  for (const m of marks) {
    const g = `${m.target.scope}\u0000${m.action}\u0000${m.fact.domains.join('+')}\u0000${m.fact.mode}`;
    groups.set(g, [...(groups.get(g) ?? []), m]);
  }
  const reader = { principal: who.principal, kind: kindLabel(who) };
  for (const list of groups.values()) {
    if (list.length <= MARK_ROWS) {
      for (const m of list) recordRegulatedMark(m.target, m.fact, reader, m.action, m.what, ownerOfScope(m.target.scope));
      continue;
    }
    const m = list[0]!;
    recordRegulatedMark({ ...m.target, key: '*:regulated' }, m.fact, reader, m.action, `${list.length} items: ${m.what}`, ownerOfScope(m.target.scope), list.length);
  }
}

/**
 * THE ONE RULE of what an AI reader's path holds back unless a person's 'ai-send' exception opens it:
 * block always (no exception opens it); local when the reader is outside; protect and drop when the
 * reader is outside and the path passes the content as it is (`whole`), because nothing on such a
 * path replaces or removes the details. show() passes `whole` from its caller; leave() is always
 * whole, since it answers the caller's own items (secaudit 2026-12, F-d7a78859b5; coherence review C4).
 * `asked` is what the exceptions are read for: everything but notify when outside, so an exception
 * also lets protect and drop content go with its details on a path that would protect it.
 */
const asked = (f: RegulatedFact | null, outside: boolean): boolean => !!f && !f.unavailable && (f.mode === 'block' || (outside && f.mode !== 'notify'));
const heldWithout = (f: RegulatedFact, outside: boolean, whole: boolean): boolean =>
  f.mode === 'block' || (outside && (f.mode === 'local' || (whole && changesContent(f))));

/** What a path that passes the content as it is says it could not do to protect or drop content. */
const cannotChange = (f: Pick<RegulatedFact, 'mode'>): string => (f.mode === 'drop' ? 'remove' : 'replace');

/** "email 2, phone 1", or "nothing to replace". */
const countsText = (c: Protected<unknown>['counts']): string => {
  const parts = Object.entries(c).map(([k, n]) => `${k} ${n}`);
  return parts.length ? parts.join(', ') : 'nothing to replace';
};

export function regulatedGate(deps: Deps, who: Who, external: ExternalAiCheck): RegulatedGate {
  const aiReader = who.kind === 'ai' || who.kind === 'anonymous';
  let key: Promise<Buffer> | null = null;
  const keyOf = () => (key ??= pseudonymKey(deps.storage, deps.config.nodeId));

  return {
    async show(items, targets, covers, opts) {
      const out: Array<(typeof items)[number] | typeof HELD> = [...items];
      if (!aiReader) return out;
      const facts = await regulatedOf(deps, targets);
      if (!facts.some(Boolean)) return out;
      const outside = await external.isOutside();
      const whole = !!opts?.whole;
      const ask = facts.map((f, i) => (asked(f, outside) ? i : -1)).filter(i => i >= 0);
      const excepted = ask.length ? await aiSendExceptions(deps, who, targets, ask, covers) : new Map<number, ClassificationException>();
      const marks: Mark[] = [];
      for (let i = 0; i < items.length; i++) {
        const f = facts[i];
        const t = targets[i];
        if (!f || !t) continue;
        const e = excepted.get(i);
        if (opts?.asking) {
          if (f.mode === 'block' || (!e && heldWithout(f, outside, whole))) out[i] = HELD;
          continue;
        }
        if (f.mode === 'block') {
          out[i] = HELD;
          marks.push(e
            ? { target: t, fact: f, action: 'exception', what: `held back from an AI reader; exception ${e.id} is in force and does not open this mode, so the attempt is marked as exceptional` }
            : { target: t, fact: f, action: 'refused', what: 'held back from an AI reader' });
          continue;
        }
        if (!outside) continue;
        if (f.mode === 'notify') { marks.push({ target: t, fact: f, action: 'regulated', what: 'shown to an AI reader outside this server' }); continue; }
        if (e) {
          recordExceptionUse(e, who.principal || 'anonymous', kindLabel(who), 'ai:shown');
          marks.push({ target: t, fact: f, action: 'regulated', what: `shown ${changesContent(f) ? 'with its identifying details ' : ''}to an AI reader outside this server by exception ${e.id}` });
          continue;
        }
        if (heldWithout(f, outside, whole)) {
          out[i] = HELD;
          marks.push({ target: t, fact: f, action: 'refused', what: f.mode === 'local'
            ? 'held back from an AI reader outside this server'
            : `held back from an AI reader outside this server: this path passes the content as it is, so it cannot ${cannotChange(f)} the identifying details` });
          continue;
        }
        const p = protectValue(items[i], await keyOf(), f.container, { drop: f.mode === 'drop' });
        out[i] = p.value;
        marks.push({ target: t, fact: f, action: 'regulated', what: `shown to an AI reader outside this server, ${doneTo(f)}: ${countsText(p.counts)}` });
      }
      writeMarks(who, marks);
      return out;
    },

    async modelRule(targets, use, covers) {
      const facts = await regulatedOf(deps, targets);
      const depends = facts.map((f, i) => (f && f.mode !== 'block' && f.mode !== 'notify' ? i : -1)).filter(i => i >= 0);
      if (!depends.length) return null;
      const excepted = await aiSendExceptions(deps, who, targets, depends.filter(i => !facts[i]!.unavailable), covers);
      const open = depends.filter(i => !excepted.has(i));
      return open.length ? { localOnly: open.some(i => facts[i]!.mode === 'local' || !use.redacts) } : null;
    },

    async use(targets, use, covers) {
      const facts = await regulatedOf(deps, targets);
      const none: RegulatedUse = { refused: [], accept: () => {}, protects: false, protectsItem: () => false, protect: (_t, v) => v };
      if (!facts.some(Boolean)) return none;
      const outside = !isLocalModelRef(use.model);
      const model = use.model ? `the model ${use.model}` : 'a model outside this server';
      const ask = facts.map((f, i) => (asked(f, outside) ? i : -1)).filter(i => i >= 0);
      const excepted = ask.length ? await aiSendExceptions(deps, who, targets, ask, covers) : new Map<number, ClassificationException>();
      const refused: RegulatedRefusal[] = [];
      const marks: Mark[] = [];
      /** The marks of what this call held back, written whether or not the caller goes on. */
      const held: Mark[] = [];
      const uses: ClassificationException[] = [];
      const protectAt = new Map<string, RegulatedFact>();
      for (let i = 0; i < targets.length; i++) {
        const f = facts[i];
        const t = targets[i];
        if (!f || !t) continue;
        const e = excepted.get(i);
        if (f.mode === 'block') {
          refused.push({ target: t, fact: f, why: 'block' });
          held.push(e
            ? { target: t, fact: f, action: 'exception', what: `refused for ${model}; exception ${e.id} is in force and does not open this mode, so the attempt is marked as exceptional` }
            : { target: t, fact: f, action: 'refused', what: `refused for ${model} (${use.capability})` });
          continue;
        }
        if (!outside) continue;
        if (f.mode === 'notify') { marks.push({ target: t, fact: f, action: 'regulated', what: `sent to ${model} (${use.capability})` }); continue; }
        if (e) {
          uses.push(e);
          marks.push({ target: t, fact: f, action: 'regulated', what: `sent ${changesContent(f) ? 'with its identifying details ' : ''}to ${model} (${use.capability}) by exception ${e.id}` });
          continue;
        }
        if (f.mode === 'local' || !use.redacts) {
          refused.push({ target: t, fact: f, why: f.unavailable ? 'unavailable' : f.mode === 'local' ? 'local' : f.mode === 'drop' ? 'drop' : 'protect' });
          held.push({ target: t, fact: f, action: 'refused', what: f.mode === 'local'
            ? `refused for ${model} (${use.capability})`
            : `refused for ${model} (${use.capability}): this AI call cannot ${f.mode === 'drop' ? 'remove' : 'replace'} identifying details first` });
          continue;
        }
        protectAt.set(`${t.scope}\u0000${t.kind}\u0000${t.key}`, f);
      }
      // What was held back is written now, whether or not the caller goes on; the marks of what goes,
      // only when the call is accepted.
      writeMarks(who, held);
      const k = protectAt.size ? await keyOf() : null;
      return {
        refused,
        protects: protectAt.size > 0,
        accept() {
          for (const e of uses) recordExceptionUse(e, who.principal || 'anonymous', kindLabel(who), `ai:${use.capability}`);
          writeMarks(who, marks);
        },
        protectsItem: target => protectAt.has(`${target.scope}\u0000${target.kind}\u0000${target.key}`),
        protect(target, value, takenFrom) {
          const f = protectAt.get(`${target.scope}\u0000${target.kind}\u0000${target.key}`);
          if (!f || !k) return value;
          const p = protectValue(value, k, f.container, { drop: f.mode === 'drop', takenFrom });
          writeMarks(who, [{ target, fact: f, action: 'regulated', what: `sent to ${model} (${use.capability}), ${doneTo(f)}: ${countsText(p.counts)}` }]);
          return p.value;
        },
      };
    },

    async leave(targets, covers) {
      const out: Array<string | null> = targets.map(() => null);
      if (!aiReader) return out;
      const facts = await regulatedOf(deps, targets);
      if (!facts.some(Boolean)) return out;
      const outside = await external.isOutside();
      // leave() answers the caller's own items, so the content goes as it is: protect and drop are
      // held like local (heldWithout, whole), and a notify item that goes is marked.
      const held = facts.map((f, i) => (f && heldWithout(f, outside, true) ? i : -1)).filter(i => i >= 0);
      const marks: Mark[] = [];
      facts.forEach((f, i) => {
        if (f && outside && f.mode === 'notify') marks.push({ target: targets[i]!, fact: f, action: 'regulated', what: 'sent out by an AI reader outside this server' });
      });
      const ask = held.filter(i => !facts[i]!.unavailable);
      const excepted = ask.length ? await aiSendExceptions(deps, who, targets, ask, covers) : new Map<number, ClassificationException>();
      for (const i of held) {
        const f = facts[i]!;
        const t = targets[i]!;
        const e = excepted.get(i);
        if (f.mode !== 'block' && e) {
          recordExceptionUse(e, who.principal || 'anonymous', kindLabel(who), 'ai:leave');
          marks.push({ target: t, fact: f, action: 'regulated', what: `sent out ${changesContent(f) ? 'with its identifying details ' : ''}by an AI reader outside this server by exception ${e.id}` });
          continue;
        }
        out[i] = f.unavailable ? UNAVAILABLE : f.mode === 'block'
          ? `in the regulated data domain ${f.domains.join(', ')}, which no AI model may read here. An exception does not open this.`
          : f.mode === 'local'
            ? `in the regulated data domain ${f.domains.join(', ')}, which only a model on this server may read. The person can make an exception with a written reason in their Data Wallet.`
            : `in the regulated data domain ${f.domains.join(', ')}, whose identifying details are ${f.mode === 'drop' ? 'removed' : 'replaced'} before they reach a model outside this server, and this path sends the content as it is. The person can make an exception with a written reason in their Data Wallet.`;
        marks.push(f.mode === 'block' && e
          ? { target: t, fact: f, action: 'exception', what: `kept from leaving with an AI reader; exception ${e.id} is in force and does not open this mode, so the attempt is marked as exceptional` }
          : { target: t, fact: f, action: 'refused', what: 'kept from leaving with an AI reader' });
      }
      writeMarks(who, marks);
      return out;
    },
  };
}
