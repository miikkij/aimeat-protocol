/**
 * @file public/views/home/package-start.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The package's own start on the home: for each package installed for the person, the
 *   app its install names as its start, with one button that opens it.
 *
 *   WHY. On a place the store sold with a package (a family's, a company's, a group's), the package's
 *   start app is where the person sets the package up, and the home did not show it at all. The
 *   install's own record names the start app (GET /v1/home/state `packageStarts`,
 *   src/services/home/internal/package-starts.ts), so this file names no package and no app.
 *
 *   It draws nothing on a home with no such install. Composed from library components only; it has
 *   no sheet of its own.
 * @structure PackageStartBlock() · PackageStartBand({ starts })
 * @usage BLOCKS['home.package-start'] (views/surface/block-map.js)
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (wish-omistajan-kotin-kym-paketin-paikalla-paketin-aloitus-ensin-e).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { useHomeState } from '/views/surface/home-state.js';
import { FoldFacts } from '/views/surface/home-fold.js';
import { Band } from '/components/Band.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Loud } from '/components/Action.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const fill = (text, values) => Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v ?? '')), text);

/**
 * The band, from the starts the home state carries: one row per package.
 * @param {{ starts: Array<{ package: string, app: string, name: string, url: string }> }} props
 */
export function PackageStartBand({ starts }) {
  if (!Array.isArray(starts) || !starts.length) return null;
  const title = starts.length === 1
    ? tr('home.packageStart.title', 'Your package')
    : tr('home.packageStart.titleMany', 'Your packages');
  return html`
    <${Band} title=${title}>
      <${List} cols="name-desc-doors">
        ${starts.map((s) => html`
          <${Row} key=${s.app}>
            <${Name} href=${s.url}>${s.package}<//>
            <${Desc}>${fill(tr('home.packageStart.start', 'Start with the app {app}.'), { app: s.name })}<//>
            <${Doors}>
              <${Loud} control href=${s.url}>${fill(tr('home.packageStart.open', 'Open {app}'), { app: s.name })}<//>
            <//>
          <//>`)}
      <//>
    <//>`;
}

/** The block: the starts from the shared home state, which the page reads once. */
export function PackageStartBlock() {
  const { state } = useHomeState();
  const starts = Array.isArray(state?.packageStarts) ? state.packageStarts : [];
  if (!starts.length) return null;
  return html`
    <${FoldFacts} summary=${starts.map((s) => s.package).join(', ')} />
    <${PackageStartBand} starts=${starts} />`;
}

export default PackageStartBlock;
