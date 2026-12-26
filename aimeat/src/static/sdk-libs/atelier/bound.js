/**
 * @file atelier/bound.js
 * @description The components that draw either what the app hands them or, with `from`, the app's data model.
 *   Each name is one call: `chart({ data })` as before, `chart({ from: model.sale, by: 'month' })` from the
 *   model. A spec without a collection goes to the plain component unchanged.
 * @structure form · calendar · plan · schedule · kanban · steps · statRow · chart · statusBand · callout ·
 *   queue · notices · map · graph · listDetail · sheetGrid
 * @usage import { chart } from './bound.js'; chart({ target: box, from: model.item, by: 'kind' });
 * @version-history
 *   v0.84.0 — 2026-12-26 — sheetGrid. schedule and calendar with `kinds`, `events`, `zone` or `repeats` draw events:
 *     repeats, a zone, several kinds, moving, and a day list when the box is narrow (events-week.js, events-month.js). A
 *     plain schedule({ data }) with `view`, `onMove`, `onResize`, `data.points` or `data.dayNames` takes the same body.
 *   v0.80.0 — 2026-12-25 — Initial; form, calendar and plan moved from index.js
 *     (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { isCollection } from './model-bind.js';
import { form as plainForm } from './form.js';
import { boundForm } from './model-form.js';
import { calendar as plainCalendar } from './anime-parts.js';
import { kanban as plainKanban, plan as plainPlan, schedule as plainSchedule, steps as plainSteps } from './planner.js';
import { boundCalendar, boundPlan } from './model-dates.js';
import { boundSchedule } from './model-week.js';
import { asksBody, asksEvents, eventWeek, plainWeek } from './events-week.js';
import { eventMonth } from './events-month.js';
import { boundKanban } from './model-board.js';
import { boundSteps } from './model-steps.js';
import { statRow as plainStatRow } from './hero.js';
import { chart as plainChart } from './chart.js';
import { statusBand as plainBand, callout as plainCallout } from './workbench.js';
import { boundStatRow, boundChart, boundBand, boundCallout, tilesFrom } from './model-figures.js';
import { queue as plainQueue } from './ops.js';
import { notices as plainNotices } from './flow-parts.js';
import { boundQueue, boundNotices, sourcesOf } from './model-waits.js';
import { map as plainMap } from './map.js';
import { boundMap } from './model-map.js';
import { graph as plainGraph } from './graph.js';
import { boundGraph } from './model-graph.js';
import { listDetail as plainListDetail } from './list.js';
import { boundListDetail } from './model-side.js';
import { sheetGrid as plainSheetGrid } from './sheet-grid.js';
import { boundSheetGrid } from './model-sheet.js';

/** Whether a spec names a collection of the data model. @param {any} spec */
const reads = (spec) => isCollection(spec && spec.from);

/** The declared form; with `from`, a record of the data model, which it stores itself (model-form.js). @param {any} spec */
export function form(spec) { return reads(spec) ? boundForm(spec) : plainForm(spec); }
/** The month grid; with `from`, the records on their days (model-dates.js), and with `kinds`, `events`, `zone` or `repeats` the events' month (events-month.js). @param {any} spec */
export function calendar(spec) { return asksEvents(spec) ? eventMonth(spec) : reads(spec) ? boundCalendar(spec, plainCalendar) : plainCalendar(spec); }
/** The time axis; with `from`, the records as stretches (model-dates.js). @param {any} spec */
export function plan(spec) { return reads(spec) ? boundPlan(spec, plainPlan) : plainPlan(spec); }
/** The week; with `from`, the records at their hours, and `by` gives a row to each room or person (model-week.js); with `kinds`, `events`, `zone` or `repeats` the events' week (events-week.js). @param {any} spec */
export function schedule(spec) {
  if (asksEvents(spec)) return eventWeek(spec);
  if (reads(spec)) return boundSchedule(spec, plainSchedule);
  return asksBody(spec) ? plainWeek(spec) : plainSchedule(spec);
}
/** The board; with `from`, a column for each state and a move that saves itself (model-board.js). @param {any} spec */
export function kanban(spec) { return reads(spec) ? boundKanban(spec, plainKanban) : plainKanban(spec); }
/** The stages; with `from` and `id`, where one record is and its next step (model-steps.js). @param {any} spec */
export function steps(spec) { return reads(spec) ? boundSteps(spec, plainSteps) : plainSteps(spec); }
/** The figures; with `from` on the row or on a tile, counted from the records (model-figures.js). @param {any} spec */
export function statRow(spec) { return reads(spec) || tilesFrom(spec).length ? boundStatRow(spec, plainStatRow) : plainStatRow(spec); }
/** The chart; with `from`, the records grouped `by` a field or a stretch of time (model-figures.js). @param {any} spec */
export function chart(spec) { return reads(spec) ? boundChart(spec, plainChart) : plainChart(spec); }
/** The band that says how things stand; with `from`, counted from the records (model-figures.js). @param {any} spec */
export function statusBand(spec) { return reads(spec) ? boundBand(spec, plainBand) : plainBand(spec); }
/** The note; with `from` and `where`, it stands while a record meets the condition (model-figures.js). @param {any} spec */
export function callout(spec) { return reads(spec) ? boundCallout(spec, plainCallout) : plainCallout(spec); }
/** The work queue; with `from`, what waits for the person, with its buttons (model-waits.js). @param {any} spec */
export function queue(spec) { return sourcesOf(spec) ? boundQueue(spec) : plainQueue(spec); }
/** The notices; with `from`, one for each record that meets a condition (model-waits.js). @param {any} spec */
export function notices(spec) { return sourcesOf(spec) ? boundNotices(spec, plainNotices) : plainNotices(spec); }
/** The map; with `from`, a pin for each record that has a place (model-map.js). @param {any} spec */
export function map(spec) { return reads(spec) ? boundMap(spec, plainMap) : plainMap(spec); }
/** The diagram of relations; with `from`, the records and the refs between them (model-graph.js). @param {any} spec */
export function graph(spec) { return sourcesOf(spec) ? boundGraph(spec, plainGraph) : plainGraph(spec); }
/** The list with its detail; with `from`, the records and the opened one beside them (model-side.js). @param {any} spec */
export function listDetail(spec) { return reads(spec) ? boundListDetail(spec, plainListDetail) : plainListDetail(spec); }
/** The editable grid; with `from`, the records as its rows, or with `id` and `list` the lines of one (model-sheet.js). @param {any} spec */
export function sheetGrid(spec) { return reads(spec) ? boundSheetGrid(spec, plainSheetGrid) : plainSheetGrid(spec); }
