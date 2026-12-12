/**
 * @file public/views/profile/capabilities/how-it-works.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two parts of an opened row on the Capabilities page, for people. What it handles: the
 *   data it takes and gives, one row per field with what kind of data it is, whether it is required,
 *   whether it is personal data the function names, and the field's own description; for an AI
 *   function also what it says about its data (what data, why, where it may go, how long it is kept),
 *   in the manner of an app's data map. How it works: an AI function as a lane diagram (the person or
 *   their AI, AIMEAT, the AI model) in the order the node runs it: the input is checked, outside text
 *   is searched for instructions to an AI when the function reads such text, the model (or the
 *   workflow, the extension) does the work, the answer is checked against its shape and the run is
 *   recorded without its content. Read from the detail GET /v1/capabilities/:id answers; what the
 *   node hides from this reader (a closed function's instructions) is said as hidden.
 * @structure dataTable(ctx, g) · functionFlow(g, detail)
 * @usage import { dataTable, functionFlow } from './how-it-works.js';
 * @version-history
 *   v1.1.0 — 2026-12-12 — The data map and the diagram each stand in a box of their own, named Data map
 *     and How it works; the table says Input, Output, Type and Description, the words other
 *     applications use.
 *   v1.0.0 — 2026-12-12 — Initial: the fields as a table instead of a schema line, and the run as a lane diagram (WorkflowFlow).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { List, Row, Name, Cell, Desc, Group } from '/components/List.js';
import { WorkflowFlow } from '/components/WorkflowFlow.js';
import { x, schemaProps } from './frame.js';

const KINDS = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);
/** A field's kind of data in the page's words: text, number, yes or no, list, group of fields. */
const kindWord = (v) => {
  const type = Array.isArray(v?.type) ? v.type.find((t) => t !== 'null') : v?.type;
  return KINDS.has(type) ? x('field.kind.' + (type === 'integer' ? 'number' : type)) : x('field.kind.other');
};
const list = (xs) => (Array.isArray(xs) && xs.length ? xs.join(', ') : '');

/** What the function says about its data, as an app's data map says it. */
function mapFacts(def) {
  const m = def?.dataMap;
  if (!m) return [{ k: x('fn.map.whatK'), v: x('fn.map.none') }];
  return [
    m.what && { k: x('fn.map.whatK'), v: m.what },
    m.usedFor && { k: x('fn.map.k'), v: m.usedFor },
    { k: x('fn.map.regionsK'), v: list(m.regions) || x('fn.map.noRegions') },
    { k: x('fn.map.personalK'), v: list(m.personalData) || x('fn.map.noPersonal') },
    m.retention && { k: x('fn.map.retentionK'), v: String(m.retention).trim().toLowerCase() === 'none' ? x('fn.floor.keptNone') : m.retention },
  ];
}

/**
 * What a capability with one member takes and gives, one row per field, and for an AI function what
 * it says about its data. Null until its detail is read, and for a provider of several members
 * (whose actions keep their own lines in the technical details).
 */
export function dataTable(ctx, g) {
  if (g.members.length !== 1) return null;
  const c = g.members[0];
  const d = ctx.details[c.id];
  if (!d) return null;
  const def = d.function?.definition;
  const personal = new Set([...(def?.floor?.personalData || []), ...(def?.dataMap?.personalData || [])].map((s) => String(s).toLowerCase()));
  const rows = (schema) => {
    const { props, required } = schemaProps(schema);
    return Object.entries(props).map(([k, v]) => html`
      <${Row} key=${k}>
        <${Name} code meta=${required.has(k) ? x('field.required') : null} tag=${personal.has(k.toLowerCase()) ? x('field.personal') : null}>${k}<//>
        <${Cell}>${kindWord(v)}<//>
        <${Desc} faint=${!v?.description}>${v?.description || '–'}<//>
      <//>`);
  };
  const ins = rows(d.inputSchema);
  const outs = rows(d.outputSchema);
  if (!ins.length && !outs.length && !def) return null;
  // A box of its own, so the data map reads apart from the facts above it.
  return html`
    <${Box} name=${x('dataK')}>
      ${def ? html`<${Facts} rows=${mapFacts(def)} />` : null}
      ${ins.length || outs.length ? html`
        <${List} cols="name-kind-words" labels apart head=${[x('field.col.name'), x('field.col.kind'), x('field.col.what')]}>
          ${ins.length ? html`<${Group} title=${x('field.in')}>${ins}<//>` : null}
          ${outs.length ? html`<${Group} title=${x('field.out')}>${outs}<//>` : null}
        <//>` : null}
    <//>`;
}

/** The required input fields, then the rest, as a short line for a step's box. */
function fieldLine(schema) {
  const { props, required } = schemaProps(schema);
  const names = Object.keys(props).sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
  return names.length > 4 ? `${names.slice(0, 4).join(', ')} …` : names.join(', ');
}

/** An AI function's run as a lane diagram, in the order the node runs it. Null until its detail is read. */
export function functionFlow(g, detail) {
  const def = detail?.function?.definition;
  if (!def) return null;
  const body = def.body;
  const prompt = !body || body.kind === 'prompt';
  const payer = def.payers?.default || 'caller';
  const payerWord = payer === 'owner' ? x('flow.paysOwner') : payer === 'node' ? x('flow.paysNode') : x('flow.paysCaller');
  const lanes = [
    { id: 'you', title: x('flow.laneYou') },
    { id: 'node', title: 'AIMEAT', sub: x('flow.laneNodeSub') },
    ...(prompt ? [{ id: 'ai', title: x('flow.laneAi'), sub: payerWord }] : []),
  ];
  const nodes = [{ id: 'in', lane: 'you', kind: 'event', title: x('flow.in'), sub: fieldLine(detail.inputSchema) || undefined }];
  // One step for the input's checks, so the run fits five columns: outside text is also searched for instructions to an AI.
  nodes.push({ id: 'check', lane: 'node', kind: 'auto', title: x('flow.checkIn'), sub: def.externalContent ? x('flow.guardSub') : undefined });
  if (prompt) {
    // A closed function hides its model from everyone but its owner's side; the floor says who receives the data.
    const hidden = body?.prompt === undefined && def.openness?.level === 'closed';
    const where = def.ai?.model || (def.floor ? list(def.floor.countries) : '');
    nodes.push({ id: 'work', lane: 'ai', kind: 'auto', title: x('flow.model'), sub: hidden ? x('flow.hiddenSub') : (where || undefined) });
  } else if (body.kind === 'workflow') {
    nodes.push({ id: 'work', lane: 'node', kind: 'auto', title: x('flow.workflow'), sub: body.workflow || undefined });
  } else {
    nodes.push({ id: 'work', lane: 'node', kind: 'auto', title: x('flow.extension'), sub: [body.extension, body.action].filter(Boolean).join(': ') || undefined });
  }
  for (const [i, c] of (def.calls || []).entries()) nodes.push({ id: 'call' + i, lane: 'node', kind: 'auto', title: x('flow.call'), sub: c.function || undefined });
  nodes.push({ id: 'checkOut', lane: 'node', kind: 'auto', title: x('flow.checkOut'), sub: x('flow.checkOutSub') });
  // The answer stands in the last check's column, in the caller's lane, so the diagram fits an opened row.
  nodes.push({ id: 'out', lane: 'you', kind: 'event', title: x('flow.out'), sub: fieldLine(detail.outputSchema) || undefined, beside: 'checkOut' });
  const edges = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id }));
  return html`
    <${Box} name=${x('flow.k')}>
      <${WorkflowFlow} ariaLabel=${x('flow.aria', { name: g.name })} lanes=${lanes} nodes=${nodes} edges=${edges} />
    <//>`;
}
