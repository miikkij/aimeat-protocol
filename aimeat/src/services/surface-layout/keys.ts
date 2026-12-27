/**
 * @file src/services/surface-layout/keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a surface layout and its passages are stored, and which keys this feature
 *   claims. Deliberately dependency-free: site/site.ts has to refuse these keys on its own memory doors,
 *   and the layout service has to store under them, so putting the strings in either one of those
 *   files would make the two import each other.
 *
 *   TWO PREFIXES, FOR ONE REASON. `portal/` is served to anyone: GET /v1/site/sync takes no auth and
 *   returns every key under it WITH its value, but for what syncValueOf leaves out of a layout. The layout
 *   can live there — it is a list of block names, and the portal's is a public page anyway. The
 *   free-form BODIES cannot: on a department's home they are that department's own words. They go
 *   under `site/`, which the sync sweep does not match. Both are stored at visibility 'owner' (a passage
 *   that the portal shows is public), so the plain memory reads do not give a layout.
 * @structure LAYOUT_KEY_PREFIX · FREEFORM_KEY_PREFIX · layoutKey · freeformKey · isReservedSurfaceKey · syncValueOf · withoutChanger
 * @usage
 *   import { isReservedSurfaceKey } from './surface-layout/keys.js';
 * @version-history
 *   v1.1.0 — 2026-12-26 — syncValueOf: a layout leaves in the sync feed without the changer's name and
 *     message (security review U9, F-843bbd433b). withoutChanger: the same for the layout reads.
 *   v1.0.0 — 2026-08-26 — Initial, split out of service.ts so site/site.ts can guard without a cycle.
 */
import { logger } from '../../utils/logger.js';
import type { SurfaceId } from './types.js';

/** Where a surface's layout lives. Under `portal/` so the mirror and the import bundle carry it. */
export const LAYOUT_KEY_PREFIX = 'portal/layout.';

/** Where a free-form body lives. NOT under `portal/`, because that prefix is served without auth. */
export const FREEFORM_KEY_PREFIX = 'site/free.';

/** The key for one surface's layout. */
export function layoutKey(surface: SurfaceId): string {
    return `${LAYOUT_KEY_PREFIX}${surface}`;
}

/** The key for one free-form body. */
export function freeformKey(slug: string): string {
    return `${FREEFORM_KEY_PREFIX}${slug}`;
}

/**
 * Whether a key belongs to this feature and must not be written or deleted through the generic
 * portal-memory doors. Without this an operator clears their node's home by pressing the delete
 * cross beside a JSON blob they do not recognise in the admin Memory Keys card — and the import
 * bundle, which writes `portal/*` keys straight through, would be a second way past the validator.
 */
export function isReservedSurfaceKey(key: string): boolean {
    return key.startsWith(LAYOUT_KEY_PREFIX) || key.startsWith(FREEFORM_KEY_PREFIX);
}

/**
 * A `portal/` value as GET /v1/site/sync sends it, which anyone may read. A layout record also says who
 * changed it and the message they left for the operator; those two are left out, and the value keeps
 * its form (the store holds a layout as JSON text), so a mirror stores and draws it as before
 * (parseLayout fills in the missing name). Any other key's value is the published content itself.
 */
export function syncValueOf(key: string, value: unknown): unknown {
    if (!key.startsWith(LAYOUT_KEY_PREFIX)) return value;
    const layout = typeof value === 'string' ? parsedJson(value) : value;
    if (!layout || typeof layout !== 'object') return value;
    const meta = (layout as { meta?: unknown }).meta;
    if (!meta || typeof meta !== 'object') return value;
    const sent = withoutChanger(layout as { meta: object });
    return typeof value === 'string' ? JSON.stringify(sent) : sent;
}

/** A layout as anyone but the operator reads it: without who changed it and the message they left. */
export function withoutChanger<L extends { meta: object }>(layout: L) {
    const meta: Record<string, unknown> = { ...layout.meta };
    delete meta.updatedBy;
    delete meta.note;
    return { ...layout, meta };
}

/** The parsed text, or null for a record that is not JSON: every reader of it shows the built-in layout. */
function parsedJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch (err) {
        logger.warn('A stored page layout is not JSON; the sync feed sends it as it is', { error: String(err) });
        return null;
    }
}
