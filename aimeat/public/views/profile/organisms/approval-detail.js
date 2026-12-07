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
 *   services/organism/approval-context.ts); an approval without it keeps the node's one line.
 *
 *   Opening the item: inside its workspace the row sends `aimeat-open-doc`; from the organism page it
 *   primes the workspace's openDoc request and opens the workspace (workspace-open-doc.js).
 * @structure approvalDetail(approval) → { name, lines, open, openLabel } · openApprovalItem(orgId, open, { here, onOpenWs }) ·
 *   requesterLine(approval, fmt) · accountOf(identity) · agentOf(identity)
 * @usage
 *   const d = approvalDetail(a);
 *   html`<${Name} desc=${d.lines}>${d.name}<//>`
 * @version-history
 *   v1.1.0 — 2026-12-07 — A delete is named by its items' titles (published, draft only, gone) or by
 *     the workspace when the whole workspace goes (wish-poistopyynt-kertoo-mit-poistetaan).
 *   v1.0.0 — 2026-12-07 — Initial (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 */
import { t, tn } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';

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

/**
 * Who asked and when, as one line.
 * @param {{ actor?: string, createdAt?: string }} a
 * @param {(iso: string) => string} fmt the page's date format
 */
export function requesterLine(a, fmt) {
  const when = a.createdAt ? fmt(a.createdAt) : '';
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

/**
 * @param {{ action: string, prompt?: string, arguments?: Record<string, any>, context?: any }} a
 * @returns {{ name: string, lines: string[], open: { ws: string, namespace: string, id: string } | null, openLabel: string }}
 */
export function approvalDetail(a) {
  const c = a.context;
  const note = typeof a.arguments?.note === 'string' && a.arguments.note ? t(k('note'), { note: a.arguments.note }) : null;
  const wsName = c?.workspace?.name || c?.workspace?.id || '';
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
