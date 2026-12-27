/**
 * @file public/views/home/home-fold.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home's sections close to one row and keep the order the person chose. A closed
 *   section shows its own heading, a short summary of what it holds and, when something arrived
 *   after the person last opened or closed it, how many things are new; everything under the heading
 *   is hidden (css/components/surface-slot.css). The control is one button at the end of the
 *   section's heading, mounted there by the renderer (views/surface/renderer.js), so every block the
 *   layout draws with a heading folds without code of its own.
 *
 *   WHAT A BLOCK ADDS. A block says what its closed row shows with FoldFacts: `summary` (a few words,
 *   already in the person's language), `times` (the moments of the things it lists, newest first;
 *   the row counts those after the person last looked) and `done` (the section's work is finished,
 *   so it starts closed until the person opens it). A block without FoldFacts still folds, with the
 *   count the contents rail shows as its summary.
 *
 *   WHERE THE CHOICE LIVES. In the person's home.prefs record (js/home-prefs.js), not in
 *   the browser: `sections` holds `{ shut, seenAt }` per block key and `sectionOrder` the block keys
 *   in the order the person chose. The choice follows the person to every device, and their own AI
 *   reads and sets it with the memory tools. A key the layout no longer has is never consulted.
 * @structure FoldContext · FoldFacts · useHomeFold · orderBlocks (home-order.js) · useFoldUnit
 * @usage
 *   const fold = useHomeFold();   // the home view
 *   html`<${SurfaceRenderer} … fold=${fold} />`
 *   html`<${FoldFacts} summary=${t('home.fold.waiting', { n })} times=${times} />`   // inside a block
 * @version-history
 *   2026-12-27 — Moved from views/surface/ (folder boundaries).
 *   v1.0.0 — 2026-12-02 — Initial (wish-koti-osiot-voi-taittaa-kiinni-ja-kiinni-oleva-osio-kertoo-ly).
 */
import { h, createContext, render } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { Chevron } from '/components/Action.js';
import { useHomePrefs } from '/js/home-prefs.js';

export { orderBlocks } from './home-order.js';

const html = htm.bind(h);
const tr = (key, fallback, vars) => {
  const v = t(key, vars);
  if (v && v !== key) return v;
  return Object.entries(vars ?? {}).reduce((s, [k, x]) => s.replace(`{${k}}`, String(x)), fallback);
};

/** The most moments a block reports: the row counts what is new among the newest of them. */
const MAX_TIMES = 100;

/** The block's facts reach the section it is drawn in. Null outside the home. */
export const FoldContext = createContext(/** @type {null | ((facts: any) => void)} */ (null));

/** Moments as milliseconds, newest first, at most MAX_TIMES. Accepts ISO strings or numbers. */
function momentsOf(times) {
  if (!Array.isArray(times)) return [];
  return times.map((x) => (typeof x === 'number' ? x : Date.parse(x)))
    .filter((x) => Number.isFinite(x) && x > 0)
    .sort((a, b) => b - a)
    .slice(0, MAX_TIMES);
}

/**
 * What a block's closed row shows. Draws nothing.
 * @param {{ summary?: string, times?: Array<string|number>, done?: boolean }} props
 */
export function FoldFacts({ summary = '', times = [], done = false }) {
  const report = useContext(FoldContext);
  // The facts as one string: the block re-renders often, and the section hears only a change.
  const facts = JSON.stringify({ summary: String(summary || ''), times: momentsOf(times), done: !!done });
  useEffect(() => { report?.(JSON.parse(facts)); }, [report, facts]);
  useEffect(() => () => report?.(null), [report]);
  return null;
}

const sameFacts = (a, b) => a === b || (!!a && !!b && a.summary === b.summary && a.done === b.done
  && a.times.length === b.times.length && a.times.every((x, i) => x === b.times[i]));

/**
 * The person's fold and order choices for the home, read from home.prefs and written back whole.
 * A change shows at once and is kept until the stored record has it.
 */
export function useHomeFold() {
  const { prefs, ready, writePrefs } = useHomePrefs();
  const [local, setLocal] = useState(/** @type {null | { sections: Record<string, any>, order: string[] }} */ (null));
  const pending = useRef(0);
  // The stored record answered after the last write of ours: it is the truth again. A change made
  // somewhere else (the person's AI, another tab) arrives the same way.
  useEffect(() => { if (pending.current === 0) setLocal(null); }, [prefs]);

  const stored = useMemo(() => ({
    sections: prefs?.sections && typeof prefs.sections === 'object' ? prefs.sections : {},
    order: Array.isArray(prefs?.sectionOrder) ? prefs.sectionOrder.filter((k) => typeof k === 'string') : [],
  }), [prefs]);
  const now = local ?? stored;

  const save = useCallback(async (next) => {
    setLocal(next);
    pending.current += 1;
    try {
      await writePrefs({ sections: next.sections, sectionOrder: next.order });
    } finally {
      pending.current -= 1;
    }
  }, [writePrefs]);

  return useMemo(() => {
    const entry = (key) => (now.sections[key] && typeof now.sections[key] === 'object' ? now.sections[key] : null);
    return {
      ready,
      order: now.order,
      /** Closed: the person's own choice, else closed when the section's work is done. */
      isShut: (key, done) => {
        const e = entry(key);
        return e && typeof e.shut === 'boolean' ? e.shut : !!done;
      },
      /** When the person last opened or closed the section, in ms; 0 when never. */
      seenAt: (key) => Number(entry(key)?.seenAt) || 0,
      /** Whether the person has chosen for this section (a section that starts closed has not). */
      chosen: (key) => typeof entry(key)?.shut === 'boolean',
      setShut: (key, shut) => save({ ...now, sections: { ...now.sections, [key]: { shut: !!shut, seenAt: Date.now() } } }),
      setAll: (keys, shut) => {
        const at = Date.now();
        const sections = { ...now.sections };
        for (const key of keys) sections[key] = { shut: !!shut, seenAt: at };
        return save({ ...now, sections });
      },
      setOrder: (keys) => save({ ...now, order: keys.filter((k) => typeof k === 'string') }),
    };
  }, [now, ready, save]);
}

/** The heading a section folds under: the first section title the block drew. */
const headingOf = (root) => root.querySelector('.poster-section-title');

/** The button at the end of a section's heading. */
function FoldControl({ shut, summary, fresh, onToggle }) {
  const label = shut ? tr('home.fold.open', 'Open the section') : tr('home.fold.close', 'Close the section');
  const said = tn('home.fold.new', fresh);
  const news = said && !said.startsWith('home.fold.') ? said : `${fresh} new`;
  return html`
    <button type="button" class=${`surface-fold-btn${shut ? ' surface-fold-btn--shut' : ''}`}
      aria-expanded=${shut ? 'false' : 'true'} aria-label=${label} title=${label} onClick=${onToggle}>
      ${shut && summary ? html`<span class="surface-fold-sum">${summary}</span>` : null}
      ${shut && fresh > 0 ? html`<span class="poster-chip poster-chip--sun">${news}</span>` : null}
      <${Chevron} down=${!shut} />
    </button>`;
}

/**
 * One foldable section: the facts its blocks report, whether it is closed, and the button mounted at
 * the end of its heading. The heading belongs to the block's own tree, so the button is rendered into
 * a host element of its own appended there, and moved when the block draws a new heading.
 * @param {string} key the block's (or group's) layout key
 * @param {ReturnType<typeof useHomeFold> | null} fold null: the section does not fold (not the home)
 * A block that gives no summary shows the count it gives the contents rail (data-rail-count).
 */
export function useFoldUnit(key, fold) {
  const [facts, setFacts] = useState(/** @type {any} */ (null));
  const [root, setRoot] = useState(/** @type {Element|null} */ (null));
  const [heading, setHeading] = useState(/** @type {Element|null} */ (null));
  const [railCount, setRailCount] = useState('');
  const report = useCallback((f) => setFacts((was) => (sameFacts(was, f) ? was : f)), []);

  // Which heading the block drew, and the count it gives the rail, kept current as it draws.
  const active = !!fold;
  useEffect(() => {
    if (!active || !root) { setHeading(null); return undefined; }
    const read = () => {
      const hd = headingOf(root);
      setHeading((was) => (was === hd ? was : hd));
      const counted = root.querySelector('[data-rail-count]');
      setRailCount(String(counted?.getAttribute('data-rail-count') ?? ''));
    };
    read();
    const watch = new MutationObserver(read);
    watch.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-rail-count'] });
    return () => watch.disconnect();
  }, [active, root]);

  const shut = !!fold && !!heading && fold.isShut(key, !!facts?.done);
  const seen = fold ? fold.seenAt(key) : 0;
  const fresh = shut && seen > 0 ? (facts?.times ?? []).filter((x) => x > seen).length : 0;
  const summary = facts?.summary || railCount;
  const toggle = useCallback(() => fold?.setShut(key, !shut), [fold, key, shut]);

  const host = useRef(/** @type {HTMLElement|null} */ (null));
  useEffect(() => {
    if (!heading) return undefined;
    const el = document.createElement('span');
    el.className = 'surface-fold';
    heading.appendChild(el);
    host.current = el;
    return () => { render(null, el); el.remove(); if (host.current === el) host.current = null; };
  }, [heading]);
  useEffect(() => {
    if (host.current) render(html`<${FoldControl} shut=${shut} summary=${summary} fresh=${fresh} onToggle=${toggle} />`, host.current);
  });

  return { report: fold ? report : null, shut, setRoot };
}
