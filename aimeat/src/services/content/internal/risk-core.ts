/**
 * @file src/services/content/internal/risk-core.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `risk` stage on one text: the rules in force for the item's home, the marks (rules,
 *   and a model when detect is rules+ai), what the point's behaviour then does, and the notice to the
 *   owner. Every point calls this: the intake and shared-write hooks (risk-intake.ts), the pipeline's
 *   `risk` stage on request (pipeline.ts), and the read helper for the rules on a read (risk-read.ts).
 *
 *   NOTHING IS CHANGED. The text is read and the marks are written beside it (risk-store.ts). A hold
 *   is a flag on the marks that the read helper obeys; the content stays where it is, as it is.
 *
 *   BEHAVIOUR. mark keeps the marks; mark+warn also tells the owner (the person, or the workspace's
 *   creator and the organism's admins); hold also flags outside content that is marked as held and tells
 *   the approvers. A hold on a write whose writer is an approver acts as mark+warn: an approver does not
 *   wait for themselves. A hold that was released for the same hash stays released.
 *
 *   NOTICES. Once per item and hash, and at most NOTICE_LIMIT per recipient per hour in this process;
 *   past that the recipient gets one notice saying more were marked, so a flood of marked writes cannot
 *   flood a person's notices. A read records what it found and tells nobody: the reading AI tells its
 *   own person.
 *
 *   ACCEPTED. A person's acceptance (risk-hold.ts acceptRiskFor) names the fingerprints of the phrases
 *   they accepted. It is kept when the item is marked again after an edit, and only the marks it does not
 *   name (openMarks) can hold the item or send a notice.
 * @structure layersFor · resolveForHome · approversOf · isApprover · payerNow · emitRiskChange ·
 *   behaviourAt · placeOf · markText (hashText, openMarks and marksKnownTo from risk-entry.ts)
 * @usage const marks = await markText(deps, { subject, text, point: 'intake', writer });
 * @version-history
 *   2026-12-30 — A check somebody asks for again is paid by the one who asks (askedAgainBy), and one that could
 *     not ask the model keeps what a model found in the same words before.
 *   2026-12-28 — The model check asks the permission to use AI and the regulated domains with the classification
 *     off too, and is held to the models they allow (security review portion 89).
 *   2026-12-23 — A read or a request that marks new words does not give them the release of the earlier ones
 *     (risk-entry.ts releaseCovers; security review portion 41).
 *   2026-12-23 — A check that finds nothing removes the entry of its own record only (risk-holder.ts;
 *     security review portion 41).
 *   2026-12-23 — A write that adds words an older entry did not read is checked as new words (risk-entry.ts
 *     `written`; security review portion 41).
 *   2026-12-23 — markText asks risk-entry.ts which words the kept entry is about; hashText, openMarks and
 *     marksKnownTo moved there (security review portion 41).
 *   v1.3.0 — 2026-12-23 — Security review portion 41: an entry says when a part was not read or a phrase
 *     got no mark; the model is asked under the label of every kind of item, and paid by the person who
 *     chose it only while they run the place; a removed workspace creator decides nothing; a new hold on
 *     words that had marks tells the approvers.
 *   2026-12-22 — No marks and no notice for a person whose account is erased while the model reads
 *     (ai/account-watch.ts; security review portion 31).
 *   2026-12-17 — New marked words at a shared write are signalled to the usage watch, once per write
 *     with the strongest kind (services/usage-watch/watch.ts; kind 8).
 *   v1.2.1 — 2026-11-22 — A read never overwrites a kept entry of the same words (a read queued before the
 *     shared-write point ran replaced its writer and point, seen as a flaky e2e-content-risk on
 *     Postgres); a re-mark of the same words keeps the entry's writer.
 *   v1.2.0 — 2026-11-22 — emitRiskChange: a kept mark sends the live change `contentclass` to the people
 *     who decide it, so the Data Wallet's marked-content section reads again; placeOf is exported; the
 *     notice links to that section (#dw-risk).
 *   v1.1.0 — 2026-11-21 — openMarks; markText keeps an item's acceptance across edits, holds and notifies
 *     only for marks nobody accepted, and sends no notice from a read
 *     (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { ownerGhiiOf, localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { notify } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { systemReader } from '../../classification/reader.js';
import { ClassificationError } from '../../classification/labels.js';
import { findWorkspaceRegistration } from '../../place/meta-read.js';
import { isOrgManager } from '../../place/access.js';
import { isTextFile } from '../../content-risk/risk-text.js';
import { entryFor, hashText, marksKnownTo, openMarks, releaseCovers } from '../../content-record/risk-entry.js';
import { labelAddressOf } from './risk-label.js';
import { readSettings } from './settings.js';
import { systemOwnerOf } from '../../place/shared-profile-key.js';
import { resolveRisk, lenientRiskLayer, type LayerIn } from './risk-settings.js';
import { detectRiskRules } from '../../content-record/risk-rules.js';
import { detectRiskModel, RISK_MODEL_CALL } from './risk-model.js';
import { modelsOfAiCall } from '../../ai/call-models.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { homeOf, getRiskMarks, putRiskMarks, subjectIdOf, type RiskHome, type RiskSubject } from '../../content-record/risk-store.js';
import type { ResolvedRisk, RiskBehaviour, RiskHold, RiskMarks, RiskPoint } from '../../content-risk/risk-types.js';
import { watchSignal } from '../../usage-watch/watch.js';
import { watchAccount } from '../../ai/account-watch.js';

type Deps = { storage: Storage; config: AimeatConfig };

export { hashText, openMarks, marksKnownTo };

/**
 * The organism's and the workspace's layers: the `risk` field of the records shared-profile-settings.ts
 * writes (read here directly, because that file imports pipeline.ts, which imports this one).
 */
async function sharedRiskLayers(deps: Deps, org: string, ws: string): Promise<{ organism: LayerIn['layer']; workspace: LayerIn['layer'] }> {
  const owner = systemOwnerOf(deps.config.nodeId);
  const [o, w] = await Promise.all([
    deps.storage.getMemory(owner, `organism.${org}.meta.contentclass`),
    deps.storage.getMemory(owner, `organism.${org}.w.${ws}.meta.contentclass`),
  ]);
  const layerOf = (v: unknown) => (v && typeof v === 'object' && (v as { v?: unknown }).v === 1 ? lenientRiskLayer((v as { risk?: unknown }).risk) : null);
  return { organism: layerOf(o?.value), workspace: layerOf(w?.value) };
}

/**
 * The layers for an item's home, in order; with `readerOwner` (a person other than the home's owner
 * whose AI reads), that person's layer last, for on_read alone.
 */
export async function layersFor(deps: Deps, home: RiskHome, readerOwner?: string): Promise<LayerIn[]> {
  const layers: LayerIn[] = [];
  if (home.kind === 'person') {
    layers.push({ level: 'person', layer: (await readSettings(deps.storage, home.owner)).risk ?? null });
  } else {
    const { organism, workspace } = await sharedRiskLayers(deps, home.org, home.ws);
    layers.push({ level: 'organism', layer: organism }, { level: 'workspace', layer: workspace });
  }
  if (readerOwner && !(home.kind === 'person' && home.owner === readerOwner)) {
    layers.push({ level: 'person', layer: (await readSettings(deps.storage, readerOwner)).risk ?? null, readOnly: true });
  }
  return layers;
}

/** What is in force for an item of this home (and, on a read, for this reader's AIs). */
export async function resolveForHome(deps: Deps, home: RiskHome, readerOwner?: string): Promise<ResolvedRisk> {
  if (deps.config.contentRiskMode === 'off') return resolveRisk(deps.config, [], { homeOwner: null });
  return resolveRisk(deps.config, await layersFor(deps, home, readerOwner), { homeOwner: home.kind === 'person' ? home.owner : null });
}

/** Who releases a held item: the person, or the workspace's creator and the organism's creators and admins. */
export async function approversOf(deps: Deps, home: RiskHome): Promise<string[]> {
  if (home.kind === 'person') return [home.owner];
  const out = new Set<string>();
  const reg = await findWorkspaceRegistration(deps.storage, home.org, home.ws, { nodeId: deps.config.nodeId });
  const creator = reg?.creator ? `${reg.creator}@${deps.config.nodeId}` : null;
  for (const m of await deps.storage.listMembers(home.org, { status: 'active' })) {
    const who = m.ghii.includes('@') ? ownerGhiiOf(m.ghii) : `${m.ghii}@${deps.config.nodeId}`;
    if (m.role === 'creator' || m.role === 'admin' || who === creator) out.add(who);
  }
  return [...out];
}

/** Whether this principal (or the person behind it) releases items of this home. */
export async function isApprover(deps: Deps, home: RiskHome, principal: string): Promise<boolean> {
  const owner = ownerGhiiOf(principal);
  if (home.kind === 'person') return owner === home.owner;
  const m = await deps.storage.getMembership(home.org, localAccountName(owner));
  // The workspace's creator decides while a member of its organism: a person who was removed from it
  // reads the workspace no more (services/access-guard.ts), and releases nothing of it either.
  if (!m || m.status !== 'active') return false;
  if (m.role === 'creator' || m.role === 'admin') return true;
  const reg = await findWorkspaceRegistration(deps.storage, home.org, home.ws, { nodeId: deps.config.nodeId });
  return !!reg?.creator && `${reg.creator}@${deps.config.nodeId}` === owner;
}

/**
 * Who pays for the model's part of a check now, or why nobody does. The payer of a shared place is the
 * person who chose rules+ai there, and counts only while they may still make that choice: a person who
 * lost their role would else keep getting the place's words at their own AI provider, and pay for them.
 */
export async function payerNow(deps: Deps, home: RiskHome, r: ResolvedRisk): Promise<{ payer: string } | { skipped: string; gone?: true }> {
  if (!r.aiPayer) return { skipped: 'Nobody chose to pay for the model at the layer rules+ai came from.' };
  if (home.kind === 'person') return { payer: r.aiPayer };
  const may = r.from.detect === 'workspace'
    ? await isApprover(deps, home, r.aiPayer)
    : await isOrgManager(deps.storage, home.org, localAccountName(r.aiPayer));
  if (may) return { payer: r.aiPayer };
  return { gone: true, skipped: 'The person who chose rules and an AI model here no longer runs this place, so only the rules looked. Someone who runs it now can choose rules+ai again in its content risk settings, on their own AI allowance.' };
}

/**
 * The live change for the pages of the people who decide a home's items (the Data Wallet's marked
 * content reads again on `contentclass`): the person, or the workspace's creator and admins.
 */
export async function emitRiskChange(deps: Deps, home: RiskHome): Promise<void> {
  if (home.kind === 'person') { emitChange('contentclass', home.owner); return; }
  for (const who of await approversOf(deps, home)) emitChange('contentclass', who);
}

/** The behaviour of a point. A request marks; a read is decided by the read helper. */
export function behaviourAt(r: ResolvedRisk, point: RiskPoint): RiskBehaviour {
  return point === 'intake' ? r.on_intake : point === 'shared-write' ? r.on_shared_write : point === 'read' ? r.on_read : 'mark';
}

const NOTICE_LIMIT = 20;
const HOUR = 3_600_000;
// process-local: each process counts its own notices per recipient, so N active processes allow N times the hourly limit; one active process plus a standby keeps it.
const noticeWindow = new Map<string, { since: number; sent: number; over: boolean }>();

/** Whether one more notice may go to this recipient now; the first one past the limit says so. */
function mayNotify(recipient: string): 'yes' | 'over' | 'no' {
  const now = Date.now();
  if (noticeWindow.size > 10_000) noticeWindow.clear();
  const w = noticeWindow.get(recipient);
  if (!w || now - w.since > HOUR) { noticeWindow.set(recipient, { since: now, sent: 1, over: false }); return 'yes'; }
  if (w.sent < NOTICE_LIMIT) { w.sent += 1; return 'yes'; }
  if (!w.over) { w.over = true; return 'over'; }
  return 'no';
}

/** Where a person finds the item, in words, for the notice and the decider's list (risk-hold.ts). */
export function placeOf(subject: RiskSubject): string {
  switch (subject.kind) {
    case 'memory': return subject.key;
    case 'file': return subject.key;
    case 'comment': return `a comment in workspace ${subject.ws}`;
    case 'row': return `a row of ${subject.space} in workspace ${subject.ws}`;
    case 'dm': return 'a message to you';
    case 'board': return `a post on board ${subject.boardId}`;
    case 'agent-message': return `a message to your agent ${subject.agent}`;
    case 'external': return 'content read from a connected service';
  }
}

async function tell(deps: Deps, recipients: string[], subject: RiskSubject, marks: RiskMarks, held: boolean): Promise<void> {
  const place = placeOf(subject);
  const kinds = [...new Set(marks.marks.map((m) => m.kind))].join(', ');
  for (const r of recipients) {
    const may = mayNotify(r);
    if (may === 'no') continue;
    const over = may === 'over';
    const key = over ? 'content_risk_many' : held ? 'content_risk_held' : 'content_risk_marked';
    const vars = { place, kinds, count: String(marks.marks.length), subject: subjectIdOf(subject) };
    const title = over ? 'More content was marked for possible risks'
      : held ? `Marked content waits for you: ${place}` : `Content marked for possible risks: ${place}`;
    // The English fallback of the locale's notiftext.content_risk_* (en.json says the same words).
    const body = over ? 'More items were marked in the last hour than this list shows. Ask your AI which items wait for you.'
      : held ? `It has ${marks.marks.length} mark(s): ${kinds}. Other people's AIs get the marks but not the content until you release it. Nothing was changed. When you have looked at it, ask your AI to release it.`
        : `It has ${marks.marks.length} mark(s): ${kinds}. Nothing was changed. An AI that reads it gets the marks and a warning. If the text is meant to be so (for example exercise material for an AI), tell your AI it is fine, and it accepts it.`;
    await notify(deps.storage, r, { type: key, title, body, link: '/v1/profile?tab=dataWallet#dw-risk', i18n: { key, vars } })
      .catch((err: unknown) => logger.warn('contentrisk: a notice was not sent', { recipient: r, error: String(err) }));
  }
}

const DAY = 24 * HOUR;
// process-local: when this process last told a workspace's managers that its model check has no payer; a second process may tell them once more.
const payerNotice = new Map<string, number>();

/** Tell the people who run a workspace, at most once a day, that its model check needs a new person to choose it. */
async function tellPayerGone(deps: Deps, home: Extract<RiskHome, { kind: 'workspace' }>): Promise<void> {
  const id = `${home.org}/${home.ws}`;
  const now = Date.now();
  if (now - (payerNotice.get(id) ?? 0) < DAY) return;
  if (payerNotice.size > 10_000) payerNotice.clear();
  payerNotice.set(id, now);
  const reg = await findWorkspaceRegistration(deps.storage, home.org, home.ws, { nodeId: deps.config.nodeId });
  const vars = { ws: reg?.entry.name || home.ws };
  for (const r of await approversOf(deps, home)) {
    // The English fallback of the locale's notiftext.content_risk_payer (en.json says the same words).
    await notify(deps.storage, r, {
      type: 'content_risk_payer', title: `The AI model no longer checks content in workspace ${vars.ws}`,
      body: 'The person who chose the AI check no longer runs this workspace. Content there is now checked with rules only. To use the AI model again, ask your AI to choose rules and AI in the workspace\'s content risk settings. The check then uses your AI allowance.',
      link: '/v1/profile?tab=dataWallet#dw-risk', i18n: { key: 'content_risk_payer', vars },
    }).catch((err: unknown) => logger.warn('contentrisk: a notice was not sent', { recipient: r, error: String(err) }));
  }
}

export interface MarkInput {
  subject: RiskSubject;
  text: string;
  /** The hash the marks belong to; absent: the hash of the text. */
  hash?: string;
  point: RiskPoint;
  /** Who wrote the content, for a shared write. */
  writer?: string;
  /** For a facts entry written for marks alone. */
  measure?: { mimeType: string; size: number };
  /** The rules in force, when the caller already resolved them. */
  resolved?: ResolvedRisk;
  /** When the content itself expires (a board post). */
  expiresAt?: string;
  /**
   * The person (GHII) who asked for the same words to be checked again: the model's part of that check is
   * paid from their AI allowance, not by the person who chose rules+ai for the place.
   */
  askedAgainBy?: string;
  /** Told once a rules+ai check has asked its model, or not: why not, or undefined when the model read the words. */
  onModel?: (skipped: string | undefined) => void;
}

/**
 * Whether a model may read this item: its label, the permission to use AI on the organism's material and the
 * regulated data domains, of which the last two hold with the classification off too. `models`: the models
 * of the check, held to what the item allows.
 */
async function modelMayRead(deps: Deps, subject: RiskSubject, payer: string, models: ModelsOfCall): Promise<string | null> {
  const at = await labelAddressOf(deps, subject);
  // With the classification off no item has a label, so an address that cannot be found decides nothing.
  if (!at.target) return 'none' in at || deps.config.classificationMode === 'off' ? null : 'The item\'s sensitivity label could not be found, so no model was asked.';
  try {
    await systemReader(deps, payer).useForAi([at.target], { capability: 'contentrisk', models });
    return null;
  } catch (err) {
    if (err instanceof ClassificationError) return `${err.code}: ${err.message}`;
    throw err;
  }
}

/**
 * Mark one text at a point: find the marks, keep them beside the item, and do what the point's
 * behaviour says. Answers the marks kept, or null when the point is off or nothing was found (and
 * removes earlier marks of the item then, since they no longer describe it).
 */
export async function markText(deps: Deps, input: MarkInput): Promise<RiskMarks | null> {
  if (deps.config.contentRiskMode === 'off') return null;
  const home = homeOf(input.subject);
  const account = home.kind === 'person' ? watchAccount(deps.storage, home.owner) : null;
  const r = input.resolved ?? await resolveForHome(deps, home);
  const behaviour = behaviourAt(r, input.point);
  if (behaviour === 'off' || !r.kinds.length) return null;
  const hash = input.hash ?? hashText(input.text);
  // A read keeps marks only for words nothing marked yet: a read queued before the intake or
  // shared-write point ran must not overwrite that point's entry (its writer, its point, its hold).
  if (input.point === 'read') {
    const kept = await entryFor(deps, input.subject, await getRiskMarks(deps, input.subject), { text: input.text, hash }, r.kinds);
    if (kept && kept.contentHash === hash) return kept;
  }
  const found = detectRiskRules(input.text, r.kinds);
  const marks = [...found.marks];
  let model: string | undefined;
  let modelSkipped: string | undefined;
  if (r.detect === 'rules+ai') {
    const pays = input.askedAgainBy ? { payer: input.askedAgainBy } : await payerNow(deps, home, r);
    if ('skipped' in pays) {
      modelSkipped = pays.skipped;
      if (pays.gone && home.kind === 'workspace') await tellPayerGone(deps, home);
    } else {
      const models = modelsOfAiCall(deps.storage, deps.config, pays.payer, RISK_MODEL_CALL);
      modelSkipped = (await modelMayRead(deps, input.subject, pays.payer, models)) ?? undefined;
      if (!modelSkipped) {
        try {
          const m = await detectRiskModel(deps, pays.payer, input.text, r.kinds, models);
          model = m.model || undefined;
          for (const mm of m.marks) if (!marks.some((x) => x.kind === mm.kind && x.start === mm.start && x.end === mm.end)) marks.push(mm);
        } catch (err) {
          const e = err as { code?: unknown; message?: unknown };
          modelSkipped = `${e.code ? `${String(e.code)}: ` : ''}${String(e.message ?? err)}`.slice(0, 300);
        }
      }
    }
    input.onModel?.(modelSkipped);
  }
  // The marks are kept in the person's own facts: nothing is written for an account erased meanwhile.
  await account?.mustBeThere();
  marks.sort((a, b) => a.start - b.start || a.end - b.end);
  const stored = await getRiskMarks(deps, input.subject);
  // What is kept about this item: not what was kept about another one that had its key (risk-entry.ts).
  const written = input.point === 'intake' || input.point === 'shared-write';
  const before = await entryFor(deps, input.subject, stored, { text: input.text, hash }, r.kinds, { written });
  // The one who asked again could not pay for the model (no allowance, an item their AI may not read): what
  // a model found in the same words before stays, so asking again never takes a mark away.
  if (input.askedAgainBy && modelSkipped && before?.contentHash === hash) {
    marks.push(...before.marks.filter((m) => m.by === 'model' && !marks.some((x) => x.kind === m.kind && x.start === m.start && x.end === m.end)));
    marks.sort((a, b) => a.start - b.start || a.end - b.end);
  }
  // An acceptance names phrases, not a hash: it stays with the item across edits (openMarks).
  const accepted = before?.accepted;
  const now = new Date().toISOString();
  const partial = !!found.truncatedAt || !!found.more;
  // The words of a file that is not text were read, and nothing was found: kept in a place that holds
  // marked content, where a reader is otherwise told that nobody read them (risk-read.ts).
  const readForHold = input.subject.kind === 'file' && !!input.measure && !isTextFile(input.measure.mimeType) && !!input.text.trim() && behaviour === 'hold';
  if (!marks.length && !partial && !readForHold) {
    // The same words, held for a phrase that this check did not find (an AI model found it, and was not
    // asked or did not answer now): only a person's decision or other words end a hold.
    if (before?.contentHash === hash && before.hold?.status === 'held') return before;
    if (accepted) await putRiskMarks(deps, input.subject, { v: 1, contentHash: hash, detect: r.detect, point: input.point, at: now, marks: [], kinds: r.kinds, scan: 2, accepted });
    else if (stored) await putRiskMarks(deps, input.subject, null);
    return null;
  }
  const open = openMarks(marks, accepted);
  const sameContent = before?.contentHash === hash;
  // A read or a request of words that no write announced: the entry's hold stays while every open mark is
  // one it had (marksKnownTo). A release stays for the words it was made on (releaseCovers): an entry of
  // other words names those, and a write or an arrival of these words is held by its own rule.
  const sameItem = sameContent || (!!before && !found.more && marksKnownTo(before, open) && (input.point === 'read' || input.point === 'request'));
  // Content from outside has no writer here: it is never an approver's own write.
  const writerIsApprover = input.writer ? await isApprover(deps, home, input.writer) : false;
  // A text with more phrases than fit is open even when each phrase that did fit is accepted.
  const unnamed = !!found.more && accepted?.hash !== hash;
  const holdNow = (open.length > 0 || unnamed) && behaviour === 'hold' && (input.point === 'intake' || input.point === 'shared-write') && !writerIsApprover;
  const decided = sameItem ? before?.hold : undefined;
  const hold: RiskHold | undefined = decided && (decided.status === 'held' || releaseCovers(before!, hash)) ? decided
    : holdNow ? { status: 'held', since: now }
      : decided ? { ...decided, forHash: decided.forHash ?? before!.contentHash } : undefined;
  const kept: RiskMarks = {
    v: 1, contentHash: hash, detect: r.detect, point: input.point, at: now, marks, kinds: r.kinds, scan: 2,
    ...(found.truncatedAt ? { truncatedAt: found.truncatedAt } : {}), ...(found.more ? { more: true as const } : {}),
    ...(model ? { model } : {}), ...(modelSkipped ? { modelSkipped } : {}),
    ...(hold ? { hold } : {}), ...(accepted ? { accepted } : {}),
    // The writer of the same words stays named when a later point (a request) marks them again.
    ...(input.writer ? { writtenBy: input.writer } : sameItem && before?.writtenBy ? { writtenBy: before.writtenBy } : {}),
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
  };
  await putRiskMarks(deps, input.subject, kept, input.measure);
  // New words someone wrote into another person's or a shared place that try to steer an AI: the
  // usage watch counts them per writer (kind 8 of the brief). Once per write, with the strongest kind.
  // An entry with no writer was made by a read or a request before this write was reached: not counted yet.
  if (input.writer && !(sameContent && before?.writtenBy) && open.length > 0 && input.point === 'shared-write') {
    const order = ['ai-instruction', 'false-role', 'exfil-link', 'hidden-text'];
    const kind = order.find(k => open.some(m => m.kind === k)) ?? open[0].kind;
    watchSignal({
      name: 'content_risk_mark', actor: input.writer, code: kind, entry: 'shared-write',
      target: home.kind === 'person' ? `person:${home.owner}` : `workspace:${home.org}/${home.ws}`,
    });
  }
  await emitRiskChange(deps, home).catch((e: unknown) => logger.warn('contentrisk: the live change was not sent', { error: String((e as Error)?.message ?? e) }));
  // The people who decide hear of new words, and of a new hold on words that a read or a request marked first.
  const newHold = hold?.status === 'held' && hold !== decided;
  const told = sameContent && (before?.marks.length ?? 0) > 0 && !newHold;
  // A read does not notify: the reading AI tells its own person (risk-read.ts contentRiskWarning).
  if (!told && (open.length > 0 || newHold) && input.point !== 'read' && (behaviour === 'mark+warn' || behaviour === 'hold')) {
    const held = kept.hold?.status === 'held';
    await tell(deps, held ? await approversOf(deps, home) : home.kind === 'person' ? [home.owner] : await approversOf(deps, home), input.subject, kept, held);
  }
  return kept;
}
