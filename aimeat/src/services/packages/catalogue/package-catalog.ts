/**
 * @file services/packages/catalogue/package-catalog.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalogue fields of a package: what the Apps view shows a person before they
 *   install it (aimeat-apps catalogue/sovelluskatalogi-suunnitelma.md, B2). The name, a short
 *   summary and a long presentation per language, how a person takes it into use after the install
 *   (`guide`, Markdown per language), screenshots, a demo address, who it is for
 *   (`audience`), what it needs from the person (`requires`) and a category; and the languages of the
 *   app's own interface (`languages`, BCP 47 tags), who helps and how (`support`), what the setup
 *   help in the price contains (`setup`) and the app's legal pages (`legal`: privacy, terms, imprint,
 *   accessibility, support, each an https address), and what changed in this version for a person
 *   (`changes`; the version's `changelog` is the builder's), and what the app keeps, whose it is and
 *   where in the person's words (`stores`; the data maps are the builder's). A new version that names no catalogue
 *   keeps the previous one's, `changes` too, so a build that publishes a version sends its catalogue.
 *
 *   THE SHAPE is the item of aimeat-apps' catalog.json (spec `aimeat-apps.catalog/1`), so its build
 *   puts the file into a package unchanged except for one thing: `about` holds the text itself, per
 *   language, not the path of a file. `spec`, `app` and `packages` of that file are accepted and not
 *   kept: the package itself says which apps it holds. Any other key is refused, so a misspelt field
 *   is an error at publish and not an empty line on a customer's screen.
 *
 *   WHERE IT LIVES. In the version's manifest record, next to `expects` (package-expects.ts), and in
 *   the ZIP's manifest.yaml, so it survives an export, an import and a pull. A new version that names
 *   none keeps the previous version's.
 *
 *   NOT SIGNED. The attestation signs the components and their metadata, not these texts. They are
 *   presentation, fetched over HTTPS from the repository the node's settings name.
 * @structure CATALOG_SPEC · CATALOG_LANGS · PackageCatalog · parseCatalog(raw) · catalogOf(manifest)
 *   · manifestOf(expects, catalog) · withCatalog(manifest, catalog)
 * @usage
 *   const c = parseCatalog(req.body.catalog);
 *   if (!c.ok) return res.status(400).json(error(nodeId, 'INVALID_CATALOG', c.problems.join(' ')));
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B2).
 *   v1.1.0 — 2026-12-03 — The requirement kind `own-ai`: the person's own assistant over MCP, apart from `ai`.
 *   v1.2.0 — 2026-12-04 — `languages`, `support`, `setup`, `legal`, `changes` and `stores` (Jouni's review of the entry page).
 *   v1.2.1 — 2026-12-05 — manifestOf keeps `expects.packages` (hasExpects).
 *   v1.3.0 — 2026-12-11 — `guide`: how a person takes it into use, step by step, Markdown per language
 *     (at most 12 000 characters each), the text and not a file name, as `about`
 *     (wish-sovelluksen-k-ytt-notto-ohje-ja-speksit-luettelon-sivulle).
 */
import { hasExpects, type PackageExpects } from '../compose/package-expects.js';

export const CATALOG_SPEC = 'aimeat-apps.catalog/1';
export const CATALOG_LANGS = ['en', 'fi', 'es'] as const;
export type CatalogLang = (typeof CATALOG_LANGS)[number];
/** A text per language. English is always there; the others when the author wrote them. */
export type CatalogTexts = { en: string } & Partial<Record<Exclude<CatalogLang, 'en'>, string>>;

export const AUDIENCES = ['person', 'team', 'node'] as const;
export type CatalogAudience = (typeof AUDIENCES)[number];
/**
 * What a package needs from the person. `ai` is an AI key or OpenRouter on this node, which an app calls
 * (scope ai:use); `own-ai` is the person's own AI assistant connected over MCP, which does the work in a
 * chat and needs no key here.
 */
export const REQUIREMENT_KINDS = ['ai', 'own-ai', 'mail', 'api-key', 'oauth', 'service'] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];
export const SCREENSHOT_FORMS = ['phone', 'desktop'] as const;

export interface CatalogRequirement {
    kind: RequirementKind;
    /** Why the package needs it, in the reader's words. */
    why: CatalogTexts;
    /** The service or key by name, when there is one ("OpenRouter", "Stripe"). */
    name?: string;
}

export interface CatalogScreenshot {
    /** An https address of the picture. */
    src: string;
    form: (typeof SCREENSHOT_FORMS)[number];
    alt?: CatalogTexts;
}

/** The kinds of legal page an entry may link to. */
export const LEGAL_KINDS = ['privacy', 'terms', 'imprint', 'accessibility', 'support'] as const;
export interface CatalogLegalPage {
    kind: (typeof LEGAL_KINDS)[number];
    /** An https address of the page. */
    url: string;
}

export interface PackageCatalog {
    name: CatalogTexts;
    summary: CatalogTexts;
    /** The long presentation, Markdown, per language. */
    about?: CatalogTexts;
    /**
     * How a person takes it into use after the install, step by step: Markdown, per language. Get apps
     * shows it as "Taking it into use", and a person's own AI reads it to walk them through the setup.
     */
    guide?: CatalogTexts;
    screenshots: CatalogScreenshot[];
    /** Where to try it, an https address. */
    demo?: string;
    audience: CatalogAudience[];
    category?: string;
    requires: CatalogRequirement[];
    /** The languages of the app's own interface, as BCP 47 tags ("fi", "en", "pt-BR"). */
    languages?: string[];
    /** Who helps and how, in plain words. */
    support?: CatalogTexts;
    /** What the setup help in the price contains; only for an entry whose price includes it. */
    setup?: CatalogTexts;
    /** The app's legal pages: privacy notice, terms of use and the rest. */
    legal?: CatalogLegalPage[];
    /** What changed in this version, for a person (the version's `changelog` is the builder's). */
    changes?: CatalogTexts;
    /** What the app keeps, whose it is and where, in the person's words (the data maps are the builder's). */
    stores?: CatalogTexts;
}

const LIMITS = { name: 120, summary: 300, about: 20_000, guide: 12_000, why: 500, alt: 200, url: 2000, screenshots: 12, requires: 20, languages: 20, support: 400, setup: 800, legal: 7, changes: 600, stores: 600 } as const;
const KNOWN = new Set(['spec', 'app', 'packages', 'name', 'summary', 'about', 'guide', 'screenshots', 'demo', 'audience', 'category', 'requires', 'languages', 'support', 'setup', 'legal', 'changes', 'stores']);
/** A BCP 47 language tag in its usual short form: a language, then an optional script or region. */
const LANG_TAG = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function httpsUrl(v: unknown): string | null {
    if (typeof v !== 'string' || v.length > LIMITS.url || !URL.canParse(v)) return null;
    const u = new URL(v);
    return u.protocol === 'https:' ? u.toString() : null;
}

/** A JSON object from text, or why it is not one. */
function jsonObject(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
    let raw: unknown;
    try { raw = JSON.parse(text); }
    catch (err) { return { ok: false, reason: `not JSON: ${String(err).slice(0, 120)}` }; }
    return isObj(raw) ? { ok: true, value: raw } : { ok: false, reason: 'not a JSON object' };
}

/** One text per language, English required. `where` names the field in a problem. */
function texts(v: unknown, where: string, max: number, problems: string[], required = true): CatalogTexts | undefined {
    if (v === undefined || v === null) {
        if (required) problems.push(`${where} is required, as { "en": "...", "fi": "..." }.`);
        return undefined;
    }
    if (!isObj(v)) { problems.push(`${where} is an object of texts per language, such as { "en": "...", "fi": "..." }.`); return undefined; }
    const out: Record<string, string> = {};
    for (const [lang, text] of Object.entries(v)) {
        if (!(CATALOG_LANGS as readonly string[]).includes(lang)) { problems.push(`${where}.${lang}: the languages are ${CATALOG_LANGS.join(', ')}.`); continue; }
        if (typeof text !== 'string' || !text.trim()) { problems.push(`${where}.${lang} is a text that is not empty.`); continue; }
        if (text.length > max) { problems.push(`${where}.${lang} is ${text.length} characters, over ${max}.`); continue; }
        out[lang] = text.trim();
    }
    if (!out.en) { problems.push(`${where}.en is required: English is the language every reader falls back to.`); return undefined; }
    return out as CatalogTexts;
}

/**
 * Check a catalogue as an author sends it. Every problem is listed at once, so the author fixes
 * them in one go. `null` or `undefined` is "no catalogue", which is not an error.
 */
export function parseCatalog(raw: unknown): { ok: true; catalog: PackageCatalog | null } | { ok: false; problems: string[] } {
    if (raw === undefined || raw === null) return { ok: true, catalog: null };
    if (!isObj(raw)) return { ok: false, problems: ['catalog is an object (spec aimeat-apps.catalog/1).'] };
    const problems: string[] = [];
    for (const k of Object.keys(raw)) if (!KNOWN.has(k)) problems.push(`catalog.${k} is not a catalogue field (${[...KNOWN].join(', ')}).`);
    if (raw.spec !== undefined && raw.spec !== CATALOG_SPEC) problems.push(`catalog.spec is "${CATALOG_SPEC}" when it is given.`);

    const name = texts(raw.name, 'catalog.name', LIMITS.name, problems);
    const summary = texts(raw.summary, 'catalog.summary', LIMITS.summary, problems);
    const about = texts(raw.about, 'catalog.about', LIMITS.about, problems, false);
    const guide = texts(raw.guide, 'catalog.guide', LIMITS.guide, problems, false);
    for (const [field, value] of [['about', about], ['guide', guide]] as const) {
        for (const [lang, text] of Object.entries(value ?? {})) {
            // aimeat-apps' catalog.json names files here; the package carries the text they hold.
            if (/^[\w./-]+\.md$/.test(text)) problems.push(`catalog.${field}.${lang} names the file "${text}". Put the text of the file here instead.`);
        }
    }

    const screenshots: CatalogScreenshot[] = [];
    if (raw.screenshots !== undefined) {
        if (!Array.isArray(raw.screenshots)) problems.push('catalog.screenshots is a list.');
        else {
            if (raw.screenshots.length > LIMITS.screenshots) problems.push(`catalog.screenshots has ${raw.screenshots.length} pictures, over ${LIMITS.screenshots}.`);
            raw.screenshots.slice(0, LIMITS.screenshots).forEach((s, i) => {
                const where = `catalog.screenshots[${i}]`;
                if (!isObj(s)) { problems.push(`${where} is { "src": "https://...", "form": "phone" | "desktop" }.`); return; }
                const src = httpsUrl(s.src);
                if (!src) problems.push(`${where}.src is an https address.`);
                if (!(SCREENSHOT_FORMS as readonly unknown[]).includes(s.form)) problems.push(`${where}.form is one of ${SCREENSHOT_FORMS.join(', ')}.`);
                const alt = texts(s.alt, `${where}.alt`, LIMITS.alt, problems, false);
                if (src && (SCREENSHOT_FORMS as readonly unknown[]).includes(s.form)) {
                    screenshots.push({ src, form: s.form as CatalogScreenshot['form'], ...(alt ? { alt } : {}) });
                }
            });
        }
    }

    let demo: string | undefined;
    if (raw.demo !== undefined) {
        demo = httpsUrl(raw.demo) ?? undefined;
        if (!demo) problems.push('catalog.demo is an https address.');
    }

    const audience: CatalogAudience[] = [];
    if (!Array.isArray(raw.audience) || raw.audience.length === 0) problems.push(`catalog.audience is a list of one or more of ${AUDIENCES.join(', ')}.`);
    else for (const a of raw.audience) {
        if (!(AUDIENCES as readonly unknown[]).includes(a)) problems.push(`catalog.audience: "${String(a)}" is not one of ${AUDIENCES.join(', ')}.`);
        else if (!audience.includes(a as CatalogAudience)) audience.push(a as CatalogAudience);
    }

    let category: string | undefined;
    if (raw.category !== undefined) {
        if (typeof raw.category !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(raw.category)) problems.push('catalog.category is a lower-case word such as "business", at most 60 characters.');
        else category = raw.category;
    }

    const requires: CatalogRequirement[] = [];
    if (raw.requires !== undefined) {
        if (!Array.isArray(raw.requires)) problems.push('catalog.requires is a list.');
        else {
            if (raw.requires.length > LIMITS.requires) problems.push(`catalog.requires has ${raw.requires.length} entries, over ${LIMITS.requires}.`);
            raw.requires.slice(0, LIMITS.requires).forEach((r, i) => {
                const where = `catalog.requires[${i}]`;
                if (!isObj(r)) { problems.push(`${where} is { "kind": ..., "why": { "en": ... } }.`); return; }
                if (!(REQUIREMENT_KINDS as readonly unknown[]).includes(r.kind)) problems.push(`${where}.kind is one of ${REQUIREMENT_KINDS.join(', ')}.`);
                const why = texts(r.why, `${where}.why`, LIMITS.why, problems);
                if (r.name !== undefined && (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 80)) problems.push(`${where}.name is a short text.`);
                if ((REQUIREMENT_KINDS as readonly unknown[]).includes(r.kind) && why) {
                    requires.push({ kind: r.kind as RequirementKind, why, ...(typeof r.name === 'string' && r.name.trim() ? { name: r.name.trim() } : {}) });
                }
            });
        }
    }

    let languages: string[] | undefined;
    if (raw.languages !== undefined) {
        if (!Array.isArray(raw.languages) || raw.languages.length === 0) problems.push('catalog.languages is a list of one or more language tags, such as ["fi", "en"].');
        else if (raw.languages.length > LIMITS.languages) problems.push(`catalog.languages has ${raw.languages.length} languages, over ${LIMITS.languages}.`);
        else {
            const bad = raw.languages.filter(l => typeof l !== 'string' || !LANG_TAG.test(l));
            if (bad.length) problems.push(`catalog.languages: ${bad.map(String).join(', ')} is not a language tag such as "fi", "en" or "pt-BR".`);
            else languages = [...new Set(raw.languages as string[])];
        }
    }
    const support = texts(raw.support, 'catalog.support', LIMITS.support, problems, false);
    const setup = texts(raw.setup, 'catalog.setup', LIMITS.setup, problems, false);
    const changes = texts(raw.changes, 'catalog.changes', LIMITS.changes, problems, false);
    const stores = texts(raw.stores, 'catalog.stores', LIMITS.stores, problems, false);
    const legal: CatalogLegalPage[] = [];
    if (raw.legal !== undefined) {
        if (!Array.isArray(raw.legal)) problems.push('catalog.legal is a list of { "kind": ..., "url": "https://..." }.');
        else {
            if (raw.legal.length > LIMITS.legal) problems.push(`catalog.legal has ${raw.legal.length} pages, over ${LIMITS.legal}.`);
            raw.legal.slice(0, LIMITS.legal).forEach((p, i) => {
                const where = `catalog.legal[${i}]`;
                if (!isObj(p)) { problems.push(`${where} is { "kind": ..., "url": "https://..." }.`); return; }
                const url = httpsUrl(p.url);
                if (!(LEGAL_KINDS as readonly unknown[]).includes(p.kind)) problems.push(`${where}.kind is one of ${LEGAL_KINDS.join(', ')}.`);
                if (!url) problems.push(`${where}.url is an https address.`);
                if (url && (LEGAL_KINDS as readonly unknown[]).includes(p.kind)) legal.push({ kind: p.kind as CatalogLegalPage['kind'], url });
            });
        }
    }

    if (problems.length > 0 || !name || !summary) return { ok: false, problems };
    return {
        ok: true,
        catalog: {
            name, summary, ...(about ? { about } : {}), ...(guide ? { guide } : {}), screenshots, ...(demo ? { demo } : {}),
            audience, ...(category ? { category } : {}), requires,
            ...(languages ? { languages } : {}), ...(support ? { support } : {}), ...(setup ? { setup } : {}),
            ...(legal.length ? { legal } : {}), ...(changes ? { changes } : {}), ...(stores ? { stores } : {}),
        },
    };
}

/** The catalogue a version's manifest record holds, or null. A stored one that no longer checks is null. */
export function catalogOf(manifest: unknown): PackageCatalog | null {
    let raw: unknown = manifest;
    if (typeof manifest === 'string') {
        if (!manifest.trim()) return null;
        // A manifest that is not a JSON object holds no catalogue.
        const parsed = jsonObject(manifest);
        if (!parsed.ok) return null;
        raw = parsed.value;
    }
    const c = isObj(raw) ? raw.catalog : undefined;
    if (c === undefined) return null;
    const parsed = parseCatalog(c);
    return parsed.ok ? parsed.catalog : null;
}

/** The manifest record for these expectations and this catalogue, or '' when there is neither. */
export function manifestOf(expects: PackageExpects, catalog: PackageCatalog | null): string {
    const anyExpects = hasExpects(expects);
    if (!anyExpects && !catalog) return '';
    return JSON.stringify({ ...(anyExpects ? { expects } : {}), ...(catalog ? { catalog } : {}) });
}

/**
 * `manifest` with its catalogue replaced by `catalog` and every other key kept, or null when the
 * manifest is text that is not a JSON object, which a catalogue cannot be added to without losing it.
 */
export function withCatalog(manifest: string, catalog: PackageCatalog | null): string | null {
    if (!manifest.trim()) return catalog ? JSON.stringify({ catalog }) : '';
    const parsed = jsonObject(manifest);
    if (!parsed.ok) return null;
    const next: Record<string, unknown> = { ...parsed.value };
    if (catalog) next.catalog = catalog; else delete next.catalog;
    return Object.keys(next).length > 0 ? JSON.stringify(next) : '';
}
