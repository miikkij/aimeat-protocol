/**
 * @file public/js/services/organisms.charts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Deterministic Mermaid charts built from stable workspace/organism data (no AI) — the
 *   label sanitiser, the participants graph, and the edit→publish lifecycle flowchart. Extracted
 *   from organisms.js. (The organism-overview chart stays in organisms.js — it orchestrates the
 *   organism CRUD calls; it imports `mlbl` and `chartWord` from here.)
 * @usage import { mlbl, buildParticipantsMermaid, buildEditFlowMermaid } from './organisms.charts.js';
 * @version-history
 *   v1.1.0 — 2026-12-23 — The charts' own words come from the locale files (organisms.chart.*), and
 *     their emoji are removed.
 *   v1.0.0 — 2026-07-13 — Extracted from organisms.js (max-file-lines)
 */
import { tOr } from '/js/i18n.js';
import { isMemorySpace, isDocSpace } from './organisms.shared.js';

/** Sanitise a label for a Mermaid node (strip chars that break the syntax; keep it single-line). */
export function mlbl(s) {
  const t = String(s == null ? '' : s).replace(/["[\]{}|<>;`\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return (t.length > 96 ? t.slice(0, 95).replace(/\s+\S*$/, '') + '…' : t) || '—';
}

/** The English text of every word a chart draws itself; the locale files hold the same keys. */
const CHART_WORDS = {
  start: 'Choose what to edit',
  records: 'Records: {names} · form',
  documents: 'Documents: {names} · free-form markdown',
  draft: 'Save as draft · working copy',
  review: 'Owner review · publishing needs approval',
  publish: 'Publish',
  alwaysGate: 'Always needs approval: {names}',
  approve: 'approve',
  reject: 'reject',
  editAgain: 'edit again',
  otherServer: 'another server',
  you: 'you',
  creator: 'creator',
  guest: 'guest',
  users: 'Users',
  agents: 'Agents',
  knowledge: 'Knowledge packages',
  workspaces: 'Workspaces',
  external: 'external',
  consent: 'consent',
  uses: 'uses',
  documentSpace: 'documents',
  recordSpace: 'records',
  empty: 'No members, agents or workspaces',
};

/** One of the charts' own words in the page's language. A name put into it goes through mlbl first. */
export function chartWord(key, vars = {}) {
  return tOr(`organisms.chart.${key}`, CHART_WORDS[key], vars).replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
}

/** Build the participants chart: which node each identity comes from, who is human, and whose agent
 *  each agent is. The caller's own agents are named; everyone else's are ghost "agent" boxes. */
export function buildParticipantsMermaid(data) {
  const nodes = (data && data.nodes) || [];
  if (!nodes.length) return '';
  const out = ['graph TD'];
  let oi = 0, ai = 0;
  nodes.forEach((n, ni) => {
    const nid = 'N' + ni;
    out.push(`  ${nid}["${mlbl(n.id)}${n.isLocal ? '' : ` · ${chartWord('otherServer')}`}"]`);
    (n.owners || []).forEach((o) => {
      const oid = 'O' + (oi++);
      const role = o.isSelf ? 'you' : (o.isCreator ? 'creator' : (o.isMember ? '' : 'guest'));
      out.push(`  ${oid}(["${mlbl(o.owner)}${role ? ` · ${chartWord(role)}` : ''}"])`);
      out.push(`  ${nid} --> ${oid}`);
      (o.agents || []).forEach((a) => {
        const aid = 'A' + (ai++);
        out.push(`  ${aid}["${mlbl(a.name)} · ${a.contributions}"]`);
        // Own agents get a solid edge; everyone else's a dashed edge (greyed — trace only, no live status).
        out.push(a.isOwn ? `  ${oid} --> ${aid}` : `  ${oid} -.-> ${aid}`);
      });
    });
  });
  return out.join('\n');
}

/** Chart 2 — the edit→publish lifecycle this workspace's manifest defines (deterministic). Records
 *  are schema-validated; the publish gate + the manifest's policy.alwaysGate add a review step. */
export function buildEditFlowMermaid(manifest, gateOn) {
  const types = (manifest?.objectTypes || []).filter(isMemorySpace);
  const recTypes = types.filter(o => !isDocSpace(o)).map(o => o.name);
  const docTypes = types.filter(isDocSpace).map(o => o.name);
  const alwaysGate = (manifest?.policy && manifest.policy.alwaysGate) || [];
  const names = (list) => ({ names: mlbl(list.join(', ')) });

  const L = ['flowchart LR'];
  L.push(`  START(["${chartWord('start')}"])`);
  if (recTypes.length) L.push(`  REC["${chartWord('records', names(recTypes))}"]`);
  if (docTypes.length) L.push(`  DOC["${chartWord('documents', names(docTypes))}"]`);
  L.push(`  DRAFT["${chartWord('draft')}"]`);
  if (gateOn) L.push(`  GATE{"${chartWord('review')}"}`);
  L.push(`  PUB["${chartWord('publish')}"]`);
  L.push('  VER[".version.N + .latest"]');

  if (recTypes.length) L.push('  START --> REC --> DRAFT');
  if (docTypes.length) L.push('  START --> DOC --> DRAFT');
  if (!recTypes.length && !docTypes.length) L.push('  START --> DRAFT');
  if (gateOn) { L.push('  DRAFT --> GATE'); L.push(`  GATE -- ${chartWord('approve')} --> PUB`); L.push(`  GATE -- ${chartWord('reject')} --> DRAFT`); }
  else L.push('  DRAFT --> PUB');
  L.push('  PUB --> VER');
  L.push(`  VER -. ${chartWord('editAgain')} .-> DRAFT`);
  if (alwaysGate.length) { L.push(`  NOTE["${chartWord('alwaysGate', names(alwaysGate))}"]`); L.push(`  NOTE -.-> ${gateOn ? 'GATE' : 'PUB'}`); }
  return L.join('\n');
}
