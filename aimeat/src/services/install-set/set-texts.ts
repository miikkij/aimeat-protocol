/**
 * @file src/services/install-set/set-texts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The languages of an install bundle: its optional `texts` block, checked with the rest of
 *   the bundle, and the bundle as an owner reads it in the language of their account.
 *
 *   WHAT THE BLOCK IS. `texts` is keyed by language, and inside a language it repeats the keys of the
 *   bundle: `{ "<lang>": { organisms: { "<key>": { name?, description?, workspaces: { "<key>": { name?,
 *   summary?, readme?, rows: { "<space>": { "<row id>": { "<field>": "<text>" } } } } } } } } }`. It
 *   holds replacements only. What it leaves out stays as the bundle has it, and a bundle without the
 *   block installs as it always did. A node older than this file does not read the block and installs
 *   the bundle's own texts.
 *
 *   WHAT IT CANNOT CHANGE. A key, a row id, a field name, a number or a type: every name in the block
 *   must exist in the bundle, and a field takes a text only when that row already has a text there. A
 *   field whose schema lists its values (`enum`, `const`) or gives them a form (`format`, `pattern`) is
 *   a value and not a wording, so it is refused too. The bundle's own `name` is not in the block: it
 *   names the package in records and in prompts.
 *
 *   WHOSE LANGUAGE. The account the place is made for: the person who installs, or the owner a node
 *   operator's install set names, never the operator. English when the account has no language or the
 *   bundle does not have it. The install writes the chosen texts and keeps the hashes of what it wrote
 *   (set-examples.ts), and what it made is found by key in its record, so an install in another
 *   language later finds the same place, makes nothing twice and still knows an example from the
 *   person's own row.
 * @structure BundleTexts · parseBundleTexts() · bundleInLanguage() · ownerLanguage() · bundleForOwner()
 * @usage
 *   const bundle = await bundleForOwner(storage, `${owner}@${config.nodeId}`, parsed.value);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '../../i18n.js';
import { displayPrefsFor } from '../display-prefs.js';

type Obj = Record<string, unknown>;
type RowTexts = Record<string, Record<string, Record<string, string>>>;
interface WorkspaceTexts { name?: string; summary?: string; readme?: string; rows?: RowTexts }
interface OrganismTexts { name?: string; description?: string; workspaces?: Record<string, WorkspaceTexts> }
/** The checked block: per language, the texts by organism, workspace, space, row and field. */
export type BundleTexts = Partial<Record<Locale, { organisms: Record<string, OrganismTexts> }>>;

/** The parts of a bundle the block names (set-spec.ts has the whole types, and imports this file). */
interface TextWorkspace {
    key: string; name: string; manifest: Obj; readme?: string;
    schemas?: Record<string, Obj>;
    rows?: Record<string, Array<{ id: string; body: Obj }>>;
}
interface TextOrganism { key: string; name: string; description?: string; workspaces: TextWorkspace[] }
interface TextBundle { organisms: TextOrganism[]; texts?: BundleTexts }

/** All languages together. The lengths of the single texts are those of the texts they replace. */
export const MAX_TEXTS_BYTES = 256 * 1024;
const MAX_NAME = 200;
const MAX_DESCRIPTION = 2000;
const MAX_README = 20000;
const MAX_ROW_BYTES = 8 * 1024;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Ends the parse with a sentence the author of the bundle can act on. */
type Fail = (message: string) => never;

/** The object at `where`, whose keys are all among `allowed`; undefined when it is absent. */
function block(v: unknown, where: string, allowed: string[], fail: Fail): Obj | undefined {
    if (v === undefined) return undefined;
    if (!isObj(v)) return fail(`${where} is an object.`);
    const unknown = Object.keys(v).find(k => !allowed.includes(k));
    if (unknown !== undefined) fail(`${where} has "${unknown}". It can have: ${allowed.join(', ') || 'nothing'}.`);
    return v;
}

function wording(v: unknown, where: string, max: number, fail: Fail): string | undefined {
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || !v.trim() || v.length > max) return fail(`${where} is a text of 1 to ${max} characters.`);
    return v.trim();
}

/** The schema of one field of a row space, by the space's name or namespace. */
function fieldSchema(ws: TextWorkspace, space: string, field: string): Obj {
    const types = Array.isArray(ws.manifest.objectTypes) ? ws.manifest.objectTypes.filter(isObj) : [];
    const type = types.find(t => t.name === space || t.namespace === space);
    const schema = ws.schemas?.[String(type?.namespace ?? space)];
    const properties = isObj(schema?.properties) ? schema.properties : {};
    const own = Object.hasOwn(properties, field) ? properties[field] : undefined;
    return isObj(own) ? own : {};
}

function rowTexts(raw: unknown, where: string, ws: TextWorkspace, fail: Fail): RowTexts | undefined {
    const spaces = block(raw, where, Object.keys(ws.rows ?? {}), fail);
    if (!spaces) return undefined;
    const out: RowTexts = {};
    for (const [space, given] of Object.entries(spaces)) {
        const rows = ws.rows?.[space] ?? [];
        const byId = block(given, `${where}.${space}`, rows.map(r => r.id), fail) ?? {};
        out[space] = {};
        for (const [id, fields] of Object.entries(byId)) {
            const at = `${where}.${space}.${id}`;
            const body = rows.find(r => r.id === id)?.body ?? {};
            const words: Record<string, string> = {};
            for (const [field, text] of Object.entries(block(fields, at, Object.keys(body), fail) ?? {})) {
                if (typeof body[field] !== 'string') fail(`${at}.${field}: the row has no text there, and only a text has a language.`);
                const schema = fieldSchema(ws, space, field);
                if (['enum', 'const', 'format', 'pattern'].some(k => k in schema)) fail(`${at}.${field} is a value its schema fixes, so it is the same in every language.`);
                const max = typeof schema.maxLength === 'number' ? Math.min(schema.maxLength, MAX_ROW_BYTES) : MAX_ROW_BYTES;
                words[field] = wording(text, `${at}.${field}`, max, fail) as string;
            }
            if (Buffer.byteLength(JSON.stringify({ ...body, ...words }), 'utf8') > MAX_ROW_BYTES) fail(`${at}: the row is larger than ${MAX_ROW_BYTES} bytes in this language.`);
            out[space][id] = words;
        }
    }
    return out;
}

/** Drops the fields that are undefined, so a parsed block holds only what it was given. */
const given = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/**
 * The bundle's `texts`, checked against the bundle's own parts: a language the node does not have and a
 * name the bundle does not have are refused, and so is anything that is not a text. Undefined when the
 * bundle has no such block.
 */
export function parseBundleTexts(raw: unknown, organisms: TextOrganism[], fail: Fail): BundleTexts | undefined {
    if (raw === undefined) return undefined;
    if (!isObj(raw)) return fail('texts is an object of texts by language.');
    if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_TEXTS_BYTES) fail(`texts is larger than ${MAX_TEXTS_BYTES} bytes.`);
    const out: BundleTexts = {};
    for (const [lang, value] of Object.entries(raw)) {
        if (!(LOCALES as readonly string[]).includes(lang)) fail(`texts has the language "${lang}". The languages are: ${LOCALES.join(', ')}.`);
        const orgs: Record<string, OrganismTexts> = {};
        const listed = block(block(value, `texts.${lang}`, ['organisms'], fail)?.organisms, `texts.${lang}.organisms`, organisms.map(o => o.key), fail) ?? {};
        for (const [orgKey, orgValue] of Object.entries(listed)) {
            const org = organisms.find(o => o.key === orgKey) as TextOrganism;
            const at = `texts.${lang}.organisms.${orgKey}`;
            const o = block(orgValue, at, ['name', 'description', 'workspaces'], fail) ?? {};
            const workspaces: Record<string, WorkspaceTexts> = {};
            for (const [wsKey, wsValue] of Object.entries(block(o.workspaces, `${at}.workspaces`, org.workspaces.map(w => w.key), fail) ?? {})) {
                const ws = org.workspaces.find(w => w.key === wsKey) as TextWorkspace;
                const wsAt = `${at}.workspaces.${wsKey}`;
                const w = block(wsValue, wsAt, ['name', 'summary', 'readme', 'rows'], fail) ?? {};
                workspaces[wsKey] = given({
                    name: wording(w.name, `${wsAt}.name`, MAX_NAME, fail),
                    summary: wording(w.summary, `${wsAt}.summary`, MAX_DESCRIPTION, fail),
                    readme: wording(w.readme, `${wsAt}.readme`, MAX_README, fail),
                    rows: rowTexts(w.rows, `${wsAt}.rows`, ws, fail),
                });
            }
            orgs[orgKey] = given({
                name: wording(o.name, `${at}.name`, MAX_NAME, fail),
                description: wording(o.description, `${at}.description`, MAX_DESCRIPTION, fail),
                workspaces,
            });
        }
        out[lang as Locale] = { organisms: orgs };
    }
    return out;
}

function workspaceIn<W extends TextWorkspace>(ws: W, texts: WorkspaceTexts | undefined, lang: Locale): W {
    if (!texts) return ws;
    const manifest: Obj = { ...ws.manifest, language: lang };
    // The manifest repeats the workspace's name; the workspace is registered under `name`.
    if (texts.name && 'name' in manifest) manifest.name = texts.name;
    if (texts.summary) manifest.summary = texts.summary;
    const rows = ws.rows && Object.fromEntries(Object.entries(ws.rows).map(([space, list]) => [
        space, list.map(r => ({ ...r, body: { ...r.body, ...(texts.rows?.[space]?.[r.id] ?? {}) } })),
    ]));
    return { ...ws, manifest, ...(texts.name ? { name: texts.name } : {}), ...(texts.readme ? { readme: texts.readme } : {}), ...(rows ? { rows } : {}) };
}

/** The language the bundle's own texts are in, as its workspaces' manifests say; English when none says. */
const ownLanguageOf = (bundle: TextBundle): unknown => bundle.organisms.flatMap(o => o.workspaces).map(w => w.manifest.language).find(l => typeof l === 'string') ?? DEFAULT_LOCALE;

/**
 * The bundle with its texts in `lang`: the block of that language over the bundle's own texts. A
 * language the bundle does not have gives its English texts. The same object when nothing changes.
 */
export function bundleInLanguage<B extends TextBundle>(bundle: B, lang: Locale): B {
    if (!bundle.texts) return bundle;
    const chosen: Locale = bundle.texts[lang] || ownLanguageOf(bundle) === lang ? lang : DEFAULT_LOCALE;
    const texts = bundle.texts[chosen];
    if (!texts) return bundle;
    return {
        ...bundle,
        organisms: bundle.organisms.map(org => {
            const o = texts.organisms[org.key];
            if (!o) return org;
            return {
                ...org, ...(o.name ? { name: o.name } : {}), ...(o.description ? { description: o.description } : {}),
                workspaces: org.workspaces.map(ws => workspaceIn(ws, o.workspaces?.[ws.key], chosen)),
            };
        }),
    };
}

/** The language of an account (its GHII or account name): English when it has none the node speaks. */
export async function ownerLanguage(storage: Storage, owner: string | undefined): Promise<Locale> {
    if (!owner) return DEFAULT_LOCALE;
    const tag = String((await displayPrefsFor(storage, owner)).locale ?? '').toLowerCase().split(/[-_]/)[0];
    return LOCALES.find(l => l === tag) ?? DEFAULT_LOCALE;
}

/** The bundle as the account `owner` gets it. The account is read only for a bundle that has `texts`. */
export async function bundleForOwner<B extends TextBundle>(storage: Storage, owner: string, bundle: B): Promise<B> {
    return bundle.texts ? bundleInLanguage(bundle, await ownerLanguage(storage, owner)) : bundle;
}
