/**
 * @file public/views/appcat/sections/roadmap.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Roadmap": what has been done to the app and what people wish
 *   for it, with the form that adds a line. The block is Settings > Apps' own (RoadmapBlock). Shown
 *   to the app's owner and builders; the node decides what each reader sees, and its routes still
 *   answer anybody they answered before.
 * @structure meta · RoadmapSection({ d })
 * @usage const mod = await import('./sections/roadmap.js'); html`<${mod.default} d=${d} />`
 * @version-history
 *   v1.2.0 — 2026-12-12 — Read again on the apps live event, so a feedback item raised into the wishes shows.
 *   v1.1.0 — 2026-11-28 — Owner and builders only on the page (usability review): a visitor's page
 *     leads with what the app does; the roadmap is a builder's section. A display change only.
 *   v1.0.0 — 2026-10-04 — Initial (wish-appcatin-sovellussivulle-design-spec-roadmap-rakentajat-ja-l).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { RoadmapBlock } from '/views/profile/apps/roadmap-block.js';
import { buildCtx } from '/views/appcat/sections/build-ctx.js';

const html = htm.bind(h);

export const meta = { id: 'roadmap', title: 'detail.roadmap', show: (d) => !!(d && d.app && (d.isOwn || d.isBuilder)) };

export default function RoadmapSection({ d }) {
  const b = buildCtx(d);
  // Read again when the app changes: a feedback item raised into the wishes (sections/feedback.js) adds a line.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onLive = (e) => { const ds = e.detail?.domains; if (ds && !ds.has('apps')) return; setTick((n) => n + 1); };
    window.addEventListener('aimeat-live-update', onLive);
    return () => window.removeEventListener('aimeat-live-update', onLive);
  }, []);
  return html`<${RoadmapBlock} key=${b.path} ctx=${b.ctx} path=${b.path} owner=${b.isOwner} me=${b.me} heading=${false} refresh=${tick} />`;
}
