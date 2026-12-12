/**
 * @file public/components/WorkflowFlow.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow as a lane diagram: one lane per doer, stacked top to bottom with a label
 *   column on the left (the lane's name in the small coral uppercase label, a dim line under it), each
 *   step a box in its doer's lane, arrows between steps with a bold short word on a paper plate, and a
 *   legend under the diagram. An agent's step is a white box in an ink frame, a step for a person a sun
 *   box, a workspace event (the start, the end) an ink box with light words; a dashed arrow is a
 *   question that moves on to someone else. The page passes data only; the component computes the
 *   layout (column from the arrows, row from the lane, sub-rows when two steps share a cell) and draws
 *   it in one svg whose box words sit in foreignObject so they wrap. Its look is
 *   css/components/workflow-flow.css (its own class names, .workflow-flow-*).
 * @structure WorkflowFlow({ ariaLabel, lanes, nodes, edges, legend }) · layoutWorkflowFlow({ lanes, nodes, edges })
 * @usage html`<${WorkflowFlow} ariaLabel=${t('wf.flow')} lanes=${[{ id: 'ws', title: 'Workspace' }]}
 *          nodes=${[{ id: 'a', lane: 'ws', kind: 'event', title: 'Invoice arrives' }]} edges=${[]} />`
 * @version-history
 *   v1.2.0 — 2026-12-12 — A node's `href` (with `hrefTitle`) makes its title a link that opens in a new
 *     tab (.workflow-flow-link): a step of an AI function's diagram opens the function it calls. Additive.
 *   v1.1.1 — 2026-12-05 — A person's step and its swatch take the sun from poster.css (.poster-chip--sun); the look is unchanged.
 *   v1.1.0 — 2026-12-05 — Drawn at its own size (one unit is one pixel) with a tighter grid, so the words stay readable and a wide diagram scrolls; a step may stand in another step's column (`beside`: the start over the first step, a question that moved on under its question).
 *   v1.0.0 — 2026-12-05 — Initial: the lane diagram the developer approved in a design canvas.
 */
import { h } from 'preact';
import { useId } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

// The diagram is drawn at its own size: one svg user unit is one CSS pixel, so the words keep the
// sizes the sheet gives them, and a diagram wider than the page scrolls sideways. Five columns fit
// the main column of a Settings & Controls page.
/** Width of the label column on the left, in svg user units. */
export const FLOW_LABEL_W = 100;
/** Width of one column. */
export const FLOW_CELL_W = 131;
/** Height of one sub-row of a lane. */
export const FLOW_CELL_H = 116;
/** Width of a step's box. */
export const FLOW_BOX_W = 118;
/** Height of a step's box. */
export const FLOW_BOX_H = 92;
/** Space on the right of the last column. */
const PAD_R = 0;
/** Size of the plate an arrow's word sits on. */
const PLATE_W = 128;
const PLATE_H = 18;
/** Space between an arrow's line and the word beside it. */
const PLATE_GAP = 5;

/**
 * @typedef {{ id: string, title: any, sub?: any }} FlowLane
 * @typedef {{ word: any, tone?: 'fine'|'attention'|'danger'|'off' }} FlowState
 * @typedef {{ id: string, lane: string, kind: 'event'|'auto'|'human', title: any, sub?: any, num?: any,
 *   after?: string[], beside?: string, state?: FlowState, href?: string, hrefTitle?: string }} FlowNode
 * @typedef {{ from: string, to: string, label?: any, dashed?: boolean }} FlowEdge
 * @typedef {{ kind: 'event'|'auto'|'human', label: any }} FlowLegendItem
 * @typedef {{ node: FlowNode, col: number, x: number, y: number }} FlowBox
 * @typedef {{ edge: FlowEdge, d: string, lx: number, ly: number, anchor: 'start'|'end'|'middle' }} FlowPath
 * @typedef {{ lane: FlowLane, y: number, h: number }} FlowLaneBand
 */

/**
 * The columns: 0 with no incoming arrow, else 1 + the largest column of the steps with an arrow into it.
 * Dashed arrows do not count; an arrow that closes a cycle (back to a step on the current walk from a
 * source) is skipped, so the step it returns to keeps the column it was first given.
 * @param {FlowNode[]} nodes
 * @param {FlowEdge[]} edges
 * @returns {Map<string, number>}
 */
function columns(nodes, edges) {
  /** @type {Map<string, string[]>} */
  const out = new Map(nodes.map((n) => [n.id, []]));
  /** @type {Set<string>} the steps that stand in another step's column: they and their arrows decide no column */
  const beside = new Set(nodes.filter((n) => n.beside && out.has(n.beside)).map((n) => n.id));
  /** @type {Set<string>} */
  const hasIn = new Set();
  for (const e of edges) {
    if (e.dashed || beside.has(e.from) || beside.has(e.to) || !out.has(e.from) || !out.has(e.to) || e.from === e.to) continue;
    out.get(e.from)?.push(e.to);
    hasIn.add(e.to);
  }
  /** @type {Map<string, number>} */
  const col = new Map();
  /** @type {Set<string>} the steps on the current walk; an arrow back into one closes a cycle and is skipped */
  const path = new Set();
  /** @param {string} id @param {number} c */
  const walk = (id, c) => {
    const known = col.get(id);
    if (path.has(id) || (known !== undefined && known >= c)) return;
    col.set(id, c);
    path.add(id);
    for (const t of out.get(id) || []) walk(t, c + 1);
    path.delete(id);
  };
  // Sources first, in the order given; then any step left inside a cycle with no source.
  for (const n of nodes) if (!beside.has(n.id) && !hasIn.has(n.id)) walk(n.id, 0);
  for (const n of nodes) if (!beside.has(n.id) && !col.has(n.id)) walk(n.id, 0);
  for (const n of nodes) if (beside.has(n.id)) col.set(n.id, col.get(/** @type {string} */ (n.beside)) || 0);
  return col;
}

/**
 * An arrow's path between two boxes, and where its word sits.
 * @param {FlowBox} a
 * @param {FlowBox} b
 * @returns {{ d: string, lx: number, ly: number, anchor: 'start'|'end'|'middle' }}
 */
function route(a, b) {
  const gapX = (FLOW_CELL_W - FLOW_BOX_W) / 2;
  const gapY = (FLOW_CELL_H - FLOW_BOX_H) / 2;
  const acx = a.x + FLOW_BOX_W / 2;
  const bcx = b.x + FLOW_BOX_W / 2;
  /** @type {Array<[number, number]>} */
  let pts;
  if (b.col > a.col) {
    const sx = a.x + FLOW_BOX_W;
    const sy = a.y + FLOW_BOX_H / 2;
    const tx = b.x;
    const ty = b.y + FLOW_BOX_H / 2;
    const mx = tx - gapX;
    pts = sy === ty ? [[sx, sy], [tx, ty]] : [[sx, sy], [mx, sy], [mx, ty], [tx, ty]];
  } else if (b.col === a.col) {
    pts = b.y >= a.y
      ? [[acx, a.y + FLOW_BOX_H], [bcx, b.y]]
      : [[acx, a.y], [bcx, b.y + FLOW_BOX_H]];
  } else if (b.y > a.y) {
    const cy = b.y - gapY;
    pts = [[acx, a.y + FLOW_BOX_H], [acx, cy], [bcx, cy], [bcx, b.y]];
  } else if (b.y < a.y) {
    const cy = b.y + FLOW_BOX_H + gapY;
    pts = [[acx, a.y], [acx, cy], [bcx, cy], [bcx, b.y + FLOW_BOX_H]];
  } else {
    const cy = a.y + FLOW_BOX_H + gapY;
    pts = [[acx, a.y + FLOW_BOX_H], [acx, cy], [bcx, cy], [bcx, b.y + FLOW_BOX_H]];
  }
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  // An arrow that changes lane on its way to a later column carries its word where it leaves the
  // source's row: the band between two rows holds no box, so the word covers none.
  // The word starts at the arrow's line and runs over the next column's band.
  if (b.col > a.col && pts.length === 4) {
    return { d, lx: pts[1][0], ly: pts[2][1] > pts[1][1] ? a.y + FLOW_BOX_H + gapY : a.y - gapY, anchor: 'start' };
  }
  // An arrow straight up or down inside one column carries its word on the other side of its line,
  // so the two kinds of word do not meet in the same band.
  if (b.col === a.col) return { d, lx: pts[0][0], ly: (pts[0][1] + pts[1][1]) / 2, anchor: 'end' };
  // The word sits on the longer of the first two segments, so a short stub never hides it.
  let seg = 0;
  if (pts.length > 2) {
    const len = (/** @type {number} */ i) => Math.abs(pts[i + 1][0] - pts[i][0]) + Math.abs(pts[i + 1][1] - pts[i][1]);
    seg = len(1) > len(0) ? 1 : 0;
  }
  return { d, lx: (pts[seg][0] + pts[seg + 1][0]) / 2, ly: (pts[seg][1] + pts[seg + 1][1]) / 2, anchor: 'middle' };
}

/**
 * The layout: lane bands, boxes, arrow paths and the viewBox size, all in svg user units.
 * @param {{ lanes?: FlowLane[], nodes?: FlowNode[], edges?: FlowEdge[] }} props
 * @returns {{ width: number, height: number, bands: FlowLaneBand[], boxes: FlowBox[], paths: FlowPath[] }}
 */
export function layoutWorkflowFlow({ lanes = [], nodes = [], edges }) {
  const laneIds = new Set(lanes.map((l) => l.id));
  const placed = nodes.filter((n) => laneIds.has(n.lane));
  const ids = new Set(placed.map((n) => n.id));
  /** @type {FlowEdge[]} */
  const arrows = (edges && edges.length ? edges : placed.flatMap((n) => (n.after || []).map((p) => ({ from: p, to: n.id }))))
    .filter((e) => ids.has(e.from) && ids.has(e.to));
  const col = columns(placed, arrows);
  /** @type {Map<string, number>} */
  const cellCount = new Map();
  /** @type {Map<string, number>} */
  const subRow = new Map();
  /** @type {Map<string, number>} */
  const laneRows = new Map();
  for (const n of placed) {
    const cell = `${n.lane}\u0000${col.get(n.id)}`;
    const k = cellCount.get(cell) || 0;
    cellCount.set(cell, k + 1);
    subRow.set(n.id, k);
    laneRows.set(n.lane, Math.max(laneRows.get(n.lane) || 1, k + 1));
  }
  /** @type {FlowLaneBand[]} */
  const bands = [];
  /** @type {Map<string, number>} */
  const laneTop = new Map();
  let y = 0;
  for (const lane of lanes) {
    const hgt = (laneRows.get(lane.id) || 1) * FLOW_CELL_H;
    bands.push({ lane, y, h: hgt });
    laneTop.set(lane.id, y);
    y += hgt;
  }
  const maxCol = placed.reduce((m, n) => Math.max(m, col.get(n.id) || 0), 0);
  /** @type {FlowBox[]} */
  const boxes = placed.map((n) => {
    const c = col.get(n.id) || 0;
    return {
      node: n, col: c,
      x: FLOW_LABEL_W + c * FLOW_CELL_W + (FLOW_CELL_W - FLOW_BOX_W) / 2,
      y: (laneTop.get(n.lane) || 0) + (subRow.get(n.id) || 0) * FLOW_CELL_H + (FLOW_CELL_H - FLOW_BOX_H) / 2,
    };
  });
  const byId = new Map(boxes.map((b) => [b.node.id, b]));
  /** @type {FlowPath[]} */
  const paths = [];
  for (const e of arrows) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b || a === b) continue;
    paths.push({ edge: e, ...route(a, b) });
  }
  return { width: FLOW_LABEL_W + (maxCol + 1) * FLOW_CELL_W + PAD_R, height: Math.max(y, FLOW_CELL_H), bands, boxes, paths };
}

/**
 * @param {{ ariaLabel?: string, lanes?: FlowLane[], nodes?: FlowNode[], edges?: FlowEdge[], legend?: FlowLegendItem[] }} props
 */
export function WorkflowFlow({ ariaLabel, lanes = [], nodes = [], edges, legend = [] }) {
  const uid = useId();
  const arrowId = `workflow-flow-arrow-${uid}`;
  const { width, height, bands, boxes, paths } = layoutWorkflowFlow({ lanes, nodes, edges });
  return html`
    <figure class="workflow-flow">
      <div class="workflow-flow-scroll">
        <svg class="workflow-flow-svg" width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} role="img" aria-label=${ariaLabel}>
          <defs>
            <marker id=${arrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path class="workflow-flow-arrowhead" d="M0 0 L10 5 L0 10 z" />
            </marker>
          </defs>
          ${bands.map((b, i) => html`
            <g key=${b.lane.id}>
              <rect class=${i % 2 ? 'workflow-flow-lane workflow-flow-lane--alt' : 'workflow-flow-lane'} x="0" y=${b.y} width=${width} height=${b.h} />
              <line class="workflow-flow-rule" x1="0" x2=${width} y1=${b.y + b.h} y2=${b.y + b.h} />
              <foreignObject x="0" y=${b.y} width=${FLOW_LABEL_W} height=${b.h}>
                <div class="workflow-flow-lanelabel">
                  <span class="workflow-flow-lanetitle">${b.lane.title}</span>
                  ${b.lane.sub ? html`<span class="workflow-flow-lanesub">${b.lane.sub}</span>` : null}
                </div>
              </foreignObject>
            </g>`)}
          <line class="workflow-flow-rule" x1="0" x2=${width} y1="0" y2="0" />
          ${paths.map((p, i) => html`
            <path key=${`e${i}`} class=${p.edge.dashed ? 'workflow-flow-edge workflow-flow-edge--dashed' : 'workflow-flow-edge'}
              d=${p.d} marker-end=${`url(#${arrowId})`} />`)}
          ${boxes.map((b) => {
            const n = b.node;
            const tone = n.state ? ` workflow-flow-box--${n.state.tone || 'off'}` : '';
            return html`
              <foreignObject key=${n.id} x=${b.x} y=${b.y} width=${FLOW_BOX_W} height=${FLOW_BOX_H}>
                <div class=${`workflow-flow-box workflow-flow-box--${n.kind || 'auto'}${n.kind === 'human' ? ' poster-chip--sun' : ''}${tone}`}>
                  <b class="workflow-flow-title">${n.num !== undefined && n.num !== null && n.num !== '' ? html`<span class="workflow-flow-num">${n.num}</span> ` : null}${n.href
                    ? html`<a class="workflow-flow-link" href=${n.href} target="_blank" rel="noopener" title=${n.hrefTitle}>${n.title}</a>`
                    : n.title}</b>
                  ${n.sub ? html`<span class="workflow-flow-sub">${n.sub}</span>` : null}
                  ${n.state ? html`<span class="workflow-flow-state">${n.state.word}</span>` : null}
                </div>
              </foreignObject>`;
          })}
          ${paths.filter((p) => p.edge.label).map((p, i) => html`
            <foreignObject key=${`l${i}`} x=${p.anchor === 'start' ? p.lx + PLATE_GAP : p.anchor === 'end' ? p.lx - PLATE_W - PLATE_GAP : p.lx - PLATE_W / 2}
              y=${p.ly - PLATE_H / 2} width=${PLATE_W} height=${PLATE_H}>
              <div class=${`workflow-flow-plate workflow-flow-plate--${p.anchor}`}><span>${p.edge.label}</span></div>
            </foreignObject>`)}
        </svg>
      </div>
      ${legend.length ? html`
        <figcaption class="workflow-flow-legend">
          ${legend.map((l, i) => html`
            <span class="workflow-flow-key" key=${i}><span class=${`workflow-flow-swatch workflow-flow-swatch--${l.kind}${l.kind === 'human' ? ' poster-chip--sun' : ''}`}></span>${l.label}</span>`)}
        </figcaption>` : null}
    </figure>`;
}

export default WorkflowFlow;
