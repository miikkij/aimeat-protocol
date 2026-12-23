/**
 * @file public/views/profile/organisms/workspace/helpers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pure helpers for the organism workspace view — the primary-field map, type-aware
 *   record-field rendering, multi-part document series parsing/grouping, KPI target formatting +
 *   evaluation, and small display utilities. Extracted from workspace.js to satisfy max-file-lines
 *   with no behaviour change.
 * @structure PRIMARY_FIELD, recordName, WORKFLOWS_NAMESPACE, isWorkflowsSpace, systemSpaceName,
 *   systemSpaceDesc, isWorkflowSystemSpace, workflowsHref, followInPlace, looksMarkdown, renderFieldVal, seriesParse, groupDocs, kpiTargetText, kpiMeets,
 *   firstLine, shortActor, cap, isMobileView, renderSpaceNotice
 * @usage import { PRIMARY_FIELD, groupDocs } from '/views/profile/organisms/workspace/helpers.js';
 * @version-history
 *   v1.6.0 — 2026-12-05 — shortActor says "former member" for the pseudonym of an erased or departed
 *     member and "this shared place" for the organism's own namespace (/js/page-authorship.js).
 *   v1.5.0 -- 2026-12-05 -- isWorkflowSystemSpace: whether a space is one of the three the Workflows
 *     page declares, so the settings show no Remove for it.
 *   v1.4.0 -- 2026-12-05 -- recordName: the one name of a record, document or row, a localized title
 *     in the page's language (localText), then the id; a localized title drew "[object Object]". The
 *     workflows space (namespace shared.workflows) and the Workflows page's address live here. A row
 *     space no longer comes to renderSpaceNotice: it lists its rows (row-space.js).
 *   v1.3.0 — 2026-09-26 — A record field's value is made of library components for a Facts row: an
 *     array one FactLine per item with its bullet, an object the Code block that scrolls (as the
 *     .pj-rec-json box did), Markdown the small reader, plain words as they are; a space whose items
 *     live elsewhere is a section Card with the Hint. The module writes no class (page migration G2b).
 *   v1.2.0 — 2026-09-26 — Markdown in a record field is the Markdown reader's small cut (Markdown `small`), a unification: Jouni's decision "Small reader".
 *   v1.1.0 — 2026-09-26 — An object in a record field is the Code block (css/components/code-block.css), a unification: Jouni's decision "Code block".
 *   2026-09-25 -- A space whose items live elsewhere says so with the Hint (.poster-hint), a unification: the look most tabs use.
 *   2026-09-14 -- A row space reads as a row space: its own notice. It fell into the "backing not
 *     supported" branch, which told the owner to switch it to memory — the one change row spaces
 *     exist to prevent. The repeated name-and-badge head went with it: organism.css hides it inside
 *     an og-page, which is the only place this renders, so it was markup nobody could see.
 *   2026-09-13 -- V2t: compose card and section top rules from poster.css.
 *   v1.0.0 — 2026-07-13 — Extracted from workspace.js (max-file-lines)
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, localText } from '/js/i18n.js';
import { openTabAt } from '/views/profile/landing-page.helpers.js';
import { personLabel } from '/js/page-authorship.js';
import { Markdown } from '/components/Markdown.js';
import { Card } from '/components/Card.js';
import { Code } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { FactLine } from '/components/Facts.js';

export const PRIMARY_FIELD = { goal: 'title', plan: 'approach', deliverable: 'title', resource: 'label', decision: 'summary' };

/** The fields a record's or a row's name is read from, after its space's own primary field. */
const NAME_FIELDS = ['title', 'name', 'label', 'summary', 'subject'];

/**
 * The name a record, a document or a row is shown by: its space's primary field, then title, name,
 * label, summary and subject, each a string as it is or a localized object in the page's language
 * (localText); then the id. Every list, crumb and activity line of the workspace pages names a thing
 * through this, so a localized title is never drawn as "[object Object]".
 * @param {Record<string, unknown>|null|undefined} rec
 * @param {string} [typeName] the space's name, for its primary field (PRIMARY_FIELD)
 * @param {string[]} [fields] the candidates instead of the default ones
 * @returns {string}
 */
export const recordName = (rec, typeName, fields) => {
  if (!rec || typeof rec !== 'object') return '';
  const order = fields || [...(PRIMARY_FIELD[typeName] ? [PRIMARY_FIELD[typeName]] : []), ...NAME_FIELDS];
  for (const f of order) {
    const v = rec[f];
    const s = typeof v === 'number' ? String(v) : localText(v).trim();
    if (s) return s;
  }
  return String(rec.id || rec.rowId || '');
};

/** The record space that holds a workspace's workflows (the Workflows page declares it). */
export const WORKFLOWS_NAMESPACE = 'shared.workflows';
export const isWorkflowsSpace = (ot) => !!ot && ot.namespace === WORKFLOWS_NAMESPACE;

/**
 * The three spaces the Workflows page declares in a workspace are named by the node, so their
 * names and what each one holds come from the locale, in the reader's language. A workspace's own
 * translation of a space name (manifest i18n) still wins where it has one.
 */
const WORKFLOW_SPACES = { 'shared.workflows': 'workflows', 'shared.workflow-runs': 'workflowRuns', 'shared.workflow-data': 'workflowData' };
export const systemSpaceName = (ot) => (ot && WORKFLOW_SPACES[ot.namespace] ? t('organisms.ws.sys.' + WORKFLOW_SPACES[ot.namespace]) : '');
export const systemSpaceDesc = (ot) => (ot && WORKFLOW_SPACES[ot.namespace] ? t('organisms.ws.sys.' + WORKFLOW_SPACES[ot.namespace] + 'Desc') : '');
/**
 * Whether a space is one of those three. The workspace settings offer no Remove for them: the
 * workflow service adds them back only when a workflow is saved (team-store.ts ensureTeamSpaces),
 * and while the run space is missing a run's row is not written (team-run.ts).
 */
export const isWorkflowSystemSpace = (ot) => !!ot && Object.prototype.hasOwnProperty.call(WORKFLOW_SPACES, ot.namespace);

/** The Workflows page for this workspace, optionally on one workflow and one of its runs. */
export const workflowsHref = (orgId, wsId, workflow, run) =>
  `/v1/profile?tab=workflows&org=${encodeURIComponent(orgId)}&ws=${encodeURIComponent(wsId)}`
  + (workflow ? `&workflow=${encodeURIComponent(workflow)}` : '') + (run ? `&run=${encodeURIComponent(run)}` : '');

/** A link's click that opens the profile tab in place (openTabAt); a press with a modifier key keeps
 *  the browser's own handling, a new tab or window. */
export const followInPlace = (href) => (e) => {
  if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1)) return;
  if (openTabAt(href) && e) e.preventDefault();
};

export const looksMarkdown = (s) => /\n/.test(s) || /(^|\s)[-*]\s/.test(s) || /[#`>|]|\[[^\]]+\]\(|\*\*/.test(s);

// Render ONE field value, type-aware + left-aligned + wrapping. Strings that look like markdown (or
// are multi-line) render through the safe Markdown component; plain strings wrap as text; arrays
// become a bullet list; objects pretty-print in a wrapped <pre>. (Was a right-aligned KeyValueRow
// with everything String()'d onto one line — unreadable for real record data.)
// The value goes into a Facts row (components/Facts.js): an array is one line per item with its
// bullet (FactLine), an object the Code block that scrolls, Markdown the small reader.
export const renderFieldVal = (v) => {
  if (Array.isArray(v)) {
    return v.map((it, i) => html`<${FactLine} key=${i}>${
      (it && typeof it === 'object') ? html`<${Code} block scroll>${JSON.stringify(it, null, 2)}<//>` : `• ${String(it)}`
    }<//>`);
  }
  if (v && typeof v === 'object') return html`<${Code} block scroll>${JSON.stringify(v, null, 2)}<//>`;
  if (typeof v === 'string') return looksMarkdown(v) ? html`<${Markdown} text=${v} small />` : v;
  return String(v);
};

// ── Series niputus: collapse multi-part documents ("Foo — osa 2", "Foo — part 3") under one
// expandable parent so a 4-part doc reads as ONE line, not four near-identical ones. PURELY a
// display grouping — it never touches the stored sections or the documents themselves. The base
// title is whatever precedes a trailing "— osa N / part N / #N"; a document with no such suffix is
// its own base (so the lead "Foo" groups with "Foo — osa 2/3"). Only bases with ≥2 members collapse.
export const seriesParse = (title) => {
  const m = /^(.*?)[\s—–-]+(?:osa|part|pt\.?|#)\s*(\d+)\s*$/i.exec(String(title || ''));
  return (m && m[1].trim()) ? { base: m[1].trim(), part: parseInt(m[2], 10) } : { base: String(title || '').trim(), part: 0 };
};
export const groupDocs = (list) => {
  const map = new Map(); const order = [];
  for (const d of list) {
    const { base, part } = seriesParse(recordName(d, undefined, ['title', 'label']));
    const k = base.toLowerCase();
    if (!map.has(k)) { map.set(k, { base, parts: [] }); order.push(k); }
    map.get(k).parts.push({ ...d, _part: part });
  }
  return order.map(k => {
    const g = map.get(k);
    if (g.parts.length < 2) return { single: g.parts[0] };
    g.parts.sort((a, b) => a._part - b._part);
    return { base: g.base, parts: g.parts };
  });
};

// ── Measurability objectives (the manifest's objectives[] + each KPI's resolved current vs target).
export const kpiTargetText = (tg) => {
  if (!tg || typeof tg.op !== 'string') return '';
  if (tg.op === 'between' && Array.isArray(tg.values) && tg.values.length === 2) return `${tg.values[0]}–${tg.values[1]}`;
  const sym = tg.op === '<=' ? '≤' : tg.op === '>=' ? '≥' : tg.op === '==' ? '=' : tg.op;
  return typeof tg.value === 'number' ? `${sym} ${tg.value}` : '';
};
export const kpiMeets = (cur, tg) => {
  if (cur === null || cur === undefined || !tg || typeof tg.op !== 'string') return null;
  const v = tg.value;
  switch (tg.op) {
    case '<': return typeof v === 'number' ? cur < v : null;
    case '<=': return typeof v === 'number' ? cur <= v : null;
    case '>': return typeof v === 'number' ? cur > v : null;
    case '>=': return typeof v === 'number' ? cur >= v : null;
    case '==': return typeof v === 'number' ? cur === v : null;
    case 'between': return (Array.isArray(tg.values) && tg.values.length === 2) ? (cur >= tg.values[0] && cur <= tg.values[1]) : null;
    default: return null;
  }
};

// First non-empty markdown line as a gray preview (heading/list markers stripped).
export const firstLine = (md) => {
  const line = String(md || '').split('\n').map(s => s.trim()).find(s => s && !s.startsWith('```'));
  return line ? line.replace(/^#{1,6}\s+/, '').replace(/^[-*>]\s+/, '').slice(0, 120) : '';
};
// An account by its name; "former member" or "this shared place" for an identity that names no
// account (the pseudonym of an erased or departed member, the organism's own namespace).
export const shortActor = (a) => personLabel(a) ?? String(a || '').split('@')[0];
export const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
export const isMobileView = () => window.matchMedia('(max-width: 640px)').matches;

// A declared space whose backing isn't memory — never silently hidden, its tab shows a notice.
// A task space keeps its content in the task system on purpose, so it says where to look; a row
// space lists its rows (row-space.js) and does not come here. Only a backing this build does not
// implement is told to switch to memory: saying that to a row space would undo the very thing row
// spaces are for. The space's own name and kind are the page headline and subtitle above this
// (cover.js), and the section head this used to repeat them in is `display: none` inside an og-page
// (css/views/organism.css), so it is the notice alone.
export const renderSpaceNotice = (ot) => html`
  <${Card} tone="section" key=${ot.name}>
    <${Note}>${ot.backing === 'tasks'
      ? (t('organisms.spaceTasksBacked') || 'This space\'s content comes from the task system: its items are tasks, not workspace records. Manage them in the Tasks views.')
      : (t('organisms.spaceBackingUnsupported') || 'This space’s backing is not supported, so its content is not shown here. Edit the workspace (manifest) and set this space’s backing to "memory" to restore it — files and knowledge packages attach via Sources or document images instead.')}<//>
  <//>`;
