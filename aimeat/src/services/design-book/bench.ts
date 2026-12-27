/**
 * @file src/services/design-book/bench.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The GUARANTEE BENCH, automated (TARGET-074): a Design Book part rendered in a real
 *   headless browser at three viewports, with the guarantees MEASURED — horizontal overflow zero,
 *   something actually painted, every control at the touch minimum — and the numbers stored on
 *   the part's bench field. "Ajetaan, ei luvata": what the propose-time validator proves about
 *   the DATA, this proves about the RENDER.
 *
 *   NO NEW ROUTE SERVES THE PAGE. The bench builds a self-contained HTML page in memory (the kit
 *   from this node's own /v1/libs and /lib URLs, the part's body rendered by the same mosaic
 *   every app uses, demo rows shaped per component exactly like the gallery's preview) and hands
 *   it to the browser by fulfilling the document request — the screenshot capturer's own trick,
 *   through the same shared renderer (one headless-browser story on the node, not two).
 *
 *   A NODE WITH NO BROWSER ANSWERS WITH WORDS. withHeadlessContext returns null where no
 *   Chromium/Edge/Chrome exists; the bench then reports ran:false with the reason, and the part's
 *   record is left untouched — an unavailable bench is not a passed bench.
 * @structure BENCH_VIEWPORTS · runPartBench(storage, config, id) → DesignBookBenchResult
 * @usage
 *   const result = await runPartBench(storage, config, 'leiska-cover');
 * @version-history
 *   v1.8.2 — 2026-12-26 — The stamp is written on the version that was read, with the visibility the
 *     part's reach and status give: it stored every benched part public, a kit kept to its owner and a
 *     part in proposal too (security review portion 84).
 *   v1.8.1 — 2026-12-25 — The bench gives the storage, so the operator is told when the browser runs
 *     without its sandbox (security review, decisions of portions 53 and 54).
 *   v1.8.0 — 2026-10-29 — ornaments_drawn (ornament drawings with a box and a shape in them); an
 *     ORNAMENT part passes only when every viewport drew its figure.
 *   v1.7.2 — 2026-10-27 — One bench holds a node-wide headless slot for its six launches; a busy node
 *     answers ran:false with words (services/headless-slots.ts; secaudit2026oct26). The viewport loop
 *     moved unchanged into measureAtViewports.
 *   v1.7.1 — 2026-10-08 — The browser bench's rewrite of a part keeps the part's provenance record
 *     (aiprov E2): the bench result is the node's note on the part, not new writing in it.
 *   v1.7.0 — 2026-10-05 — The bench page's requests go through the headless browser's guard
 *     (headless-network.ts) and serveDocumentOnce, not the browser's own network (secaudit 2026-10,
 *     SSRF-1): a part's CSS or HTML is somebody's writing, and it ran on the node's machine.
 *   v1.6.2 — 2026-09-26 — The part is read as stored (storedPart): a component is benched again as its
 *     page is built, and one that no longer passes renders as the bench's reason.
 *   v1.6.1 — 2026-09-20 — A genre that grew out of an app is not run here, and the answer says why.
 *   v1.6.0 — 2026-09-08 — Check 40px phone controls, clipped content and small text in both
 *     themes. JavaScript errors fail the render; old bench stamps remain historical.
 *   v1.5.0 — 2026-09-05 — Two more counts: fx_applied (elements wearing an effect, with a box)
 *     and fx_running (animations still running on one after the settle, pseudo-element drifts
 *     excluded); an EFFECT part passes when it is worn and at rest, or, as a pass over the
 *     layer, when the layer painted (wish-atelier-post-process-effects, stage 5).
 *   v1.4.0 — 2026-09-05 — Two counts join the measurements: ambient_layers (layers with a box)
 *     and ambient_painted (those that stamped their first frame), and an AMBIENT part passes
 *     only when every viewport painted one. Counts, never pixels: a low-alpha layer over the
 *     ground is not reliably non-blank through getImageData, and a shader canvas would need
 *     its drawing buffer kept. The settle stays at 1200 ms because the layer paints its first
 *     frame synchronously at mount (wish-atelier-ambient-visuals).
 *   v1.3.1 — 2026-09-02 — The "no browser here" sentence comes from screenshot-capture
 *     (NO_HEADLESS_BROWSER), so this bench and the app playtest say the same thing.
 *   v1.3.0 — 2026-08-30 — The page builder moved whole to preview.ts (pure extraction:
 *     DEMO_LAYOUT_FOR_TOKENS, renderableBodyFor, benchPageHtml) so the gallery's preview route
 *     and this bench render the SAME page — one implementation, per the copied-logic rule.
 *   v1.2.0 — 2026-08-28 — Three production lessons in one: the page loads from the node's own
 *     LOOPBACK (a server often cannot reach its own public hostname from inside, and the first
 *     prod run proved it), readiness is domcontentloaded + settle (a slow remote hero image must
 *     never time the bench out), and a render-time failure answers ran:false WITH THE REAL
 *     REASON instead of a 500 — a crash is not a contract answer.
 *   v1.1.0 — 2026-08-28 — The new kinds meet the browser: a look or motion part is benched by
 *     rendering the DEMO arrangement wearing its token sheet (an override that breaks the render
 *     is caught here, not shipped), and an illustration answers ran:false with the reason — its
 *     bench is the field validation at propose time.
 *   v1.0.0 — 2026-08-28 — Initial (TARGET-074, the guarantee bench automated).
 */
import { DESIGN_BOOK_GEOMETRY_JS } from './internal/measure.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { withHeadlessContext, NO_HEADLESS_BROWSER } from '../headless/screenshot-capture.js';
import { takeHeadlessSlot, HEADLESS_BUSY_MESSAGE } from '../headless/slots.js';
import { serveDocumentOnce, type HeadlessRoutable } from '../headless/network.js';
import { updateMemoryRecord } from '../record-cas.js';
import { DesignBookService, noSuchPart, partKey, type DesignBookPart } from './service.js';
import { kitVisibility } from './kit.js';
import { renderableBodyFor, benchPageHtml } from './preview.js';
import { isGrownGenreBody } from './grown-genre.js';

export const BENCH_VIEWPORTS = [
  { id: '390x844', width: 390, height: 844 },
  { id: '1280x900', width: 1280, height: 900 },
  { id: '1280x460', width: 1280, height: 460 },
] as const;

const PAGE_TIMEOUT_MS = 20_000;
const SETTLE_MS = 1_200;

export interface BenchViewportResult {
  viewport: string;
  theme?: string;
  clipped_content?: number;
  text_below_min?: number;
  console_errors?: number;
  reduced_motion_animations?: number;
  overflow_px: number;
  units_rendered: number;
  controls_below_touch_min: number;
  /** Ambient layers on the page with a box, and those that stamped their first frame. Absent
   *  on results stamped before 2026-09-05. */
  ambient_layers?: number;
  ambient_painted?: number;
  /** Elements wearing an effect with a box, and animations still running on one of them after
   *  the settle (a moment that did not finish). Absent on results stamped before 2026-09-05. */
  fx_applied?: number;
  fx_running?: number;
  /** Ornament drawings with a box and something drawn in them. Absent on results stamped before 2026-10-29. */
  ornaments_drawn?: number;
}

export interface DesignBookBenchResult {
  ran: boolean;
  reason?: string;
  passed?: boolean;
  viewports?: BenchViewportResult[];
  at: string;
}

/** The slice of the Playwright page surface the bench drives; playwright-core stays lazy. */
interface BenchPage extends HeadlessRoutable {
  goto(u: string, o: unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T>(fn: string): Promise<T>;
  close(): Promise<void>;
  on(event: 'pageerror', callback: () => void): void;
  on(event: 'console', callback: (message: { type(): string }) => void): void;
  emulateMedia(options: { reducedMotion: 'reduce' }): Promise<void>;
}

/** The in-page measurements, one string so the lazy page surface needs no function serializer. */
const MEASURE_JS = `(() => {
  const doc = document.documentElement;
  const overflow = doc.scrollWidth - doc.clientWidth;
  const units = document.querySelectorAll('.ak-mosaic__unit, .ak-mosaic__band > *, main > *').length;
  const { smallControls, clippedContent, smallText } = ${DESIGN_BOOK_GEOMETRY_JS};
  // The ambient layer stamps data-ak-ambient-painted in the tick it first draws; a layer whose
  // preset is none has no box and is not counted.
  let ambientLayers = 0;
  let ambientPainted = 0;
  for (const el of document.querySelectorAll('[data-ak-ambient]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    ambientLayers++;
    if (el.getAttribute('data-ak-ambient-painted') === '1') ambientPainted++;
  }
  // Effects: elements wearing one (the kit's base class) with a box, and animations still
  // running on one of them — a moment that did not finish, a keyframe that loops. An animation
  // on a pseudo-element is one of the kit's two allowed drifts, never an effect's.
  let fxApplied = 0;
  for (const el of document.querySelectorAll('.ak-fx')) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) fxApplied++;
  }
  let fxRunning = 0;
  for (const a of document.getAnimations()) {
    const eff = a.effect;
    const target = eff && eff.target;
    if (a.playState !== 'running' || !target || eff.pseudoElement) continue;
    // The hero picture's slow drift is the band's own life, the same animation the mesh pseudo
    // runs (excluded above as a pseudo-element). It was never counted while an effect collapsed
    // the picture to 0 x 0 (effects.css, 2026-09-20); with a box it is, and it is not the effect.
    if (a.animationName === 'ak-hero-drift') continue;
    if (target.closest && target.closest('.ak-fx')) fxRunning++;
  }
  // Ornaments: a drawing of the kit's ornament figures with a box and at least one shape in it.
  let ornamentsDrawn = 0;
  for (const svg of document.querySelectorAll('.ak-orn-svg')) {
    const r = svg.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && svg.querySelector('path, circle, rect')) ornamentsDrawn++;
  }
  return { overflow, units, smallControls, clippedContent, smallText, ambientLayers, ambientPainted, fxApplied, fxRunning, ornamentsDrawn };
})()`;

/** What MEASURE_JS answers. */
interface Measured {
  overflow: number; units: number; smallControls: number; ambientLayers: number; ambientPainted: number;
  fxApplied: number; fxRunning: number; clippedContent: number; smallText: number; ornamentsDrawn: number;
}

/**
 * Render one part at the three bench viewports and measure the guarantees. Reads the part through
 * the service (a part that does not exist refuses there); writes NOTHING here — the caller
 * decides whether and where the result lands.
 */
export async function runPartBench(
  storage: Storage, config: AimeatConfig, id: string,
): Promise<DesignBookBenchResult> {
  const book = new DesignBookService(storage, config);
  const part = await book.storedPart(id);
  // A genre that grew out of an app is a stranger's page with script in it. This bench loads a
  // page from the node's own loopback origin, so it does not run that one (grown-genre.ts).
  if (part.kind === 'genre' && isGrownGenreBody(part.body)) {
    return {
      ran: false,
      reason: 'This genre is somebody\'s published app, and the node does not run an app\'s script on its own origin. What earned it a place in the Design Book is its owner\'s word, answered when it was proposed.',
      at: new Date().toISOString(),
    };
  }
  const renderable = renderableBodyFor(part);
  if (renderable === null) {
    return {
      ran: false,
      reason: 'An illustration style has nothing of its own to render — it is proven by its field bench at propose time.',
      at: new Date().toISOString(),
    };
  }
  const html = benchPageHtml(renderable);
  // The page's kit assets are RELATIVE, and they resolve against this address — so it points at
  // the node's own loopback, not its public URL: a server often cannot reach its own public
  // hostname from inside (hairpin NAT), and the bench must not depend on that.
  const url = `http://127.0.0.1:${config.port}/v1/designbook/${encodeURIComponent(id)}/bench-page`;
  const at = new Date().toISOString();

  // One node-wide headless slot for the six launches below, shared with the on-demand screenshots
  // (services/headless/slots.ts; secaudit2026oct26). A busy node answers ran:false with words.
  const slot = takeHeadlessSlot(config);
  if (!slot) return { ran: false, reason: HEADLESS_BUSY_MESSAGE, at };
  try {
    return await measureAtViewports(storage, config, part, html, url, at);
  } finally {
    slot.release();
  }
}

/** The two themes at the three bench viewports, one browser each, measured and judged (moved unchanged out of runPartBench). */
async function measureAtViewports(
  storage: Storage, config: AimeatConfig, part: Awaited<ReturnType<DesignBookService['storedPart']>>, html: string, url: string, at: string,
): Promise<DesignBookBenchResult> {
  const viewports: BenchViewportResult[] = [];
  for (const theme of ['light', 'dark']) for (const vp of BENCH_VIEWPORTS) {
    let consoleErrors = 0;
    let reducedMotionAnimations = 0;
    // A render-time failure (the page never loads, the browser dies mid-run) is part of the
    // CONTRACT, not an exception: the bench answers ran:false WITH THE REAL REASON, because a
    // 500 tells the operator nothing and an unavailable bench is never a passed bench.
    let measured: Measured | null;
    try {
      measured = await withHeadlessContext(config, { width: vp.width, height: vp.height }, async (ctx) => {
        const page = await ctx.newPage() as BenchPage;
        try {
          page.on('pageerror', () => { consoleErrors++; });
          page.on('console', (message) => { if (message.type() === 'error') consoleErrors++; });
          await serveDocumentOnce(page, html, 'text/html');
          // domcontentloaded, not load: a slow or unreachable IMAGE (a hero photo on another
          // host) must never time the whole bench out — layout is measured after the settle.
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
          await page.evaluate(`document.documentElement.setAttribute("data-theme", "${theme}")`);
          await page.waitForTimeout(SETTLE_MS);
          const measured = await page.evaluate<Measured>(MEASURE_JS);
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.evaluate('document.documentElement.setAttribute("data-ak-motion", "less")');
          await page.waitForTimeout(100);
          reducedMotionAnimations = await page.evaluate<number>(`document.getAnimations().filter(a =>
            a.playState === 'running' && Number(a.effect?.getTiming().duration) > 1).length`);
          return measured;
        } finally {
          await page.close();
        }
      }, { storage });
    } catch (err) {
      return {
        ran: false,
        reason: `The browser launched but the render failed at ${vp.id}: ${(err as Error)?.message ?? 'unknown error'}. `
          + 'A page-load timeout here usually means this node cannot reach its own public URL from inside — the kit assets never arrive.',
        at,
      };
    }
    if (measured === null) {
      return { ran: false, reason: NO_HEADLESS_BROWSER, at };
    }
    viewports.push({
      viewport: vp.id,
      theme,
      clipped_content: measured.clippedContent,
      text_below_min: measured.smallText,
      console_errors: consoleErrors,
      reduced_motion_animations: reducedMotionAnimations,
      overflow_px: measured.overflow,
      units_rendered: measured.units,
      controls_below_touch_min: measured.smallControls,
      ambient_layers: measured.ambientLayers,
      ambient_painted: measured.ambientPainted,
      fx_applied: measured.fxApplied,
      fx_running: measured.fxRunning,
      ornaments_drawn: measured.ornamentsDrawn,
    });
  }

  // An ambient part has one more thing to prove: its layer painted at every viewport. An effect
  // part proves it is worn and at rest — something wears it, and nothing on it is still running
  // after the settle — or, as a pass over the layer, that the layer painted. Every other kind is
  // measured the same but not held to it — a layout's look may run none.
  const on = part.kind === 'effect' ? (part.body as { on?: string }).on : undefined;
  const passed = viewports.every((v) => v.overflow_px === 0 && v.units_rendered > 0
    && v.controls_below_touch_min === 0 && v.clipped_content === 0 && v.text_below_min === 0
    && v.console_errors === 0 && v.reduced_motion_animations === 0
    && (part.kind !== 'ambient' || (v.ambient_painted ?? 0) > 0)
    && (part.kind !== 'effect' || (on === 'layer'
      ? (v.ambient_painted ?? 0) > 0
      : (v.fx_applied ?? 0) > 0 && (v.fx_running ?? 0) === 0))
    && (part.kind !== 'ornament' || (v.ornaments_drawn ?? 0) > 0));
  return { ran: true, passed, viewports, at };
}

/**
 * Run the bench and STAMP the result onto the part's record — the operator's and the proposer's
 * call, decided by the caller through the same rule setStatus uses. The stamp keeps the
 * propose-time checks and appends the browser result beside them. The browser runs for seconds, so the
 * stamp is written on the part as it is afterwards, on the version read then, and the record keeps
 * the visibility its reach and status give (kit.ts kitVisibility).
 */
export async function benchAndStamp(
  storage: Storage, config: AimeatConfig, id: string,
): Promise<DesignBookBenchResult> {
  const result = await runPartBench(storage, config, id);
  if (!result.ran) return result;

  // Every field not named here stays, the provenance record included: how the part was made.
  await updateMemoryRecord(storage, systemGhiiFor(config.nodeId), partKey(id), (record) => {
    if (!record) throw noSuchPart(id);
    const part = JSON.parse(typeof record.value === 'string' ? record.value : JSON.stringify(record.value)) as DesignBookPart;
    const now = new Date().toISOString();
    const next: DesignBookPart = {
      ...part,
      updated_at: now,
      bench: {
        ...part.bench,
        checks: Array.from(new Set([...(part.bench?.checks ?? []), 'browser-render'])),
        passed_at: result.passed ? now : part.bench?.passed_at ?? now,
        browser: result,
      },
    };
    return { value: JSON.stringify(next), visibility: kitVisibility(next), ttlHours: null, trackable: true };
  });
  return result;
}
