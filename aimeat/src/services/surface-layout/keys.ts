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
 *   returns every key under it WITH its value, but for what syncValueOf leaves out of a layout and for the
 *   layouts of the members' pages (isMemberLayoutKey), which only a proven mirror gets. The layout
 *   can live there — it is a list of block names, and the portal's is a public page anyway. The
 *   free-form BODIES cannot: on a department's home they are that department's own words. They go
 *   under `site/`, which the sync sweep does not match. Both are stored at visibility 'owner' (a passage
 *   that the portal shows is public), so the plain memory reads do not give a layout.
 * @structure LAYOUT_KEY_PREFIX · FREEFORM_KEY_PREFIX · layoutKey · freeformKey · isReservedSurfaceKey · isMemberLayoutKey · syncValueOf · withoutHiddenBlocks · withoutChanger
 * @usage
 *   import { isReservedSurfaceKey } from './surface-layout/keys.js';
 * @version-history
 *   v1.3.0 — 2026-12-31 — isMemberLayoutKey: the layouts that leave in the sync feed only for a mirror that
 *     proves which node it is (Jouni, 2026-12-31).
 *   v1.2.0 — 2026-12-31 — syncValueOf: a layout leaves in the sync feed without its hidden blocks (security
 *     review portion 98). withoutHiddenBlocks moved here from service.ts, for both of its readers.
 *   v1.1.0 — 2026-12-26 — syncValueOf: a layout leaves in the sync feed without the changer's name and
 *     message (security review U9, F-843bbd433b). withoutChanger: the same for the layout reads.
 *   v1.0.0 — 2026-08-26 — Initial, split out of service.ts so site/site.ts can guard without a cycle.
 */
import { logger } from '../../utils/logger.js';
import type { SurfaceBlockInstance, SurfaceId, SurfaceLayout } from './types.js';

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
 * Whether a `portal/` key is the layout of a page that only a signed-in person sees. Every layout but
 * the front page's is, so the layout of a page added later is not public because nobody listed it here.
 */
export function isMemberLayoutKey(key: string): boolean {
    return key.startsWith(LAYOUT_KEY_PREFIX) && key !== layoutKey('portal');
}

/**
 * A `portal/` value as GET /v1/site/sync sends it. A layout record also says who
 * changed it, the message they left for the operator, and the blocks the operator hid; those are left
 * out, and the value keeps its form (the store holds a layout as JSON text), so a mirror stores and draws
 * it as before (parseLayout fills in the missing name, and a hidden block is never drawn). Any other
 * key's value is the published content itself.
 */
export function syncValueOf(key: string, value: unknown): unknown {
    if (!key.startsWith(LAYOUT_KEY_PREFIX)) return value;
    const layout = typeof value === 'string' ? parsedJson(value) : value;
    if (!layout || typeof layout !== 'object') return value;
    let sent = layout;
    if (Array.isArray((layout as { blocks?: unknown }).blocks)) sent = withoutHiddenForSync(layout as SurfaceLayout);
    const meta = (layout as { meta?: unknown }).meta;
    if (meta && typeof meta === 'object') sent = withoutChanger(sent as { meta: object });
    if (sent === layout) return value;
    return typeof value === 'string' ? JSON.stringify(sent) : sent;
}

/**
 * A layout without the blocks the operator hid, their headings, and the references to their passages.
 * It takes a stored value too, so an entry that is no block stays for parseLayout to report.
 */
export function withoutHiddenBlocks(layout: SurfaceLayout): SurfaceLayout {
    const shown = new Set<string>();
    const keep = (list: SurfaceBlockInstance[]): SurfaceBlockInstance[] => list.filter(b => !b?.hidden).map(b => {
        if (!b || typeof b !== 'object') return b;
        // A stored block without a key goes by its id, as parseLayout reads it.
        shown.add(b.key || b.id);
        return Array.isArray(b.children) ? { ...b, children: keep(b.children) } : b;
    });
    const blocks = keep(layout.blocks);
    if (!layout.freeform) return { ...layout, blocks };
    return { ...layout, blocks, freeform: Object.fromEntries(Object.entries(layout.freeform).filter(([key]) => shown.has(key))) };
}

/**
 * The same for the sync feed. A page whose every block is hidden is an empty page, but a stored layout
 * with no blocks reads as unusable and draws the built-in page (SurfaceLayoutService.resolve). An empty
 * hidden group, which every node and every page has, stands for them, so the mirror's page is empty too.
 */
function withoutHiddenForSync(layout: SurfaceLayout): SurfaceLayout {
    const sent = withoutHiddenBlocks(layout);
    if (sent.blocks.length > 0 || layout.blocks.length === 0) return sent;
    return { ...sent, blocks: [{ id: 'common.band', key: 'hidden', hidden: true }] };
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
