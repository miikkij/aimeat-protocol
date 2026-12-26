/**
 * @file public/views/profile/organisms/approval-detail.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an approval row says, for the organism page's approvals (approvals-section.js) and
 *   a workspace's Review tab (workspace/panels.js). A publish or a draft write in a workspace is named
 *   by its title, with the workspace and the space, whether it is new or changed and how much, the
 *   sections or fields that changed, and the requester's own note to the approver. A delete is named
 *   by its items' titles and what is stored of each, or by the workspace when all of it goes. The server reads
 *   all of it when the inbox is listed (GET /v1/organisms/:id/approvals `context`,
 *   services/organism/operations/approval-context.ts); an approval without it keeps the node's one line.
 *
 *   Opening the item: inside its workspace the row sends `aimeat-open-doc`; from the organism page it
 *   primes the workspace's openDoc request and opens the workspace (workspace-open-doc.js).
 * @structure approvalDetail(approval) → { name, lines, open, openLabel } · openApprovalItem(orgId, open, { here, onOpenWs }) ·
 *   requesterLine(approval) · accountOf(identity) · agentOf(identity)
 * @usage
 *   const d = approvalDetail(a);
 *   html`<${Name} desc=${d.lines}>${d.name}<//>`
 * @version-history
 *   v1.3.0 — 2026-12-12 — The requester line gives the time to the minute beside the date, so two asks
 *     of the same day tell which came later; it formats the moment itself and takes no format.
 *   v1.2.1 — 2026-12-12 — An objective's statement loses its closing stop in the line, which ends with one.
 *   v1.2.0 — 2026-12-12 — An agent's structure change of a workspace or the organism is named by what it
 *     does: the spaces, objectives and AI rules it adds, removes or changes (`context.change`,
 *     services/place/manifest-change.ts; wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 *   v1.1.0 — 2026-12-07 — A delete is named by its items' titles (published, draft only, gone) or by
 *     the workspace when the whole workspace goes (wish-poistopyynt-kertoo-mit-poistetaan).
 *   v1.0.0 — 2026-12-07 — Initial (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 */
import { t, tn } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { dateTime } from '/js/format.js';

const k = (key) => `organisms.approvals.${key}`;

/** The account an identity acts for, as a row shows it: `helper#bob@node` and `bob@node` both give bob. */
export function accountOf(identity) {
  const s = String(identity || '');
  const at = s.lastIndexOf('@');
  const whole = at > 0 ? s.slice(0, at) : s;
  const hash = whole.indexOf('#');
  return hash >= 0 ? whole.slice(hash + 1) : whole;
}

/** The agent's own name when an AI agent asked (`helper#bob@node` gives helper), else null. */
export function agentOf(identity) {
  const s = String(identity || '');
  const hash = s.indexOf('#');
  return hash > 0 && !s.startsWith('eco:') ? s.slice(0, hash) : null;
}

/** Day and minute, so two asks of the same day tell which came later. */
const WHEN = { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' };

/**
 * Who asked and when, as one line: the date and the time to the minute.
 * @param {{ actor?: string, createdAt?: string }} a
 */
export function requesterLine(a) {
  const when = a.createdAt ? dateTime(a.createdAt, WHEN) : '';
  const agent = agentOf(a.actor);
  return agent ? t(k('byAgent'), { agent, who: accountOf(a.actor), when }) : t(k('by'), { who: accountOf(a.actor), when });
}

/** A list of names as one phrase, with how many more there are. */
function namesOf(list, more = 0) {
  const shown = (list || []).filter(Boolean).join(', ');
  return more > 0 ? `${shown} ${t(k('more'), { n: more })}` : shown;
}

/** The lines that say what publishing one item changes, or what a delete finds stored. */
function itemLines(item, mode, act) {
  const lines = [];
  if (act === 'delete') {
    if (item.state === 'published') return [t(k('deletePublished'), { v: item.published_version })];
    return [t(k(item.state === 'draft' ? 'deleteDraftOnly' : 'deleteMissing'))];
  }
  if (act === 'publish' && item.state === 'no_draft') return [t(k('stateNoDraft'))];
  if (act === 'write') return [item.state === 'new' ? t(k('writeNew')) : t(k('writeChanged'), { v: item.published_version })];
  const added = typeof item.lines_added === 'number' ? item.lines_added : null;
  const removed = typeof item.lines_removed === 'number' ? item.lines_removed : null;
  if (item.state === 'new') {
    lines.push(mode === 'records' ? t(k('recordNew')) : added !== null ? t(k('docNew'), { lines: tn(k('lines'), added) }) : t(k('recordNew')));
  } else if (mode === 'records') {
    lines.push(item.fields_changed?.length
      ? t(k('fieldsChanged'), { v: item.published_version, fields: namesOf(item.fields_changed) })
      : t(k('noChange'), { v: item.published_version }));
  } else {
    lines.push(added || removed
      ? t(k('docChanged'), { v: item.published_version, added: tn(k('linesAdded'), added ?? 0), removed: tn(k('linesRemoved'), removed ?? 0) })
      : t(k('noChange'), { v: item.published_version }));
  }
  if (item.sections_changed?.length) lines.push(t(k('sectionsChanged'), { names: namesOf(item.sections_changed) }));
  if (item.sections_removed?.length) lines.push(t(k('sectionsRemoved'), { names: namesOf(item.sections_removed) }));
  return lines;
}

const RULE_WORDS = { level: 'ruleLevel', always_ask: 'ruleAlwaysAsk', rules: 'ruleRules' };

/** The lines that say what an agent's structure change does, from the change the server stored. */
function structureLines(change) {
  const lines = [];
  const names = (l) => namesOf(l);
  // An objective's statement is a sentence of its own: its closing stop is dropped, because the
  // line the statement goes into ends with one.
  const label = (o) => String(o.label || '').replace(/[.!?。]+\s*$/, '');
  const labels = (l) => namesOf(l.map(label));
  if (change.name) {
    lines.push(change.name.before
      ? t(k('renamed'), { before: change.name.before, after: change.name.after || '' })
      : t(k('named'), { after: change.name.after || '' }));
  }
  if (change.spaces?.added?.length) lines.push(t(k('spacesAdded'), { names: names(change.spaces.added) }));
  if (change.spaces?.removed?.length) lines.push(t(k('spacesRemoved'), { names: names(change.spaces.removed) }));
  if (change.spaces?.changed?.length) lines.push(t(k('spacesChanged'), { names: names(change.spaces.changed) }));
  for (const o of change.objectives?.added || []) {
    lines.push(o.kpis?.length ? t(k('objectiveAddedKpis'), { label: label(o), kpis: namesOf(o.kpis) }) : t(k('objectiveAdded'), { label: label(o) }));
  }
  if (change.objectives?.removed?.length) lines.push(t(k('objectivesRemoved'), { names: labels(change.objectives.removed) }));
  if (change.objectives?.changed?.length) lines.push(t(k('objectivesChanged'), { names: labels(change.objectives.changed) }));
  if (change.policy?.length) {
    lines.push(t(k('rulesChanged'), { fields: namesOf(change.policy.map((f) => (RULE_WORDS[f] ? t(k(RULE_WORDS[f])) : f))) }));
  }
  if (change.other?.length) lines.push(t(k('settingsChanged'), { names: names(change.other) }));
  if (change.more > 0) lines.push(t(k('structureMore'), { n: change.more }));
  return lines.length ? lines : [t(k('structureNone'))];
}

/**
 * @param {{ action: string, prompt?: string, arguments?: Record<string, any>, context?: any }} a
 * @returns {{ name: string, lines: string[], open: { ws: string, namespace: string, id: string } | null, openLabel: string }}
 */
export function approvalDetail(a) {
  const c = a.context;
  const note = typeof a.arguments?.note === 'string' && a.arguments.note ? t(k('note'), { note: a.arguments.note }) : null;
  const wsName = c?.workspace?.name || c?.workspace?.id || '';
  // An agent's change of a workspace's or the organism's structure: what it adds, removes and changes.
  if (c?.act === 'structure' && c.change) {
    const escalate = String(a.action || '').endsWith(':escalate');
    const name = c.workspace
      ? t(k(escalate ? 'escalateWorkspace' : 'structureWorkspace'), { workspace: wsName })
      : t(k(escalate ? 'escalateOrganism' : 'structureOrganism'));
    return { name, lines: [...structureLines(c.change), ...(note ? [note] : [])], open: null, openLabel: '' };
  }
  if (c?.act === 'delete' && c.whole_workspace) {
    return { name: t(k('deleteWorkspace'), { workspace: wsName }), lines: [t(k('deleteWorkspaceAll')), ...(note ? [note] : [])], open: null, openLabel: '' };
  }
  if (!c || !Array.isArray(c.items) || !c.items.length) {
    return { name: a.prompt || a.action, lines: note ? [note] : [], open: null, openLabel: '' };
  }
  const first = c.items[0];
  const count = c.items.length + (c.more || 0);
  const many = c.act === 'delete' ? 'deleteMany' : 'publishMany';
  const one = { write: 'writeOne', delete: 'deleteOne' }[c.act] || 'publishOne';
  const name = count > 1
    ? tn(k(many), count, { titles: namesOf(c.items.map((i) => i.title), c.more) })
    : t(k(one), { title: first.title });
  const place = t(k('place'), { workspace: wsName, space: c.space?.name || '' });
  const lines = [place, ...(count > 1 ? [] : itemLines(first, c.space?.mode, c.act)), ...(note ? [note] : [])];
  // An item a delete no longer finds has nothing to open.
  const open = count === 1 && c.space?.namespace && first.state !== 'missing' ? { ws: c.workspace.id, namespace: c.space.namespace, id: first.id } : null;
  const openLabel = c.act === 'publish' && first.state !== 'no_draft' ? t(k('openDraft')) : t(k('openItem'));
  return { name, lines, open, openLabel };
}

/**
 * Open the approval's item. `here` is true inside that item's own workspace, where the request is an
 * event; elsewhere the request is primed for the workspace, which `onOpenWs` then opens.
 * @param {string} orgId
 * @param {{ ws: string, namespace: string, id: string }} open
 * @param {{ here?: boolean, onOpenWs?: (ws: string) => void }} how
 */
export function openApprovalItem(orgId, open, { here, onOpenWs } = {}) {
  if (here) {
    window.dispatchEvent(new CustomEvent('aimeat-open-doc', { detail: { orgId, wsId: open.ws, key: `organism.${orgId}.w.${open.ws}.${open.namespace}.${open.id}` } }));
    return;
  }
  try { sessionStorage.setItem(`aimeat.ws.${orgId}.${open.ws}.openDoc`, JSON.stringify({ namespace: open.namespace, id: open.id })); }
  catch (err) { swallowed('approval-detail: prime open', err); }
  onOpenWs?.(open.ws);
}
