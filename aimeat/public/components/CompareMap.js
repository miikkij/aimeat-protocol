/**
 * @file public/components/CompareMap.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The world with two readings on it at once: every country shaded by the whole's count,
 *   and the compared things' places as dots in their own colours (SeriesDot.js), as large as their
 *   count. While something is compared the shades go from the accent to grey, so the dots carry the
 *   colour. The page chooses the area shown and the country that is read, and draws the list of
 *   countries beside it: the list is what a keyboard or a screen reader reaches, the map is its
 *   picture. WorldMap.js is the map of one thing with its own list and zoom; both draw the node's own
 *   atlas, so nothing leaves the node.
 *
 *   A page passes data and words and never a class; the look is css/components/compare-map.css.
 *
 *   CompareMap({ area, home, countries, dots, compared, focus, onFocus, lang, words, read, atlasUrl })
 *   - area: 'world' | 'europe' | 'home' (`home`: that country's ISO alpha-2 code).
 *   - countries: [{ code, count }]; dots: [{ slot, lat, lon, count, title }].
 *   - compared: the shades are grey. focus: the code read; onFocus(code).
 *   - words: { map, loading, failed, few, many, counted(n) }; read: the line under the map.
 * @structure areaBox(area, home, atlas) · dotRadius(count) · CompareMap(props)
 * @usage html`<${CompareMap} area="world" countries=${rows} dots=${dots} compared=${true} … />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (the app catalogue's Statistics).
 */
import { h } from 'preact';
import htm from 'htm';
import { useAtlas, countryName } from '/components/WorldMap.js';
import { alpha2Of, numericOf, shadeStep, projectPoint } from '/components/world-map/model.js';
import { seriesSlot } from '/components/SeriesDot.js';

const html = htm.bind(h);
/** The map's height for its width: the world without the empty sea at the poles. */
const RATIO = 0.425;
const WORLD = [0, 0, 1000];
const EUROPE = [425, 51, 240];
/** Antarctica: no one visits from there, and it takes a fifth of the map. */
const ANTARCTICA = '010';

/** The view box of an area: [x, y, width]; the height follows from the ratio. */
export function areaBox(area, home, atlas) {
  if (area === 'europe') return EUROPE;
  const shape = area === 'home' && atlas ? atlas.countries.find((c) => c.id === numericOf(home)) : null;
  if (!shape) return WORLD;
  const [x0, y0, x1, y1] = shape.bbox;
  const w = Math.min(WORLD[2], Math.max(60, (x1 - x0) * 1.4, ((y1 - y0) * 1.15) / RATIO));
  const hh = w * RATIO;
  return [Math.max(0, Math.min(WORLD[2] - w, (x0 + x1) / 2 - w / 2)), Math.max(0, Math.min(500 - hh, (y0 + y1) / 2 - hh / 2)), w];
}

/** A dot's radius on the world: its area grows with the count, up to a size that hides no country. */
export const dotRadius = (count) => Math.min(15, 2.6 + Math.sqrt(count) * 0.85);

/**
 * @param {{ area?: string, home?: string, countries: Array<{ code: string, count: number }>,
 *   dots?: Array<{ slot: number, lat: number, lon: number, count: number, title: string }>, compared?: boolean,
 *   focus?: string|null, onFocus?: (code: string) => void, lang?: string, words: Record<string, any>, read?: any,
 *   atlasUrl?: string }} props
 */
export function CompareMap({ area = 'world', home, countries, dots = [], compared, focus, onFocus, lang, words, read, atlasUrl }) {
  const { state, atlas } = useAtlas(atlasUrl);
  const byCode = new Map(countries.map((c) => [c.code, c.count]));
  // A code the atlas does not draw (the unknown place) sets no shade.
  const max = countries.reduce((m, c) => (numericOf(c.code) ? Math.max(m, c.count) : m), 0);
  const box = areaBox(area, home, atlas);
  const zoom = box[2] / WORLD[2];
  let picture;
  if (state === 'error') picture = html`<p class="compare-map-wait">${words.failed}</p>`;
  else if (state !== 'ready' || !atlas) picture = html`<p class="compare-map-wait">${words.loading}</p>`;
  else {
    picture = html`<svg viewBox=${`${box[0].toFixed(1)} ${box[1].toFixed(1)} ${box[2].toFixed(1)} ${(box[2] * RATIO).toFixed(1)}`} role="img" aria-label=${words.map}>
      ${atlas.countries.filter((c) => c.id !== ANTARCTICA).map((shape) => {
        const code = alpha2Of(shape.id);
        const n = (code && byCode.get(code)) || 0;
        const cls = `compare-map-land compare-map-shade-${shadeStep(n, max)}${n && code === focus ? ' is-focus' : ''}`;
        const go = n && onFocus ? () => onFocus(code) : undefined;
        return html`<path key=${shape.id} class=${cls} d=${shape.d} onMouseEnter=${go} onClick=${go}>${n
          ? html`<title>${countryName(code, lang, atlas)} · ${words.counted(n)}</title>` : null}</path>`;
      })}
      ${dots.slice().sort((a, b) => b.count - a.count).map((d, i) => {
        const pt = projectPoint(d.lat, d.lon, atlas.w, atlas.h);
        const r = dotRadius(d.count) * (area === 'world' ? 1 : zoom * 1.5);
        return html`<circle key=${'d' + i} class=${`compare-map-dot compare-map-dot--${seriesSlot(d.slot)}`} cx=${pt.x.toFixed(1)} cy=${pt.y.toFixed(1)} r=${r.toFixed(2)}><title>${d.title}</title></circle>`;
      })}
    </svg>`;
  }
  return html`<div class=${`compare-map${compared ? ' compare-map--quiet' : ''}`}>
    <div class="compare-map-frame">${picture}</div>
    <div class="compare-map-foot">
      <span class="compare-map-read">${read}</span>
      <span class="compare-map-legend"><span>${words.few}</span>${[1, 2, 3, 4, 5].map((s) => html`<i key=${s} class=${`compare-map-step compare-map-shade-${s}`}></i>`)}<span>${words.many}</span></span>
    </div>
  </div>`;
}

export default CompareMap;
