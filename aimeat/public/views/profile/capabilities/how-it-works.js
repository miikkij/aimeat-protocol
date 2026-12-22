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
 *   v1.4.1 — 2026-12-22 — The AI lane names who really pays (`function.paid_by`), not what `payers` declares.
 *   v1.4.1 — 2026-12-23 — A shipped AI function's data map and input fields are described in the page's
 *     language (js/services/seeded-text.js).
 *   v1.4.0 — 2026-12-13 — A sold function's AI lane says it runs on the author's AI account and the buyer pays per run.
 *   v1.3.0 — 2026-12-12 — A step that calls an AI function is a link that opens that function on this
 *     page in a new tab (itemUrl, js/open-item.js).
 *   v1.2.0 — 2026-12-12 — A function a workflow does draws that workflow's own steps, each in the lane
 *     of what it does (a question to you, an agent, the AI, AIMEAT), in the order its `after` gives;
 *     the calls line goes, since a call is one of those steps.
 *   v1.1.0 — 2026-12-12 — The data map and the diagram each stand in a box of their own, named Data map
 *     and How it works; the table says Input, Output, Type and Description, the words other
 *     applications use.
 *   v1.0.0 — 2026-12-12 — Initial: the fields as a table instead of a schema line, and the run as a lane diagram (WorkflowFlow).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { Box } from '/components/Box.js';
import { Space } from '/components/Layout.js';
import { Facts } from '/components/Facts.js';
import { List, Row, Name, Cell, Desc, Group } from '/components/List.js';
import { WorkflowFlow } from '/components/WorkflowFlow.js';
import { localText } from '/js/i18n.js';
import { itemUrl } from '/js/open-item.js';
import { functionText } from '/js/services/seeded-text.js';
import { x, shownName, schemaProps } from './frame.js';

const KINDS = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);
/** A field's kind of data in the page's words: text, number, yes or no, list, group of fields. */
const kindWord = (v) => {
  const type = Array.isArray(v?.type) ? v.type.find((t) => t !== 'null') : v?.type;
  return KINDS.has(type) ? x('field.kind.' + (type === 'integer' ? 'number' : type)) : x('field.kind.other');
};
const list = (xs) => (Array.isArray(xs) && xs.length ? xs.join(', ') : '');

/** What the function says about its data, as an app's data map says it. */
function mapFacts(def, capId) {
  const m = def?.dataMap;
  if (!m) return [{ k: x('fn.map.whatK'), v: x('fn.map.none') }];
  return [
    // A shipped function's data map says what its summary says.
    m.what && { k: x('fn.map.whatK'), v: functionText(capId, 'summary', m.what) },
    m.usedFor && { k: x('fn.map.k'), v: functionText(capId, 'usedFor', m.usedFor) },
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
        <${Desc} faint=${!v?.description}>${functionText(c.id, `in.${k}`, v?.description) || '–'}<//>
      <//>`);
  };
  const ins = rows(d.inputSchema);
  const outs = rows(d.outputSchema);
  if (!ins.length && !outs.length && !def) return null;
  // A box of its own, so the data map reads apart from the facts above it.
  return html`
    <${Box} name=${x('dataK')}>
      ${def ? html`<${Facts} rows=${mapFacts(def, c.id)} />` : null}
      ${ins.length || outs.length ? html`
        <${Space} above="large">
          <${List} cols="name-kind-words" labels head=${[x('field.col.name'), x('field.col.kind'), x('field.col.what')]}>
            ${ins.length ? html`<${Group} title=${x('field.in')}>${ins}<//>` : null}
            ${outs.length ? html`<${Group} title=${x('field.out')}>${outs}<//>` : null}
          <//>
        <//>` : null}
    <//>`;
}

/** The required input fields, then the rest, as a short line for a step's box. */
function fieldLine(schema) {
  const { props, required } = schemaProps(schema);
  const names = Object.keys(props).sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
  return names.length > 4 ? `${names.slice(0, 4).join(', ')} …` : names.join(', ');
}

/** The lane a workflow step stands in, by what it does: a question to a person, an AI request, an agent's task, or the node. */
const STEP_LANE = { 'human-input': 'you', ai: 'ai', llm: 'ai', agent: 'agent' };
const shortTitle = (s) => (s.length > 44 ? s.slice(0, 42).trimEnd() + '…' : s);

/** What a workflow step does, as the small line in its box. */
function stepSub(s, kind) {
  const a = s.action || {};
  if (kind === 'function') return a.function || x('flow.step.function');
  if (kind === 'extension') return [a.extension, a.action].filter(Boolean).join(': ') || x('flow.step.extension');
  if (kind === 'workflow') return x('flow.step.workflow', { id: a.workflow || '' });
  if (kind === 'human-input') return x('flow.step.ask');
  if (kind === 'ai' || kind === 'llm') return x('flow.step.ai');
  if (kind === 'agent') return (Array.isArray(s.agent) ? s.agent.join(', ') : s.agent) || x('flow.step.agent');
  if (kind === 'for') return x('flow.step.for');
  return x('flow.step.other');
}

/**
 * A workflow's steps as boxes, each in the lane of what it does, and the arrows between them: from
 * each step's `after`, or in their order when no step names one (all side by side when the workflow
 * runs its steps in parallel). `firsts` are the steps nothing comes before, `lasts` those nothing follows.
 */
function stepGraph(wf) {
  const steps = (wf.steps || []).slice(0, 50);
  const id = (s) => 'step:' + s.id;
  const nodes = steps.map((s) => {
    const kind = s.action?.kind || 'agent';
    const lane = STEP_LANE[kind] || 'node';
    // A step that calls an AI function opens that function in a new tab, so the flow can be followed.
    const fn = kind === 'function' ? s.action?.function : null;
    return { id: id(s), lane, kind: lane === 'you' ? 'human' : 'auto', title: shortTitle(localText(s.description) || s.id), sub: stepSub(s, kind),
      href: fn ? itemUrl('capabilities', fn) : undefined, hrefTitle: fn ? x('flow.openFunction', { id: fn }) : undefined };
  });
  const dag = steps.some((s) => Array.isArray(s.after) && s.after.length);
  let edges;
  if (dag) edges = steps.flatMap((s) => (s.after || []).map((p) => ({ from: 'step:' + p, to: id(s) })));
  else if (wf.parallel) edges = [];
  else edges = steps.slice(1).map((s, i) => ({ from: id(steps[i]), to: id(s) }));
  const hasIn = new Set(edges.map((e) => e.to));
  const hasOut = new Set(edges.map((e) => e.from));
  return { nodes, edges, firsts: nodes.filter((n) => !hasIn.has(n.id)).map((n) => n.id), lasts: nodes.filter((n) => !hasOut.has(n.id)).map((n) => n.id) };
}

/** An AI function's run as a lane diagram, in the order the node runs it. Null until its detail is read. */
export function functionFlow(g, detail) {
  const def = detail?.function?.definition;
  if (!def) return null;
  const body = def.body;
  const prompt = !body || body.kind === 'prompt';
  const payer = detail.function.paid_by || def.payers?.default || 'caller';
  const payerWord = payer === 'buyer' ? x('flow.paysBuyer') : payer === 'owner' ? x('flow.paysOwner') : payer === 'node' ? x('flow.paysNode') : x('flow.paysCaller');
  // A workflow the owner's side may read is drawn step by step; anyone else sees one step.
  const wf = body?.kind === 'workflow' && detail.workflow?.steps?.length ? stepGraph(detail.workflow) : null;
  const usesAi = prompt || (wf && wf.nodes.some((n) => n.lane === 'ai'));
  const lanes = [
    { id: 'you', title: x('flow.laneYou') },
    { id: 'node', title: 'AIMEAT', sub: x('flow.laneNodeSub') },
    ...(wf && wf.nodes.some((n) => n.lane === 'agent') ? [{ id: 'agent', title: x('flow.laneAgent') }] : []),
    ...(usesAi ? [{ id: 'ai', title: x('flow.laneAi'), sub: payerWord }] : []),
  ];
  const nodes = [{ id: 'in', lane: 'you', kind: 'event', title: x('flow.in'), sub: fieldLine(detail.inputSchema) || undefined }];
  // One step for the input's checks, so the run fits five columns: outside text is also searched for instructions to an AI.
  nodes.push({ id: 'check', lane: 'node', kind: 'auto', title: x('flow.checkIn'), sub: def.externalContent ? x('flow.guardSub') : undefined });
  const edges = [{ from: 'in', to: 'check' }];
  let lastWork;
  if (wf) {
    nodes.push(...wf.nodes);
    edges.push(...wf.edges, ...wf.firsts.map((to) => ({ from: 'check', to })));
    lastWork = wf.lasts;
  } else {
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
    edges.push({ from: 'check', to: 'work' });
    lastWork = ['work'];
  }
  nodes.push({ id: 'checkOut', lane: 'node', kind: 'auto', title: x('flow.checkOut'), sub: x('flow.checkOutSub') });
  edges.push(...lastWork.map((from) => ({ from, to: 'checkOut' })));
  // The answer stands in the last check's column, in the caller's lane, so the diagram fits an opened row.
  nodes.push({ id: 'out', lane: 'you', kind: 'event', title: x('flow.out'), sub: fieldLine(detail.outputSchema) || undefined, beside: 'checkOut' });
  edges.push({ from: 'checkOut', to: 'out' });
  return html`
    <${Box} name=${x('flow.k')}>
      <${WorkflowFlow} ariaLabel=${x('flow.aria', { name: shownName(g) })} lanes=${lanes} nodes=${nodes} edges=${edges} />
    <//>`;
}
