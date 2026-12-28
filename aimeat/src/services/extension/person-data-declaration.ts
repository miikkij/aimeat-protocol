/**
 * @file src/services/extension/person-data-declaration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an extension says it does with the data of the person it runs for: the manifest's
 *   top-level `person_data`.
 *
 *     person_data:
 *       space: { purpose: "Remembers your city between visits" }
 *       reads:
 *         - { kind: memory, pattern: "notes.trip.*", purpose: "Reads the trip notes you plan with" }
 *         - { kind: file, pattern: "receipts/**", purpose: "Reads the receipts you ask it to sum up" }
 *
 *   `space` is a small place of the extension's own in the person's memory. Each entry of `reads` names
 *   records or files of the person's own that the scripts read. The declaration allows nothing by
 *   itself: the person allows each area on one page (./person-permission.ts), and ctx.person
 *   (./person-data.ts) reaches only what is declared and allowed. An extension without the block has no
 *   ctx.person, and its details say that it declared nothing (`person_data: null`).
 *
 *   WHAT A PATTERN MAY NOT COVER. Everything (`*`, `**`, or a wildcard in the first part), a key this
 *   node acts on or writes itself, a stored credential, a record of an organism's shared space (the
 *   manifest's `workspace:` is the way to those), and another extension's space (`ext.space.`).
 *   coversForbiddenKey() decides it from the literal text before the first wildcard, so a pattern that
 *   only could match such a key is refused too; mayReadKey() asks the same of the exact key at run time.
 *
 *   WHICH TEXT IS A KEY. isReadKey() answers it before a pattern is matched: at most READ_KEY_MAX
 *   characters, and only text the storage keeps as it was sent.
 *
 *   A leaf module: it reads key lists and strings, and no storage.
 * @structure PERSON_DATA_KEY · READ_KEY_MAX · PersonArea · PersonDataDeclaration · parsePersonData() ·
 *   personDataOf() · areasOf() · areaId() · isReadKey() · mayReadKey() · areaCovers()
 * @usage
 *   const parsed = parsePersonData(manifest.person_data);   // { ok, decl } | { ok: false, message }
 *   const decl = personDataOf(ext.config);                    // PersonDataDeclaration | null
 * @version-history
 *   2026-12-28 — READ_KEY_MAX and isReadKey: a script names a key that can exist (security review portion 86).
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { isStorableText } from '../../models/input-limits.js';
import { consentMatchPattern } from '../../storage/pattern-utils.js';
import {
    RESERVED_OWNER_KEY_PREFIXES, SERVER_WRITTEN_KEYS, SERVER_WRITTEN_KEY_PREFIXES, SERVICE_OWNED_KEYS,
    SERVICE_OWNED_KEY_PREFIXES, isReservedServerKey,
} from '../../utils/reserved-keys.js';
import { AGENT_KEY_PREFIXES, SECRET_RECORD_KEYS, isSecretRecordKey } from '../secret/records.js';
import { PERSON_SPACE_PREFIX } from '../extension-record/person-space-key.js';

/** Where `person_data` is stored on the record's config. __-prefixed, so `config:` cannot set it. */
export const PERSON_DATA_KEY = '__personData';

/** One thing the person allows or does not allow. `pattern` is absent for the extension's own space. */
export interface PersonArea { kind: 'space' | 'memory' | 'file'; pattern?: string; purpose: string }

export interface PersonDataDeclaration {
    space?: { purpose: string };
    reads: Array<{ kind: 'memory' | 'file'; pattern: string; purpose: string }>;
}

const MAX_READS = 20;
const MAX_PATTERN = 200;
const MAX_PURPOSE = 300;

/** Keys an extension never reads from a person, whatever it declares, beyond the reserved and secret ones. */
const NEVER_PREFIXES: readonly string[] = [PERSON_SPACE_PREFIX, 'organism.'];

const FORBIDDEN_PREFIXES: readonly string[] = [
    ...RESERVED_OWNER_KEY_PREFIXES, ...SERVER_WRITTEN_KEY_PREFIXES, ...SERVICE_OWNED_KEY_PREFIXES,
    ...AGENT_KEY_PREFIXES, ...NEVER_PREFIXES,
];
const FORBIDDEN_KEYS: readonly string[] = [...SERVER_WRITTEN_KEYS, ...SERVICE_OWNED_KEYS, ...SECRET_RECORD_KEYS];

/** Characters a pattern may hold: a key's own, `*`, and no control character or quote. */
const PATTERN_RE = /^[^\s"'`<>\\]+$/;

/** One part of a pattern: a star or two, or a word without one. */
const WHOLE_PART_RE = /^(?:\*{1,2}|[^*]*)$/;

/** True when a memory pattern covers, or could cover, a key no extension reads. */
function coversForbiddenKey(pattern: string): boolean {
    const star = pattern.indexOf('*');
    if (star < 0) return !mayReadKey(pattern);
    const head = pattern.slice(0, star);
    return FORBIDDEN_PREFIXES.some(p => head.startsWith(p) || p.startsWith(head))
        || FORBIDDEN_KEYS.some(k => consentMatchPattern(pattern, k));
}

/**
 * The longest key a script may ask for, in characters: the most bytes PostgreSQL keeps in one entry of
 * a B-tree index (2704), and every memory record and every file is indexed by its key. The routes and
 * tools that write keys set no single lower limit, so a lower number here could refuse a stored key.
 */
export const READ_KEY_MAX = 2704;

/** Can this text be the key of a stored record or file? A NUL or half a surrogate pair is in none. */
export function isReadKey(key: string): boolean {
    return key.length > 0 && key.length <= READ_KEY_MAX && isStorableText(key);
}

/** May an extension read this exact memory key of a person at all? */
export function mayReadKey(key: string): boolean {
    return !isReservedServerKey(key) && !isSecretRecordKey(key) && !NEVER_PREFIXES.some(p => key.startsWith(p));
}

/** The problem with one pattern, or null. */
function patternProblem(kind: 'memory' | 'file', pattern: string): string | null {
    if (pattern.length > MAX_PATTERN || !PATTERN_RE.test(pattern)) return `is not a pattern of at most ${MAX_PATTERN} characters without spaces and quotes`;
    // `*` is one part and `**` the rest, as consentMatchPattern reads them; a star inside a word is a
    // literal there, so it would match nothing the author meant.
    const parts = pattern.split(/[./]/);
    if (!parts.every(part => WHOLE_PART_RE.test(part))) {
        return 'has a * inside a word. Write * as a whole part (notes.*) or ** for the rest (notes.**)';
    }
    if (parts[0]!.startsWith('*')) {
        return `covers everything. Start it with a fixed part, as ${kind === 'memory' ? 'notes.*' : 'receipts/**'}`;
    }
    // consentMatchPattern ends a part at a dot too, so `receipts/*` misses `receipts/coffee.txt`, which
    // is what its author meant.
    if (kind === 'file' && /(^|[^*])\/\*$/.test(pattern)) return `covers no file whose name has a dot. Write ${pattern}* for the files under ${pattern.slice(0, -1)}`;
    if (kind === 'file' && (pattern.startsWith('/') || pattern.includes('@'))) return 'names a file key without a leading / and without an account';
    if (kind === 'memory' && coversForbiddenKey(pattern)) {
        return 'covers keys no extension reads: a setting or record this node acts on or writes itself, a stored credential, an organism\'s record, or an extension\'s space';
    }
    return null;
}

/** Validate `person_data` as the manifest wrote it. Absent is fine and declares nothing. */
export function parsePersonData(raw: unknown): { ok: true; decl: PersonDataDeclaration | null } | { ok: false; message: string } {
    const bad = (message: string) => ({ ok: false as const, message });
    if (raw === undefined || raw === null) return { ok: true, decl: null };
    if (typeof raw !== 'object' || Array.isArray(raw)) return bad('person_data must be { space?: { purpose }, reads?: [{ kind, pattern, purpose }] }');
    const block = raw as Record<string, unknown>;
    const extra = Object.keys(block).find(k => k !== 'space' && k !== 'reads');
    if (extra) return bad(`person_data has an unknown field "${extra}"; it takes space and reads`);
    const purposeOf = (at: string, v: unknown): { text: string } | { message: string } => {
        const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
        if (!text) return { message: `${at}.purpose must say in one sentence what the data is used for; the person reads it when they are asked` };
        return text.length > MAX_PURPOSE ? { message: `${at}.purpose may have at most ${MAX_PURPOSE} characters` } : { text };
    };
    const decl: PersonDataDeclaration = { reads: [] };
    if (block.space !== undefined && block.space !== null) {
        const s = block.space as Record<string, unknown>;
        if (typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some(k => k !== 'purpose')) return bad('person_data.space must be { purpose }');
        const purpose = purposeOf('person_data.space', s.purpose);
        if ('message' in purpose) return bad(purpose.message);
        decl.space = { purpose: purpose.text };
    }
    if (block.reads !== undefined && block.reads !== null) {
        if (!Array.isArray(block.reads)) return bad('person_data.reads must be a list of { kind, pattern, purpose }');
        if (block.reads.length > MAX_READS) return bad(`person_data.reads may name at most ${MAX_READS} patterns`);
        for (const [i, entry] of block.reads.entries()) {
            const at = `person_data.reads[${i}]`;
            const e = entry as Record<string, unknown> | null;
            if (!e || typeof e !== 'object' || Array.isArray(e)) return bad(`${at} must be { kind, pattern, purpose }`);
            const unknown = Object.keys(e).find(k => k !== 'kind' && k !== 'pattern' && k !== 'purpose');
            if (unknown) return bad(`${at} has an unknown field "${unknown}"`);
            if (e.kind !== 'memory' && e.kind !== 'file') return bad(`${at}.kind must be memory or file`);
            if (typeof e.pattern !== 'string' || !e.pattern) return bad(`${at}.pattern must be a key pattern, as notes.* or receipts/**`);
            const problem = patternProblem(e.kind, e.pattern);
            if (problem) return bad(`${at}.pattern "${e.pattern}" ${problem}`);
            const purpose = purposeOf(at, e.purpose);
            if ('message' in purpose) return bad(purpose.message);
            if (decl.reads.some(r => r.kind === e.kind && r.pattern === e.pattern)) return bad(`${at} declares ${e.kind} "${e.pattern}" twice`);
            decl.reads.push({ kind: e.kind, pattern: e.pattern, purpose: purpose.text });
        }
    }
    if (!decl.space && decl.reads.length === 0) return bad('person_data declares nothing: give it space, reads or both, or leave the block out');
    return { ok: true, decl };
}

/** The declaration stored on a record's config, or null when the extension declared none. */
export function personDataOf(config: Record<string, unknown> | undefined): PersonDataDeclaration | null {
    const raw = config?.[PERSON_DATA_KEY] as PersonDataDeclaration | undefined;
    return raw && typeof raw === 'object' && Array.isArray(raw.reads) ? raw : null;
}

/** The declared areas as one list: what the person is asked about, in the manifest's order. */
export function areasOf(decl: PersonDataDeclaration | null): PersonArea[] {
    if (!decl) return [];
    return [...(decl.space ? [{ kind: 'space' as const, purpose: decl.space.purpose }] : []), ...decl.reads.map(r => ({ ...r }))];
}

/** One area's name in the API: `space`, `memory:<pattern>` or `file:<pattern>`. */
export function areaId(area: { kind: string; pattern?: string }): string {
    return area.kind === 'space' ? 'space' : `${area.kind}:${area.pattern ?? ''}`;
}

/** Does this declared area cover the key a script reads? */
export function areaCovers(area: PersonArea, kind: 'memory' | 'file', key: string): boolean {
    return area.kind === kind && consentMatchPattern(area.pattern ?? '', key);
}
