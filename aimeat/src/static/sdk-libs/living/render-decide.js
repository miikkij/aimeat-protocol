/**
 * @file living/render-decide.js
 * @description WHAT A DECIDE NODE LOOKS LIKE ON THE SCREEN. One row: the label, where the node is
 *   in words (waiting, asking, moved, waiting for a person, not available and why), each answer
 *   with its confidence, and what the node gates and the thresholds in force, so a person sees on
 *   the screen what the decision record keeps.
 *
 *   A PROPOSAL UNDER THE THRESHOLD IS A QUESTION TO THE PERSON. The row then says what the model
 *   proposed and how sure it was, and offers one button per event the machine accepts now plus
 *   "keep the state". The proposed event is the primary button; the person's press goes through
 *   the runtime's resolve(), which moves the machine and records the verdict on the decision.
 *   When the model was not available or failed, the same buttons are offered without a proposal:
 *   the machine is moved by hand, which is the only honest way left to move it.
 *
 *   It lives beside render.js rather than inside it, for the 800-line ceiling and because it is the
 *   one drawn row with buttons that act.
 * @structure decideRow(host, spec) → { el, update, relabel }
 * @usage  import { decideRow } from './render-decide.js';
 * @version-history
 *   v0.9.0 — 2026-12-25 — A line and a link when the node did not record the person's answer, and a button
 *     that asks for the permission again after "Not now" (security review portion 57, decisions).
 *   v0.8.2 — 2026-10-01 — The removed sentence and the two-decimal number moved to
 *     decide/removed-line.js unchanged, so the Atelier kit's decision block says the same sentence
 *     from the same code. The row's output is the same.
 *   v0.8.1 — 2026-09-19 — A line that says what personal data was taken out before the text left.
 *   v0.8.0 — 2026-09-19 — Initial (living 0.8.0).
 */
import { el, clear } from './dom.js';
import { sayDecide } from './decide-words.js';
import { eventsAccepted } from './nodes/decide.js';
import { removedLine, twoDecimals as num } from '../decide/removed-line.js';

/**
 * @param {HTMLElement} host
 * @param {{ id: string, node: any, graph: any, label: () => string, langs: () => string[],
 *   resolve?: (id: string, choice: string) => void, reviewUrl?: () => string,
 *   permission?: { refused: (id: string) => boolean, ask: (id: string) => void } }} spec
 */
export function decideRow(host, spec) {
  const node = spec.node || {};
  const graph = spec.graph;
  const langs = spec.langs;
  const labelEl = el('span', { class: 'ak-living__note-label', text: spec.label() || spec.id });
  const statusEl = el('span', { class: 'ak-living__decide-status' });
  const reasonEl = el('p', { class: 'ak-living__decide-reason', hidden: true });
  const answersEl = el('dl', { class: 'ak-living__decide-answers' });
  const personEl = el('div', { class: 'ak-living__decide-person', hidden: true });
  const reviewEl = el('p', { class: 'ak-living__decide-reason', 'data-living-review': '', hidden: true });
  const allowEl = el('button', {
    type: 'button', class: 'ak-btn ak-btn--outline ak-living__allow', hidden: true,
    on: { click: function () { if (spec.permission) spec.permission.ask(spec.id); } },
  });
  const removedEl = el('p', { class: 'ak-living__decide-removed', hidden: true });
  const gatesEl = el('p', { class: 'ak-living__decide-gates' });
  const root = el('div', { class: 'ak-living__decide', 'data-living-node': spec.id }, [
    labelEl, statusEl, reasonEl, allowEl, answersEl, removedEl, personEl, reviewEl, gatesEl,
  ]);
  host.appendChild(root);

  function update() {
    const status = String(graph.valueOf(spec.id) || '');
    const f = graph.fieldsOf(spec.id) || {};
    root.setAttribute('data-decide', status || 'idle');
    statusEl.textContent = sayDecide('status.' + status, langs());
    const reason = String(f.reason || '');
    reasonEl.textContent = reason;
    reasonEl.hidden = !reason;
    allowEl.hidden = !(spec.permission && spec.permission.refused(spec.id));
    allowEl.textContent = sayDecide('allow', langs());

    // THE CHOICE COUNTED, AND THE REVIEW DID NOT. The node refuses a review by the app that asked for the
    // decision itself, so the decision still waits for the owner on their own page.
    clear(reviewEl);
    reviewEl.hidden = String(f.review || '') !== 'refused';
    if (!reviewEl.hidden) {
      reviewEl.appendChild(el('span', { text: sayDecide('reviewRefused', langs()) + ' ' }));
      const href = spec.reviewUrl ? String(spec.reviewUrl() || '') : '';
      if (href) reviewEl.appendChild(el('a', { href: href, target: '_blank', rel: 'noopener', text: sayDecide('reviewOpen', langs()) }));
    }

    clear(answersEl);
    for (const q of Object.keys(node.questions || {})) {
      const v = f[q];
      if (v === '' || v == null) continue;
      const conf = f[q + '.confidence'];
      const shown = typeof v === 'number' ? num(v) : String(v);
      answersEl.appendChild(el('dt', { text: q }));
      answersEl.appendChild(el('dd', { text: conf === '' || conf == null ? shown : shown + ' (' + num(conf) + ')' }));
    }
    answersEl.hidden = !answersEl.firstChild;

    // WHAT NEVER LEFT. The text on the screen is the person's own and stays as written; the node
    // takes personal data out of the copy that goes to the model, and this line is the only place
    // that is visible. Drawn only once there is an answer to say it about.
    removedEl.hidden = f.removed === '' || f.removed == null;
    if (!removedEl.hidden) {
      removedEl.textContent = removedLine(
        function (kind) { return f['removed.' + kind]; },
        function (key) { return sayDecide(key, langs()); },
      );
    }

    clear(personEl);
    const byHand = status === 'unavailable' || status === 'failed';
    personEl.hidden = status !== 'person' && !byHand;
    if (!personEl.hidden && node.machine) {
      const pending = String(f.pending || '');
      const conf = f[String(node.event) + '.confidence'];
      const t = (node.thresholds || {})[String(node.event)];
      const machine = graph.nodeOf(String(node.machine)) || {};
      const accepted = eventsAccepted(machine, String(graph.valueOf(String(node.machine)) || ''));
      personEl.appendChild(el('p', {
        text: byHand ? sayDecide('byHand', langs())
          : accepted.indexOf(pending) >= 0
            ? sayDecide('proposal', langs(), { event: pending, conf: num(conf), t: num(Number(t)) })
            : sayDecide('proposalNone', langs()),
      }));
      const row = el('div', { class: 'ak-living__decide-actions' });
      const ordered = accepted.indexOf(pending) >= 0
        ? [pending].concat(accepted.filter(function (e) { return e !== pending; }))
        : accepted;
      ordered.forEach(function (event, i) {
        row.appendChild(el('button', {
          type: 'button', class: i === 0 && event === pending ? 'ak-btn ak-btn--primary' : 'ak-btn',
          'data-event': event,
          text: sayDecide(byHand ? 'step' : 'confirm', langs(), { event: event }),
          on: { click: function () { if (spec.resolve) spec.resolve(spec.id, event); } },
        }));
      });
      row.appendChild(el('button', {
        type: 'button', class: 'ak-btn ak-btn--ghost', 'data-event': '',
        text: sayDecide('keep', langs()),
        on: { click: function () { if (spec.resolve) spec.resolve(spec.id, ''); } },
      }));
      personEl.appendChild(row);
    }

    const ts = Object.entries(node.thresholds || {}).map(function (e) { return e[0] + ' ' + num(Number(e[1])); });
    gatesEl.textContent = sayDecide('gates', langs()) + ': ' + String(node.gates || '')
      + (ts.length ? ' · ' + sayDecide('thresholds', langs()) + ': ' + ts.join(', ') : '');
  }
  update();

  return {
    el: root,
    update: update,
    relabel() {
      const words = spec.label() || spec.id;
      if (labelEl.textContent !== words) labelEl.textContent = words;
      update();
    },
  };
}
