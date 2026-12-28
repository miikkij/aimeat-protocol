/**
 * @file atelier-2/model-tour.js
 * @description The introduction and the tour an app has when it writes neither: both come from its data model. The
 *   introduction says what the app is for and how one thing moves through it. The tour opens the main pages one
 *   after another and says what each is for.
 * @structure introductionOf(model, title) · tourOf({ model, title, pages, open, page })
 * @usage app({ introduction: introductionOf(model, 'Team Tasks'), tour: tourOf({ … }) });
 * @version-history
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { tour } from '../atelier/tour.js';
import { stageField } from '../atelier/model-steps.js';
import { t2, inEach, said, blockOf } from './words.js';

/** How many kinds the tour shows. */
const MOST_KINDS = 2;

/** What the app is, from the block: null when the block says nothing of it. @param {any} model @param {any} title */
export function introductionOf(model, title) {
  const block = blockOf();
  if (!block.what) return null;
  const flow = model.kinds.map(function (/** @type {string} */ k) { return model[k]; }).find(function (/** @type {any} */ c) { return c.moves().length && !c.raw.place; });
  const field = flow && stageField(flow);
  return {
    title: title, lead: function () { return said(block.what); }, goodFor: block.usedFor ? [function () { return said(block.usedFor); }] : [],
    stagesTitle: flow ? function () { return flow.label; } : undefined,
    stages: field ? function () { return (flow.fields[field].options || []).filter(function (/** @type {any} */ o) { return !o.off; }).map(function (/** @type {any} */ o) { return { title: o.label }; }); } : [],
  };
}

/**
 * A short tour of the main pages. It opens each page as it comes to it, and leaves out one that cannot be opened,
 * such as the pages of a project before the first project.
 * @param {{ model: any, title: any, pages: string[], open: (page: string) => void, page: () => string, words: Record<string, string> }} ctx
 *   `words` names the text of a page that is not a kind
 */
export function tourOf(ctx) {
  const kinds = ctx.pages.filter(function (p) { return ctx.model.kinds.includes(p); });
  const flows = kinds.filter(function (k) { return ctx.model[k].moves().length; });
  const shown = (flows.length ? flows : kinds).slice(0, MOST_KINDS);
  const steps = ctx.pages.filter(function (p) { return ctx.words[p] || shown.includes(p); }).map(function (p) {
    const col = ctx.words[p] ? null : ctx.model[p];
    return {
      data: { page: p },
      // Read when the step is shown, so it is in the language of that moment.
      get title() { return heading() || ''; },
      get text() { return col ? t2('tourKind', { what: col.plural }) + (said(col.raw.why) ? ' ' + said(col.raw.why) : '') : t2(ctx.words[p]); },
      target: function () { return ctx.page() === p ? document.querySelector('.ak-page__title') : null; },
    };
  });
  const heading = function () { const h = document.querySelector('.ak-page__title'); return h && h.textContent; };
  if (steps.length < 2) return false;
  let from = '';
  return tour({
    tours: [{ id: 'start', title: inEach('tourTitle', function () { return { app: said(ctx.title) }; }), version: 1, steps: /** @type {any} */ (steps) }],
    onStep: function (/** @type {any} */ step) { from = from || ctx.page(); if (ctx.page() !== step.data.page) ctx.open(step.data.page); },
    onDone: function () { if (from) ctx.open(from); from = ''; },
  });
}
