/**
 * @file appdev-pitfalls-page-checks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Curated appdev pitfalls whose only home was a learned entry, made curated so the publish
 *   warning that now names them (services/app/internal/page-code-lint.ts) resolves to a full entry at
 *   GET /v1/appdev/pitfalls/{id}. Kept beside appdev-pitfalls.ts, which spreads them into
 *   APPDEV_PITFALLS, so that file stays under the line limit.
 * @structure PAGE_CHECK_PITFALLS — the entries.
 * @usage import { PAGE_CHECK_PITFALLS } from './appdev-pitfalls-page-checks.js';
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial: webgl-renderer-throws-without-gpu and
 *     own-fixed-overlay-under-the-node-marks (pitfall registry round, G1).
 */

import type { AppdevPitfallEntry } from './appdev-pitfall-types.js';

const VERIFIED = { verifiedAt: '2026-12-29', verifiedVersion: '5.0.0' } as const;

export const PAGE_CHECK_PITFALLS: AppdevPitfallEntry[] = [
  {
    id: 'webgl-renderer-throws-without-gpu',
    enforcedBy: 'page-code-lint:webglRendererFindings',
    title: 'Construct the WebGL renderer inside try/catch: it throws on a browser with no WebGL',
    symptom: 'A 3D app works for its builder and shows an empty page to some visitors. `new THREE.WebGLRenderer(...)` throws when the browser gives no WebGL context (no GPU, WebGL turned off, a remote desktop, a locked-down work machine), and the script stops at that line. The publish answer warns.',
    fix: 'Construct the renderer inside try/catch. In the catch, show the person a message (or a still picture) in place of the canvas, and leave the rest of the page working. Test once with WebGL turned off in the browser.',
    appliesTo: ['app'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-29',
    ...VERIFIED,
  },
  {
    id: 'own-fixed-overlay-under-the-node-marks',
    enforcedBy: 'page-code-lint:chromeReserveFindings',
    title: 'Lift a bottom-fixed element by --aimeat-chrome-bottom: the node\'s marks sit on that row',
    symptom: 'An app\'s own fixed bottom bar (a game HUD, a stats footer, a button) is partly covered on the node: the attribution badge, the AI label and the install button sit on one fixed row at the bottom of every served app and paint over it. The publish answer warns when a style rule fixes an element to the bottom and the page names neither --aimeat-chrome-bottom nor --ak-chrome-bottom.',
    fix: 'Offset the element by the row the node reserves: `bottom: calc(var(--aimeat-chrome-bottom, 46px) + 8px)`, and pad a scrolling container by the same. The node sets the variable on every served app; on an Atelier page the shell reserves the row as --ak-chrome-bottom.',
    appliesTo: ['app', 'mobile'],
    severity: 'warn',
    source: 'curated',
    updatedAt: '2026-12-29',
    ...VERIFIED,
  },
];
