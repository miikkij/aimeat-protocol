/**
 * @file src/services/ui-library/catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The component catalogue of this node's own interface: each part's data shape, when
 *   to use it, its variants, one example data set, the theme tokens it reads and the pages that draw
 *   it. The public route GET /v1/ui/components and the tools aimeat_ui_component_list and
 *   aimeat_ui_component_get all read it from here, so the three doors cannot tell three stories.
 *
 *   It is read-only and the same for everyone: it describes code this node ships, not anybody's
 *   data. Not Atelier's catalogue of app parts, and sharing nothing with it (Jouni, 2026-09-23).
 * @structure listUiComponents(filter) · getUiComponent(id) · UiComponentFilter · APP_KIT_POINTER
 * @usage import { listUiComponents } from '../services/ui-library/catalogue.js';
 * @version-history
 *   v1.3.0 — 2026-12-15 — APP_KIT_POINTER: the list's answer says where an app's parts are (the
 *     Atelier kit), without listing them here.
 *   v1.2.0 — 2026-09-24 — A row carries its `use` words (the filter in Themes & Styles, S4).
 *   v1.1.0 — 2026-09-24 — The search reads `useFor` too (`use` is now fixed words).
 *   v1.0.0 — 2026-09-23 — Initial (UI consolidation phase 1).
 */
import type { UiEntry, UiEntryKind, UiEntryStatus, UiUse } from './types.js';
import { UI_ENTRY_SOURCES } from './entries.js';
import { UI_FACTS } from './facts.generated.js';

const EMPTY_FACTS = { classes: [], tokens: [], exports: [], usedBy: [], pages: [] };

const ENTRIES: UiEntry[] = UI_ENTRY_SOURCES.map(src => ({ ...src, ...(UI_FACTS[src.id] ?? EMPTY_FACTS) }));

export interface UiComponentFilter {
    kind?: UiEntryKind;
    status?: UiEntryStatus;
    /** Words to find in the name, summary, use or classes. Every word must match. */
    q?: string;
}

/** The summary row: enough to choose, without the example and the token list. */
export interface UiComponentRow {
    id: string;
    name: string;
    kind: UiEntryKind;
    status: UiEntryStatus;
    summary: string;
    module: string | null;
    sheet: string;
    shape: string;
    pages: string[];
    /** What a person does with it, in the fixed words: the filter of Themes & Styles' component view. */
    use: UiUse[];
}

export function listUiComponents(filter: UiComponentFilter = {}): UiComponentRow[] {
    const words = (filter.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return ENTRIES
        .filter(e => !filter.kind || e.kind === filter.kind)
        .filter(e => !filter.status || e.status === filter.status)
        .filter(e => {
            if (!words.length) return true;
            const hay = [e.id, e.name, e.summary, ...e.use, ...e.useFor, ...e.classes].join(' ').toLowerCase();
            return words.every(w => hay.includes(w));
        })
        .map(e => ({
            id: e.id, name: e.name, kind: e.kind, status: e.status, summary: e.summary,
            module: e.module, sheet: e.sheet, shape: e.data.shape, pages: e.pages, use: e.use,
        }));
}

/** One entry, whole: data shape, use, variants, example, tokens, users and pages. */
export function getUiComponent(id: string): UiEntry | null {
    return ENTRIES.find(e => e.id === id || e.name === id) ?? null;
}

/**
 * Where an app's own parts are, for the list's answer: an AI building an app read this list, did not
 * find AIMEAT.atelier.i18n here, and took a library of its own (ninth walk, 15.12.2026). The list
 * stays the node's own interface (the header has the ruling); this says where the kit is described.
 */
export const APP_KIT_POINTER = {
    note: 'These are the parts of this node\'s own pages. An app does not load them: an app is built with the Atelier kit, AIMEAT.atelier, from /v1/libs/aimeat-atelier.js.',
    script: '/v1/libs/aimeat-atelier.js',
    described_in: 'aimeat_handbook_get { tier: "build-app-atelier" }: part "libraries" lists the kit\'s parts, part "genre" has the sign-in and language pattern.',
    languages: 'AIMEAT.atelier.i18n.use({ en: {...}, fi: {...} }), i18n.t(key), i18n.onChange(paint)',
} as const;

export const UI_COMPONENT_KINDS: readonly UiEntryKind[] = ['component', 'shape'];
export const UI_COMPONENT_STATUSES: readonly UiEntryStatus[] = ['active', 'unused'];
