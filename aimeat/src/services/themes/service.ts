/**
 * @file src/services/themes/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Themes & Styles (07-themes-and-styles.md): the node's themes, the styles each holds,
 *   the operator's component CSS and theme CSS, who chooses, and a person's own choice. Every door (the
 *   HTTP routes, the MCP tools on three surfaces, the SPA shell) comes through here, so the checks,
 *   the warnings and the refusals are written once.
 *
 *   TWO LEVELS. Jouni ruled that a style belongs to a theme: the built-in Poster theme (id `aimeat`)
 *   holds the styles AIMEAT, Circuit, Paper, Voltage and more. A theme holds styles (styles.ts), its default style, which styles the
 *   pill offers, its component CSS ({ componentId: css }) and its theme CSS. The built-in Poster
 *   theme holds the six built-in styles, read from the sheets; it is read only and can be copied. A
 *   custom theme is one memory record under the node's own `system@<node>`, key `ui.theme.<id>`,
 *   private, written `trackable`, so every save keeps the one before ("Back to the version of").
 *
 *   FREE CSS (Q2). Only CSS that does not parse and style values that do not parse are refused.
 *   Everything else is a warning that goes back with the save: contrast, hidden controls, motion,
 *   literal colours, faces, a selector outside its component.
 *
 *   WHO CHOOSES: three config rows, themes.personal_choice, themes.offered (theme ids) and
 *   themes.default (a theme id); an id that names no live theme is dropped where it is read. A
 *   person's choice is `{ theme, style }` on their account (`settings.theme`), as the start page is.
 *
 *   THE SNAPSHOT is what the SPA shell writes into the page before its first paint (portal-spa.ts):
 *   the offered themes with their offered styles and the address of each theme's sheet. It is kept in
 *   this process and rebuilt on every write and every config change, because the shell is served
 *   synchronously.
 * @structure ThemeError · Theme · ThemeInput · ThemeService · themeSnapshot · INNER_PATHS
 * @usage const svc = new ThemeService(config, storage); await svc.offered();
 * @version-history
 *   v2.10.3 — 2026-12-24 — setPolicy names no caller to the settings write, which asks for none now (security
 *     review, item 50.5a).
 *   v2.10.2 — 2026-12-23 — setPolicy works out what it writes in the turn that saves it, so a change of the
 *     default does not undo the list another request is saving, and what was saved is told to the node's
 *     other processes also when a later part could not be (security review portion 50, C4).
 *   v2.10.1 — 2026-12-23 — setPolicy takes the operator's credential and writes the operator trail, as the
 *     Config page does for the same settings (security review portion 50, C2).
 *   v2.10.0 — 2026-12-13 — The offered list and the catalogue carry a shipped theme's and style's
 *     `names` in en, fi and es (names.ts), so a page names Selkeä and its styles in the reader's
 *     language; an operator's own theme has none and keeps its name.
 *   v2.9.0 — 2026-12-13 — An app's feedback page (/v1/feedback/<owner>/<file>) is an inner page, so
 *     the theme reaches it (Jouni, 2026-12-13).
 *   v2.8.0 — 2026-12-03 — Selkeä is the default theme: first in the default offered list, before the
 *     theme with id `aimeat`, whose name is Poster now (it was AIMEAT). The id stays, so a person's
 *     saved choice, an operator's list and `?theme=aimeat` keep working (Jouni, 2026-12-03).
 *   v2.7.0 — 2026-11-25 — The shipped theme Selkeä (selkea.ts): read only, reserved as an id, served,
 *     copyable, and not in the default offered list, so an operator offers it with themes.offered. The
 *     shipped themes are one list (SHIPPED); Tiilitaivas behaves as before.
 *   v2.6.0 — 2026-11-04 — The shipped theme Tiilitaivas (tiilitaivas.ts) beside the AIMEAT theme: read
 *     only, offered with it on a node with an empty themes.offered, AIMEAT stays the default. Only
 *     the AIMEAT theme has no sheet; only the two together are written as an empty list.
 *   v2.5.0 — 2026-10-03 — The font manager (fonts.ts): the service holds a FontService, the catalogue
 *     carries `fonts` (the inventory; the owners' fonts for the operator), the vocabulary's faces are
 *     the base faces and the ones the operator added, and a theme never takes the id of a
 *     /v1/themes/<word> route ("fonts" among them) as its own.
 *   v2.4.0 — 2026-09-27 — /v1/appcat is an inner page: the app catalogue on the component library
 *     wears the theme and style a person picks.
 *   v2.3.0 — 2026-09-24 — SECURITY (audit A8-1): callerIsOperator takes the principal and asks
 *     services/operator-principal.ts with site:theme-write, the question requireOperatorPrincipal asks
 *     on the /v1/themes doors. It took an owner name and read the account's role alone.
 *   v2.2.0 — 2026-09-24 — Shape values: a theme's corners, frames, shadows and letter case (shapes.ts),
 *     checked per value (422 INVALID_SHAPE), copied with the theme, listed in the vocabulary with the
 *     built-in value.
 *   v2.1.0 — 2026-09-24 — One name, one theme: a name another theme has (built-in and retired
 *     included) is refused with 409 NAME_TAKEN, on a new theme and on a rename. setPolicy.
 *   v2.0.0 — 2026-09-24 — The two-level model of 07 (a theme holds styles), component CSS, theme CSS,
 *     versions and restore, warnings instead of refusals, the lifecycle of component CSS.
 *   v1.0.0 — 2026-09-24 — Initial (one level; what it called a theme is a style now).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { getUiComponent } from '../ui-library/catalogue.js';
import { THEME_TOKENS, CORE_TOKENS } from './tokens.js';
import { themeFaceNames } from './font-registry.js';
import { FontService } from './fonts.js';
import { lintCss, type CssWarning } from './internal/css-lint.js';
import { builtinStyles, prepareStyle, swatchOf, STYLE_ID_RE, type Style, type StyleInput } from './styles.js';
import { themeSheet, componentCssState, catalogueHooks, servedFaces, type ComponentCssState } from './internal/sheet.js';
import { SHAPE_TOKENS, builtinShapes, checkShape } from './internal/shapes.js';
import { tiilitaivasTheme, TIILITAIVAS_ID } from './tiilitaivas.js';
import { selkeaTheme, SELKEA_ID } from './selkea.js';
import type { ContrastResult } from './internal/contrast.js';
import { applyConfigChanges } from '../config/apply.js';
import { recordSettingsChange, type SettingsActor } from '../config/settings-trail.js';
import { isSealed, sealRefusal } from '../config/sealing.js';
import { operatorName, type OperatorCaller } from '../operator/principal.js';
import { THEME_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { THEME_NAMES, STYLE_NAMES, type ThemeNames } from './internal/names.js';
import { trimOf } from '../../utils/trim-end.js';

export const THEME_KEY_PREFIX = 'ui.theme.';
export const THEME_CHOICE_KEY = 'settings.theme';
export const BUILTIN_THEME = 'aimeat';
/** What people may choose from on a node whose themes.offered is empty; the first, Selkeä, is the default. */
const DEFAULT_OFFERED: readonly string[] = [SELKEA_ID, BUILTIN_THEME, TIILITAIVAS_ID];
/** The theme with id BUILTIN_THEME: the base sheets' own look, with no sheet of its own. */
const BUILTIN_THEME_NAME = 'Poster';
/**
 * The read-only themes that ship with the node beside Poster, in the order they are listed. A shipped
 * theme not in DEFAULT_OFFERED is offered only when the operator's themes.offered names it.
 */
const SHIPPED: ReadonlyArray<{ id: string; theme: () => Theme }> = [
    { id: TIILITAIVAS_ID, theme: tiilitaivasTheme },
    { id: SELKEA_ID, theme: selkeaTheme },
];
/**
 * The pages a theme reaches: every page the shell serves, the front page, the showroom pages, help,
 * members, the change log and the pages that ask a person to allow or open something included, so
 * the node has one look (Jouni, 2026-12-13). Until then only AIMEAT's own interface wore the theme
 * and every other page kept the built-in look (Jouni, Q3 and 2026-09-24). The admin Themes view
 * still holds its page in the built-in theme while it previews a draft (spa.html hold()).
 */
export const INNER_PATHS = ['/', '/v1'];

export class ThemeError extends Error {
    constructor(public readonly code: string, message: string, public readonly httpStatus: number, public readonly details?: unknown) {
        super(message);
        this.name = 'ThemeError';
    }
}

export interface Theme {
    id: string;
    name: string;
    builtin: boolean;
    styles: Style[];
    defaultStyle: string;
    offeredStyles: string[];
    /** The theme's shape values (shapes.ts), only the ones it changes; a record from before has none. */
    shapes?: Record<string, string>;
    componentCss: Record<string, string>;
    css: string | null;
    retired: boolean;
    basedOn: string | null;
    createdBy: string | null;
    createdAt: string | null;
    updatedBy: string | null;
    updatedAt: string | null;
}

/**
 * What a caller may change on a theme (its styles and its component CSS have their own doors).
 * `shapes`: only the values that change; an empty value puts the built-in one back.
 */
export interface ThemeInput { name?: string; css?: string | null; defaultStyle?: string; offeredStyles?: string[]; retired?: boolean; shapes?: Record<string, string | null> }

/** The warnings that go back with a save or a check. */
export interface ThemeWarnings { css: CssWarning[]; components: Record<string, ComponentCssState>; contrast: Record<string, ContrastResult[]> }

/** `names` (names.ts): a shipped theme's or style's name in en, fi and es; absent on an operator's own. */
export interface OfferedStyle { id: string; name: string; names?: ThemeNames; onlyMode: string | null; swatch: ReturnType<typeof swatchOf> }
export interface OfferedTheme { id: string; name: string; names?: ThemeNames; builtin: boolean; defaultStyle: string; sheet: string | null; styles: OfferedStyle[] }

/** The names of a shipped theme, or nothing for a theme an operator made. */
const themeNames = (t: Pick<Theme, 'id' | 'builtin'>): { names?: ThemeNames } =>
    (t.builtin && THEME_NAMES[t.id] ? { names: THEME_NAMES[t.id] } : {});
/** The names of a style of a shipped theme, or nothing. */
const styleNames = (t: Pick<Theme, 'id' | 'builtin'>, styleId: string): { names?: ThemeNames } =>
    (t.builtin && THEME_NAMES[t.id] && STYLE_NAMES[styleId] ? { names: STYLE_NAMES[styleId] } : {});
/** A theme record with the names of a shipped theme and its styles, for GET /v1/themes/:id. */
export function withNames<T extends Pick<Theme, 'id' | 'builtin'> & { styles: Array<{ id: string }> }>(t: T): T {
    return { ...t, ...themeNames(t), styles: t.styles.map((s) => ({ ...s, ...styleNames(t, s.id) })) };
}
export interface ThemePolicy { personalChoice: boolean; offered: string[]; default: string }
/** `builtin`: the built-in style ids, which the pages outside the inner interface keep offering as before. */
export interface ThemeSnapshot { policy: ThemePolicy; themes: OfferedTheme[]; inner: string[]; builtin: string[] }

let snapshotCache: ThemeSnapshot | null = null;
/** The last snapshot this process built, or null before the first read. */
export const themeSnapshot = (): ThemeSnapshot | null => snapshotCache;

const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** Words a /v1/themes/<word> route answers itself, so no theme takes one as its id. */
const RESERVED_IDS = new Set([BUILTIN_THEME, ...SHIPPED.map((s) => s.id), 'all', 'choice', 'policy', 'preview', 'fonts']);
const hash = (s: string, n = 12) => createHash('sha1').update(s).digest('hex').slice(0, n);

function builtinTheme(): Theme {
    const styles = builtinStyles();
    return {
        id: BUILTIN_THEME, name: BUILTIN_THEME_NAME, builtin: true, styles, defaultStyle: 'aimeat', offeredStyles: styles.map((s) => s.id),
        componentCss: {}, css: null, retired: false, basedOn: null, createdBy: null, createdAt: null, updatedBy: null, updatedAt: null,
    };
}

const slug = (name: string, fallback: string) => {
    const s = trimOf(name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 30);
    return s.length >= 2 ? s : fallback;
};

/** A theme with its own fields changed (name, theme CSS, default and offered styles, retired), checked. */
function applyInput(t: Theme, input: ThemeInput): Theme {
    const next: Theme = { ...t };
    if (input.name !== undefined) {
        const name = String(input.name).trim();
        if (!name || name.length > 60 || /[<>]/.test(name)) throw new ThemeError('INVALID_THEME', 'name: 1 to 60 characters, no angle brackets', 422);
        next.name = name;
    }
    if (input.css !== undefined) {
        const css = input.css ? String(input.css) : null;
        const err = css ? lintCss(css).error : null;
        if (err) throw new ThemeError('CSS_DOES_NOT_PARSE', `Theme CSS, line ${err.line}: ${err.text}`, 422, { line: err.line });
        next.css = css;
    }
    const ids = t.styles.map((s) => s.id);
    if (input.defaultStyle !== undefined) {
        if (!ids.includes(input.defaultStyle)) throw new ThemeError('INVALID_THEME', `defaultStyle: "${input.defaultStyle}" is not a style of this theme (${ids.join(', ')})`, 422);
        next.defaultStyle = input.defaultStyle;
    }
    if (input.offeredStyles !== undefined) {
        if (!Array.isArray(input.offeredStyles) || input.offeredStyles.some((s) => !ids.includes(s))) throw new ThemeError('INVALID_THEME', `offeredStyles: styles of this theme only (${ids.join(', ')})`, 422);
        next.offeredStyles = [...new Set(input.offeredStyles)];
    }
    if (input.retired !== undefined) next.retired = !!input.retired;
    if (input.shapes !== undefined) {
        if (!input.shapes || typeof input.shapes !== 'object' || Array.isArray(input.shapes)) throw new ThemeError('INVALID_SHAPE', 'shapes: an object of shape value → value', 422);
        const shapes: Record<string, string> = { ...(t.shapes || {}) };
        const refused: string[] = [];
        for (const [name, value] of Object.entries(input.shapes)) {
            if (value === null || value === '') { delete shapes[name]; continue; }
            const bad = checkShape(name, value);
            if (bad) refused.push(bad); else shapes[name] = String(value).trim();
        }
        if (refused.length) throw new ThemeError('INVALID_SHAPE', refused.join('; '), 422, { refused });
        next.shapes = shapes;
    }
    return next;
}

export class ThemeService {
    /** The font manager: the faces the operator adds, which the styles of these themes may choose. */
    readonly fonts: FontService;

    constructor(private readonly config: AimeatConfig, private readonly storage: Storage) {
        this.fonts = new FontService(config, storage, () => this.listAll());
    }

    private get systemGhii(): string { return `system@${this.config.nodeId}`; }

    // ── Reading ──

    /**
     * Every theme: the built-in ones first, then the node's own by name. A record a node saved under
     * the id of a shipped theme (`tiilitaivas`, `selkea`) before that theme shipped stays as it is and
     * takes the shipped one's place.
     */
    async listAll(): Promise<Theme[]> {
        const { items } = await this.storage.listAllMemoryMeta({ ownerPrefix: this.systemGhii, prefix: THEME_KEY_PREFIX, limit: 500, excludeVersionRows: true });
        const custom: Theme[] = [];
        for (const row of items) {
            const rec = await this.storage.getMemory(this.systemGhii, row.key);
            const v = rec?.value as Theme | undefined;
            if (v && typeof v === 'object' && Array.isArray(v.styles)) custom.push(v);
        }
        custom.sort((a, b) => a.name.localeCompare(b.name));
        const shipped = SHIPPED.filter((s) => !custom.some((t) => t.id === s.id)).map((s) => s.theme());
        return [builtinTheme(), ...shipped, ...custom];
    }

    async get(id: string): Promise<Theme | null> {
        if (id === BUILTIN_THEME) return builtinTheme();
        if (!ID_RE.test(id)) return null;
        const rec = await this.storage.getMemory(this.systemGhii, THEME_KEY_PREFIX + id);
        const v = rec?.value as Theme | undefined;
        if (v && typeof v === 'object' && Array.isArray(v.styles)) return v;
        return SHIPPED.find((s) => s.id === id)?.theme() ?? null;
    }

    private async must(id: string): Promise<Theme> {
        const t = await this.get(id);
        if (!t) throw new ThemeError('NOT_FOUND', `There is no theme "${id}".`, 404);
        return t;
    }

    /** The operator's choices, every id checked against the live themes. */
    policyFrom(themes: Theme[]): ThemePolicy {
        const live = themes.filter((t) => !t.retired).map((t) => t.id);
        const listed = String(this.config.themesOffered || '').split(',').map((s) => s.trim()).filter((id) => live.includes(id));
        const offered = listed.length ? listed : DEFAULT_OFFERED.filter((id) => live.includes(id));
        const def = offered.includes(String(this.config.themesDefault)) ? String(this.config.themesDefault) : offered[0];
        return { personalChoice: this.config.themesPersonalChoice !== false, offered, default: def };
    }

    /** A theme's offered, live styles, its default first when it is among them. */
    private offeredStylesOf(t: Theme): Style[] {
        const live = t.styles.filter((s) => !s.retired);
        const offered = live.filter((s) => t.offeredStyles.includes(s.id));
        return offered.length ? offered : live.filter((s) => s.id === t.defaultStyle);
    }

    /** What the pill offers and the shell needs before its first paint; refreshes the snapshot. */
    async offered(): Promise<ThemeSnapshot> {
        const themes = await this.listAll();
        const policy = this.policyFrom(themes);
        const shown = policy.personalChoice ? policy.offered : [policy.default];
        snapshotCache = {
            policy,
            inner: INNER_PATHS,
            builtin: builtinStyles().map((s) => s.id),
            themes: shown.map((id) => themes.find((t) => t.id === id)!).filter(Boolean).map((t) => ({
                id: t.id, name: t.name, ...themeNames(t), builtin: t.builtin, defaultStyle: t.defaultStyle,
                sheet: t.id === BUILTIN_THEME ? null : `/v1/themes/${t.id}/theme.css?v=${hash(themeSheet(t))}`,
                styles: (policy.personalChoice ? this.offeredStylesOf(t) : t.styles.filter((s) => s.id === t.defaultStyle))
                    .map((s) => ({ id: s.id, name: s.name, ...styleNames(t, s.id), onlyMode: s.onlyMode, swatch: swatchOf(s) })),
            })),
        };
        return snapshotCache;
    }

    /** One theme's stylesheet and its ETag. */
    async stylesheet(id: string): Promise<{ css: string; etag: string }> {
        const t = await this.must(id);
        const css = t.id === BUILTIN_THEME || t.retired ? `/* Theme "${t.name}": nothing of its own to serve. */\n` : themeSheet(t);
        return { css, etag: `"${hash(css, 16)}"` };
    }

    /** Every warning a theme carries now: its theme CSS, each component's CSS, each style's contrast. */
    warningsOf(t: Pick<Theme, 'css' | 'componentCss' | 'styles'>): ThemeWarnings {
        const components: Record<string, ComponentCssState> = {};
        for (const [c, css] of Object.entries(t.componentCss || {})) components[c] = componentCssState(c, css);
        const contrast: Record<string, ContrastResult[]> = {};
        for (const s of t.styles) contrast[s.id] = prepareStyle({}, s).contrast;
        return { css: t.css ? lintCss(t.css, { faces: servedFaces() }).warnings : [], components, contrast };
    }

    /**
     * Themes, choices and what a theme may set: one answer for the route and both MCP surfaces.
     * `fonts` is the font manager's inventory; `operator` adds the owners' fonts in storage to it.
     */
    async catalogue(summary: boolean, operator = false): Promise<Record<string, unknown>> {
        const themes = await this.listAll();
        const snap = await this.offered();
        return {
            fonts: await this.fonts.inventory({ operator, themes }),
            policy: snap.policy,
            themes: themes.map((t) => {
                const w = this.warningsOf(t);
                const styles = t.styles.map((s) => ({ ...styleNames(t, s.id), ...(summary ? { id: s.id, name: s.name, builtin: s.builtin, retired: s.retired, onlyMode: s.onlyMode, faces: s.faces,
                    core: { light: Object.fromEntries(CORE_TOKENS.map((k) => [k, s.light[k]])), dark: Object.fromEntries(CORE_TOKENS.map((k) => [k, s.dark[k]])) } } : s),
                    swatch: swatchOf(s), contrastMissing: w.contrast[s.id].filter((r) => !r.ok) }));
                return { ...themeNames(t), ...(summary ? { id: t.id, name: t.name, builtin: t.builtin, retired: t.retired, defaultStyle: t.defaultStyle, offeredStyles: t.offeredStyles, basedOn: t.basedOn,
                    shapes: t.shapes || {}, componentCss: Object.keys(t.componentCss || {}), hasThemeCss: !!t.css } : { ...t, shapes: t.shapes || {} }), styles, componentCssState: w.components, cssWarnings: w.css };
            }),
            // `shapes`: every shape value a theme may set, with the built-in theme's value.
            vocabulary: { tokens: THEME_TOKENS, core: CORE_TOKENS, faces: themeFaceNames(), hooks: catalogueHooks(),
                shapes: SHAPE_TOKENS.map((s) => ({ ...s, builtin: builtinShapes()[s.name] ?? null })) },
        };
    }

    /** The themes that carry CSS for one component (for aimeat_ui_component_get). */
    async themesWithCss(componentId: string): Promise<Array<{ theme: string; status: string }>> {
        return (await this.listAll()).filter((t) => t.componentCss?.[componentId])
            .map((t) => ({ theme: t.id, status: componentCssState(componentId, t.componentCss[componentId]).status }));
    }

    /**
     * Whether the PRINCIPAL acting here may make this node's themes: the operator in person, or an
     * operator account's agent holding site:theme-write (services/operator/principal.ts). The HTTP
     * doors ask the same question through requireOperatorPrincipal; the tool surface asks here.
     */
    async callerIsOperator(caller: OperatorCaller): Promise<boolean> {
        return (await operatorName(this.storage, caller, THEME_WRITE_SCOPE)) !== null;
    }

    // ── Writing ──

    private async write(theme: Theme, event: string): Promise<void> {
        const key = THEME_KEY_PREFIX + theme.id;
        const existing = await this.storage.getMemory(this.systemGhii, key);
        const now = new Date().toISOString();
        await this.storage.setMemory({
            key, ownerGaii: this.systemGhii, value: theme, visibility: 'private', tags: ['themes', event], ttlHours: null,
            version: existing ? existing.version + 1 : 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
            // Every save keeps the one before: "Back to the version of <date>" (07 "Recovery").
            trackable: true,
        });
        emitChange('themes');
        await this.offered();
    }

    private editable(t: Theme): void {
        if (t.builtin) throw new ThemeError('READ_ONLY', `"${t.name}" is built in and read only; make a copy of it and change the copy.`, 409);
    }

    private async allStyleIds(): Promise<Set<string>> {
        return new Set((await this.listAll()).flatMap((t) => t.styles.map((s) => s.id)));
    }

    /**
     * One name, one theme (Jouni, 2026-09-24): a name another theme has is refused, the built-in and the
     * retired ones included, so the list and the look picker never show two themes the same. Compared
     * without case and outer spaces. `self` is the theme being renamed, which keeps its own name.
     */
    private async nameFree(name: string, self?: string): Promise<void> {
        const want = name.trim().toLowerCase();
        const other = (await this.listAll()).find((t) => t.id !== self && t.name.trim().toLowerCase() === want);
        if (other) {
            throw new ThemeError('NAME_TAKEN', `Another theme is already called "${other.name}"${other.retired ? ' (it is retired)' : ''}. Choose another name.`, 409);
        }
    }

    private async freeThemeId(name: string): Promise<string> {
        const stem = slug(name, 'theme');
        for (let n = 1; n < 100; n++) {
            const id = n === 1 ? stem : `${stem}-${n}`;
            if (!RESERVED_IDS.has(id) && ID_RE.test(id) && !(await this.get(id))) return id;
        }
        throw new ThemeError('CONFLICT', 'No free id for a theme of that name; choose another name.', 409);
    }

    private freeStyleId(stem: string, taken: Set<string>): string {
        const base = slug(stem, 'style').slice(0, 36);
        for (let n = 1; n < 100; n++) {
            const id = n === 1 ? base : `${base}-${n}`;
            if (STYLE_ID_RE.test(id) && !taken.has(id)) { taken.add(id); return id; }
        }
        throw new ThemeError('CONFLICT', 'No free id for a style of that name; choose another name.', 409);
    }

    /**
     * A new theme, a copy of `basedOn` (the Poster theme, id `aimeat`, by default): its styles, CSS and choices. The
     * theme's own fields may come in the same call; a style id there may name the copied style by its
     * old id (`paper`), since the caller cannot know the copy's new ids yet.
     */
    async create(input: ThemeInput & { basedOn?: string }, by: string): Promise<{ theme: Theme; warnings: ThemeWarnings }> {
        const base = await this.must(input.basedOn || BUILTIN_THEME);
        const name = (input.name ?? `${base.name} copy`).trim();
        if (!name || name.length > 60 || /[<>]/.test(name)) throw new ThemeError('INVALID_THEME', 'name: 1 to 60 characters, no angle brackets', 422);
        await this.nameFree(name);
        const id = await this.freeThemeId(name);
        const taken = await this.allStyleIds();
        const map = new Map<string, string>();
        const styles = base.styles.map((s) => {
            const sid = this.freeStyleId(`${id}-${s.id}`, taken);
            map.set(s.id, sid);
            return { ...s, id: sid, builtin: false };
        });
        const now = new Date().toISOString();
        const theme: Theme = {
            id, name, builtin: false, styles, defaultStyle: map.get(base.defaultStyle) ?? styles[0].id,
            offeredStyles: base.offeredStyles.map((s) => map.get(s)).filter((s): s is string => !!s),
            shapes: { ...(base.shapes || {}) }, componentCss: { ...(base.componentCss || {}) }, css: base.css ?? null, retired: false, basedOn: base.id,
            createdBy: by, createdAt: now, updatedBy: by, updatedAt: now,
        };
        const own: ThemeInput = {
            ...(input.css !== undefined ? { css: input.css } : {}),
            ...(input.shapes !== undefined ? { shapes: input.shapes } : {}),
            ...(input.defaultStyle !== undefined ? { defaultStyle: map.get(input.defaultStyle) ?? input.defaultStyle } : {}),
            ...(input.offeredStyles !== undefined ? { offeredStyles: Array.isArray(input.offeredStyles) ? input.offeredStyles.map((s) => map.get(s) ?? s) : input.offeredStyles } : {}),
            ...(input.retired !== undefined ? { retired: input.retired } : {}),
        };
        const made = applyInput(theme, own);
        await this.write(made, 'created');
        return { theme: made, warnings: this.warningsOf(made) };
    }

    /** A theme's own fields changed: name, shape values, theme CSS, default and offered styles, retired. */
    async update(id: string, input: ThemeInput, by: string, dryRun = false): Promise<{ theme: Theme; warnings: ThemeWarnings }> {
        const t = await this.must(id);
        this.editable(t);
        const next = applyInput(t, input);
        if (input.name !== undefined) await this.nameFree(next.name, t.id);
        next.updatedBy = by;
        next.updatedAt = new Date().toISOString();
        if (!dryRun) await this.write(next, 'updated');
        return { theme: next, warnings: this.warningsOf(next) };
    }

    /**
     * A style made or changed inside a theme. `styleId` null makes a new style, a copy of `basedOn`
     * (a style of this theme, its default by default). Contrast comes back as warnings.
     */
    async saveStyle(themeId: string, styleId: string | null, input: StyleInput & { basedOn?: string }, by: string, dryRun = false): Promise<{ theme: Theme; style: Style; warnings: ThemeWarnings }> {
        const t = await this.must(themeId);
        this.editable(t);
        const current = styleId ? t.styles.find((s) => s.id === styleId) : null;
        if (styleId && !current) throw new ThemeError('NOT_FOUND', `The theme "${t.name}" has no style "${styleId}".`, 404);
        const base = current ?? t.styles.find((s) => s.id === (input.basedOn || t.defaultStyle)) ?? builtinStyles()[0];
        const prepared = prepareStyle({ ...input, name: input.name ?? (current ? undefined : `${base.name} copy`) }, base);
        if (prepared.refused.length) throw new ThemeError('INVALID_STYLE', prepared.refused.join('; '), 422, { reasons: prepared.refused });
        const id = current ? current.id : this.freeStyleId(`${t.id}-${prepared.style.name}`, await this.allStyleIds());
        const style: Style = { ...prepared.style, id };
        const next: Theme = { ...t, styles: current ? t.styles.map((s) => (s.id === id ? style : s)) : [...t.styles, style], updatedBy: by, updatedAt: new Date().toISOString() };
        if (!dryRun) await this.write(next, current ? 'style-updated' : 'style-created');
        return { theme: next, style, warnings: this.warningsOf(next) };
    }

    /** Component CSS for one component in one theme; empty or null removes it. */
    async setComponentCss(themeId: string, componentId: string, css: string | null, by: string, dryRun = false): Promise<{ theme: Theme; state: ComponentCssState }> {
        const t = await this.must(themeId);
        this.editable(t);
        const text = css && css.trim() ? String(css) : null;
        if (text && !getUiComponent(componentId) && !(componentId in (t.componentCss || {}))) {
            throw new ThemeError('NOT_FOUND', `This server's interface has no component "${componentId}". aimeat_ui_component_list names them.`, 404);
        }
        if (text) {
            const err = lintCss(text).error;
            if (err) throw new ThemeError('CSS_DOES_NOT_PARSE', `Line ${err.line}: ${err.text}`, 422, { line: err.line });
        }
        const componentCss = { ...(t.componentCss || {}) };
        if (text) componentCss[componentId] = text; else delete componentCss[componentId];
        const next: Theme = { ...t, componentCss, updatedBy: by, updatedAt: new Date().toISOString() };
        if (!dryRun) await this.write(next, 'component-css');
        return { theme: next, state: text ? componentCssState(componentId, text) : { component: componentId, status: 'empty', reason: 'Removed.', warnings: [] } };
    }

    /** The versions a theme was saved as, newest first (the current one is not in the list). */
    async versions(themeId: string): Promise<Array<{ version: number; at: string; name: string }>> {
        const t = await this.must(themeId);
        if (t.builtin) return [];
        const rows = await this.storage.listMemoryHistory(this.systemGhii, THEME_KEY_PREFIX + themeId, { limit: 50 });
        return rows.map((r) => ({ version: r.version, at: r.recordedAt, name: (r.value as Theme | null)?.name ?? '' }));
    }

    /** Put an earlier version back; the version it replaces is kept too, so this can be undone. */
    async restore(themeId: string, version: number, by: string): Promise<{ theme: Theme; warnings: ThemeWarnings }> {
        const t = await this.must(themeId);
        this.editable(t);
        const rows = await this.storage.listMemoryHistory(this.systemGhii, THEME_KEY_PREFIX + themeId, { limit: 50 });
        const row = rows.find((r) => r.version === version);
        const old = row?.value as Theme | undefined;
        if (!old || !Array.isArray(old.styles)) throw new ThemeError('NOT_FOUND', `The theme "${t.name}" has no saved version ${version}.`, 404);
        const next: Theme = { ...old, id: t.id, builtin: false, updatedBy: by, updatedAt: new Date().toISOString() };
        await this.write(next, 'restored');
        return { theme: next, warnings: this.warningsOf(next) };
    }

    /**
     * The stylesheet and the warnings of a draft that is not saved: the editor's live frames (S5, S6,
     * S7). The draft is a whole theme as the editor holds it; nothing of it is stored.
     */
    preview(draft: Partial<Theme>): { stylesheet: string; warnings: ThemeWarnings; refused: string[] } {
        const refused: string[] = [];
        const styles: Style[] = [];
        for (const s of Array.isArray(draft.styles) ? draft.styles : []) {
            if (!s || typeof s !== 'object' || !STYLE_ID_RE.test(String(s.id))) { refused.push('a style without a valid id'); continue; }
            const base = builtinStyles().find((b) => b.id === s.id) ?? { ...builtinStyles()[0], id: s.id };
            const p = prepareStyle({ name: s.name, light: s.light, dark: s.dark, faces: s.faces, onlyMode: s.onlyMode, retired: s.retired }, base);
            refused.push(...p.refused.map((r) => `${s.id}: ${r}`));
            styles.push({ ...p.style, id: s.id, builtin: !!s.builtin && builtinStyles().some((b) => b.id === s.id) });
        }
        const componentCss: Record<string, string> = {};
        for (const [c, css] of Object.entries(draft.componentCss || {})) if (typeof css === 'string') componentCss[c] = css;
        const css = typeof draft.css === 'string' ? draft.css : null;
        // Shape values that do not pass are named and left out of the sheet, as a style's colours are.
        const shapes: Record<string, string> = {};
        for (const [k, v] of Object.entries(draft.shapes || {})) {
            if (v === '' || v === null) continue;
            const bad = checkShape(k, v);
            if (bad) refused.push(bad); else shapes[k] = String(v);
        }
        const theme = { id: 'draft', name: String(draft.name || 'draft'), styles, shapes, componentCss, css };
        return { stylesheet: themeSheet(theme), warnings: this.warningsOf(theme), refused };
    }

    // ── Who chooses ──

    /**
     * The operator's choices, changed through the same code the admin Config tab saves with
     * (services/config/apply.ts): whether people choose, which themes are available (live theme ids,
     * at least one), and the default theme (one of them). Every id is checked before anything is written.
     * `caller` is the operator's credential, which the route or the tool checked: the change is written
     * on the operator trail in its name.
     */
    async setPolicy(input: { personalChoice?: boolean; offered?: string[]; default?: string }, caller: SettingsActor): Promise<ThemeSnapshot> {
        const { applied, errors } = await applyConfigChanges({ config: this.config, storage: this.storage }, () => this.policyChanges(input));
        // Before the errors are answered: a part that was saved is on the trail, and reaches the node's
        // other processes, when another was not.
        recordSettingsChange(this.config, caller, applied);
        if (applied.length) emitChange('config');
        if (errors.length) throw new ThemeError('NOT_SAVED', errors.map((e) => `${e.path}: ${e.reason}`).join('; '), 500);
        return this.offered();
    }

    /** The settings a change of the choices writes, from the choices in use now: setPolicy asks it in the turn that saves them. */
    private async policyChanges(input: { personalChoice?: boolean; offered?: string[]; default?: string }): Promise<Array<{ path: string; value: unknown }>> {
        const themes = await this.listAll();
        const live = themes.filter((t) => !t.retired).map((t) => t.id);
        const current = this.policyFrom(themes);
        const offered = input.offered === undefined ? current.offered : input.offered;
        if (!Array.isArray(offered) || !offered.length || offered.some((id) => typeof id !== 'string' || !live.includes(id))) {
            throw new ThemeError('INVALID_POLICY', `offered: one or more themes that are not retired (${live.join(', ')})`, 422);
        }
        const def = input.default === undefined ? (offered.includes(current.default) ? current.default : offered[0]) : input.default;
        if (!offered.includes(def)) throw new ThemeError('INVALID_POLICY', `default: one of the available themes (${offered.join(', ')})`, 422);
        if (input.personalChoice !== undefined && typeof input.personalChoice !== 'boolean') throw new ThemeError('INVALID_POLICY', 'personalChoice: true or false', 422);
        const list = [...new Set(offered)].join(',');
        const changes = [
            ...(input.personalChoice !== undefined ? [{ path: 'themes.personal_choice', value: input.personalChoice }] : []),
            // The node's own default list is written as empty; anything else is written out, so
            // "Poster only" stays that way when a later version ships another theme.
            { path: 'themes.offered', value: list === DEFAULT_OFFERED.join(',') ? '' : list },
            { path: 'themes.default', value: def },
        ];
        const sealed = changes.map((c) => c.path).filter((p) => isSealed(this.config, p));
        if (sealed.length) throw new ThemeError('SEALED_CONFIG', sealRefusal(sealed[0]).message, 403);
        return changes;
    }

    // ── A person's choice ──

    async choiceGet(ghii: string): Promise<{ theme: string | null; style: string | null }> {
        const rec = await this.storage.getMemory(ghii, THEME_CHOICE_KEY);
        const v = (rec?.value ?? null) as { theme?: string; style?: string } | null;
        return { theme: typeof v?.theme === 'string' ? v.theme : null, style: typeof v?.style === 'string' ? v.style : null };
    }

    /** Save a person's choice to their account; refused when the operator decides for everybody. */
    async choiceSet(ghii: string, theme: string, style: string | undefined): Promise<{ theme: string; style: string }> {
        const snap = await this.offered();
        if (!snap.policy.personalChoice) throw new ThemeError('FIXED', 'This server shows one theme to everybody, so there is nothing to choose.', 409);
        const t = snap.themes.find((x) => x.id === theme);
        if (!t) throw new ThemeError('NOT_OFFERED', `"${theme}" is not a theme this server offers (${snap.themes.map((x) => x.id).join(', ')}).`, 422);
        const chosen = style ?? t.defaultStyle;
        if (!t.styles.some((s) => s.id === chosen)) throw new ThemeError('NOT_OFFERED', `"${chosen}" is not a style the theme "${t.name}" offers (${t.styles.map((s) => s.id).join(', ')}).`, 422);
        const existing = await this.storage.getMemory(ghii, THEME_CHOICE_KEY);
        const now = new Date().toISOString();
        await this.storage.setMemory({
            key: THEME_CHOICE_KEY, ownerGaii: ghii, value: { theme, style: chosen, at: now }, visibility: 'owner', tags: ['settings'], ttlHours: null,
            version: existing ? existing.version + 1 : 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
        });
        return { theme, style: chosen };
    }
}
