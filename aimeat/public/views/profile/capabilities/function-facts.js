/**
 * @file public/views/profile/capabilities/function-facts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The facts an opened AI function shows on the Capabilities page, beside the facts every
 *   capability has (rows.js): how open it is, who pays and how many runs one person gets, where the data
 *   goes (what a closed function always tells), in whose name it runs, and, to its owner, who it is
 *   shared with and where it is used only. Read from the function detail GET /v1/capabilities/:id
 *   answers (`function.definition`); a field the node hides from this reader is not there, so the
 *   page shows only what the reader may see. AI functions phase 3 (spec doc-mxjp18xajruw, 12 to 15).
 * @structure functionFacts(g, detail)
 * @usage import { functionFacts } from './function-facts.js';
 * @version-history
 *   v1.4.2 — 2026-12-25 — The rights of a function in its author's account include the ones it kept at an update.
 *   v1.4.1 — 2026-12-22 — The cost row names who really pays (`function.paid_by`), not what `payers` declares.
 *   v1.4.0 — 2026-12-13 — A sold function's cost row says its price per run and who pays it (phase 5).
 *   v1.3.0 — 2026-12-12 — Cost is said to the reader ("You pay for your runs"); the access row says
 *     what the function can reach of the user's data (a prompt function: nothing but its input); the
 *     runs row is drawn only when there were runs, and a finding is a row "To fix" of its own.
 *   v1.2.0 — 2026-12-12 — The rows are named for people (Openness, Cost, Data handling, Permissions,
 *     Purpose, Runs) in the locale; who pays and in whose name keep no explaining line of their own
 *     unless it says something (a quota, a workflow or an extension behind the function).
 *   v1.1.0 — 2026-12-12 — What it says about its data, that it reads outside content, and to its owner where its runs went with the findings (phase 4).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import { tOr } from '/js/i18n.js';
import { money } from '/js/format.js';
import { x, ownerName } from './frame.js';

const list = (xs) => (Array.isArray(xs) && xs.length ? xs.join(', ') : '');

/** Who pays, in the page's words, and the runs per person when someone else pays. */
function payerFacts(def, g, paidBy) {
  const said = def.payers?.default || 'caller';
  // The node says who really pays: work that runs in the owner's name is paid by the owner.
  const payer = paidBy || said;
  // A sold function: its price per run, taken from the buyer's contract; the runs use its author's AI.
  if (payer === 'buyer' && def.sale) {
    const price = money(def.sale.price, def.sale.currency || 'EUR');
    return { k: x('fn.payer.k'), v: g.own ? x('fn.payer.soldOwn', { price }) : x('fn.payer.sold', { price, owner: ownerName(g.ownerGhii) }), sub: x('fn.payer.failedFree') };
  }
  const v = payer === 'owner' ? (g.own ? x('fn.payer.you') : x('fn.payer.owner', { owner: ownerName(g.ownerGhii) }))
    // The caller pays: said to the reader as their own cost, and to the owner as every user's.
    : payer === 'node' ? x('fn.payer.node') : g.own ? x('fn.payer.caller') : x('fn.payer.callerYou');
  const q = def.quota;
  const month = q?.period === 'month';
  const quota = q ? x(month ? 'fn.quota.month' : 'fn.quota.day', { n: q.perCaller }) + ' · ' + x(q.overflow === 'caller-pays' ? 'fn.quota.thenCaller' : month ? 'fn.quota.thenStopMonth' : 'fn.quota.thenStopDay') : '';
  const own = (def.payers?.allowed || []).includes('caller') && said !== 'caller' ? x('fn.payer.mayPayMyself') : '';
  return { k: x('fn.payer.k'), v, sub: [quota, own].filter(Boolean).join(' · ') || undefined };
}

/** Where the data goes: the floor, which every reader of a closed function sees. */
function floorFacts(floor) {
  const sub = [
    floor.training ? x('fn.floor.trains') : x('fn.floor.noTraining'),
    // "none" is the floor's one reserved word (contract.ts); any other retention is the author's own words.
    String(floor.retention).trim().toLowerCase() === 'none' ? x('fn.floor.keptNone') : x('fn.floor.kept', { retention: floor.retention }),
    list(floor.personalData) ? x('fn.floor.personal', { list: list(floor.personalData) }) : x('fn.floor.noPersonal'),
    x('fn.floor.madeByAi'),
  ].join(' · ');
  return { k: x('fn.floor.k'), v: `${floor.recipients} · ${list(floor.countries)}`, sub };
}

/** Who it is shared with, and where it is used only: the owner's side alone gets these. */
function sharedFacts(vis) {
  const grants = (vis.grants || []).map((gr) => (gr.startsWith('organism:') ? x('fn.shared.organism', { id: gr.slice(9, 17) }) : ownerName(gr)));
  const bound = (vis.bindings || []).map((b) => (b.app ? x('fn.shared.app', { app: b.app.split('/').pop() }) : x('fn.shared.workflow', { id: b.workflow?.id || '' })));
  const rows = [{ k: x('fn.shared.k'), v: list(grants) || x('fn.shared.nobody'), sub: grants.length ? x('fn.shared.sub') : undefined }];
  if (bound.length) rows.push({ k: x('fn.bound.k'), v: list(bound), sub: x('fn.bound.sub') });
  return rows;
}

/** The facts of an opened AI function, or none while its detail is not read yet. */
export function functionFacts(g, detail) {
  const def = detail?.function?.definition;
  if (!def) return [];
  const level = def.openness?.level || 'open';
  const levelSub = level === 'adjustable' ? x('fn.level.adjustableSub', { models: list(def.openness?.models) || x('nothing') })
    : level === 'closed' ? (def.openness?.directCall === false ? x('fn.level.closedBoundSub') : x('fn.level.closedSub'))
      : x('fn.level.openSub');
  // What it can reach of the user's data. A prompt function reaches nothing: the model gets only the
  // input. A workflow or an extension behind it works either with the user's own rights or in its
  // author's account with the listed rights only.
  const body = def.body && def.body.kind !== 'prompt';
  // The words the node gave this version at an update, which its owner alone is told of.
  const kept = (detail.function.versions || []).find((v) => v.version === detail.function.current)?.kept_words || [];
  const runAs = !body ? { k: x('fn.runAs.k'), v: x('fn.runAs.prompt') }
    : def.runAs?.default === 'owner'
      ? { k: x('fn.runAs.k'), v: x('fn.runAs.owner'), sub: list([...(def.runAs.ownerScopes || []), ...kept]) }
      : { k: x('fn.runAs.k'), v: x('fn.runAs.caller'), sub: x('fn.runAs.callerSub') };
  return [
    { k: x('fn.level.k'), v: x('fn.level.' + level), sub: levelSub },
    payerFacts(def, g, detail.function.paid_by),
    def.floor ? floorFacts(def.floor) : null,
    runAs,
    ...(def.visibility ? sharedFacts(def.visibility) : []),
    ...mapFacts(def, detail.function.data_map),
  ].filter(Boolean);
}

/** What the function says about its data, and, to its owner, where its runs' data went and what does not match (phase 4). */
function mapFacts(def, computed) {
  // What it says about its data is the data table's (how-it-works.js), beside the fields it takes and gives.
  const rows = [];
  if (def.externalContent) rows.push({ k: x('fn.outside.k'), v: x('fn.outside.v'), sub: x('fn.outside.sub') });
  if (computed) {
    const places = list((computed.places || []).map((p) => (p === 'unknown' ? x('fn.ran.unknown') : p === 'node' ? x('fn.ran.node') : p)));
    // A finding in the page's words by its code; the server's sentence is for an AI and stays in English.
    const findings = [...new Set((computed.findings || []).map((f) => tOr('capspage.fn.finding.' + f.code, f.message)))];
    // Where the last 30 days' runs sent their data, when there were runs; what to fix, when there is something.
    if (computed.runs) rows.push({ k: x('fn.ran.k'), v: x(computed.runs === 1 ? 'fn.ran.one' : 'fn.ran.v', { n: computed.runs, places: places || x('nothing') }) });
    if (findings.length) rows.push({ k: x('fn.fix.k'), v: findings.join(' ') });
  }
  return rows;
}
