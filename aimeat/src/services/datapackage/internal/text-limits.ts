/**
 * @file src/services/datapackage/internal/text-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long the words of a data package may be: its title, description, keywords, credit and
 *   change note, per language and per table. A publish writes them on the catalogue entry
 *   (../version-audience.ts), and every catalogue, DCAT and sitemap answer reads the entries of all
 *   packages (../catalogue-facts.ts), so one long text would go to every reader of every listing.
 *
 *   The limits hold a new or a grown text. A text the newest version already has may be published again,
 *   so a package from before the limits keeps getting its versions. What that version says is read from
 *   its descriptor only when the descriptor still has the content hash the service recorded: the file
 *   itself is one the owner's own apps and agents can write.
 * @structure CHANGES_MAX · longTextRefusal (textsOf and storedLengths inside)
 * @usage
 *   const tooLong = await longTextRefusal(storage, ownerGhii, input, trusted.pointer?.contentHash);
 *   if (tooLong) return { ok: false, code: 'INVALID_INPUT', message: tooLong, issues: [] };
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import type { Storage } from '../../../storage/interface.js';
import { INPUT_LIMITS } from '../../../models/input-limits.js';
import { logger } from '../../../utils/logger.js';
import { contentHashOf, descriptorKey, type AimeatBlock, type Descriptor, type PublishInput } from '../../datapackage-record/contract.js';

/** What changed since the previous version: free text a person or a producer writes. */
export const CHANGES_MAX = INPUT_LIMITS.text;

interface Text { field: string; length: number; max: number }

/** The words of a package, where a publish and a stored descriptor both have them. */
interface PackageTexts {
    title?: unknown;
    description?: unknown;
    keywords?: unknown;
    changes?: unknown;
    attribution?: unknown;
    i18n?: AimeatBlock['i18n'];
    resources?: ReadonlyArray<{ name: string; title?: unknown; description?: unknown }>;
}

/** Characters of a value as it is stored: a text's own, anything else's as JSON. */
const lengthOf = (v: unknown): number => (typeof v === 'string' ? v.length : v === undefined || v === null ? 0 : JSON.stringify(v).length);

function textsOf(p: PackageTexts): Text[] {
    const words = (at: string, w: { title?: unknown; description?: unknown; attribution?: unknown }): Text[] => [
        { field: `${at}title`, length: lengthOf(w.title), max: INPUT_LIMITS.title },
        { field: `${at}description`, length: lengthOf(w.description), max: INPUT_LIMITS.description },
        { field: `${at}attribution`, length: lengthOf(w.attribution), max: INPUT_LIMITS.description },
    ];
    return [
        ...words('', p),
        { field: 'keywords', length: Array.isArray(p.keywords) ? p.keywords.reduce<number>((n, k) => n + lengthOf(k), 0) : lengthOf(p.keywords), max: INPUT_LIMITS.description },
        { field: 'changes', length: lengthOf(p.changes), max: CHANGES_MAX },
        ...Object.entries(p.i18n ?? {}).flatMap(([lang, w]) => words(`i18n.${lang}.`, w ?? {})),
        ...(p.resources ?? []).flatMap(r => words(`resources.${r.name}.`, { title: r.title, description: r.description })),
    ];
}

/** How long each text of the published version is, by field; empty when there is none to trust. */
async function storedLengths(storage: Pick<Storage, 'getStorageFile'>, ownerGhii: string, name: string, contentHash: string | undefined): Promise<Map<string, number>> {
    const file = contentHash ? await storage.getStorageFile(ownerGhii, descriptorKey(name, contentHash)) : null;
    if (!file) return new Map();
    try {
        const d = JSON.parse(file.data.toString('utf8')) as Descriptor;
        if (contentHashOf(d) !== contentHash) return new Map();
        return new Map(textsOf({ ...d, changes: d.aimeat.changes, attribution: d.aimeat.attribution, i18n: d.aimeat.i18n }).map(t => [t.field, t.length]));
    } catch (err) {
        logger.warn('datapackage: the stored descriptor could not be read, so its texts are held to the limits', { owner: ownerGhii, package: name, error: String(err) });
        return new Map();
    }
}

/**
 * Why a text of this publish is not stored, naming the field and its limit, or null. `published` is the
 * content hash of the version the package stands on, as the service recorded it.
 */
export async function longTextRefusal(
    storage: Pick<Storage, 'getStorageFile'>, ownerGhii: string, input: PublishInput, published: string | undefined,
): Promise<string | null> {
    const long = textsOf({ ...input, attribution: input.provenance?.attribution, i18n: input.provenance?.i18n }).filter(t => t.length > t.max);
    if (!long.length) return null;
    const stored = await storedLengths(storage, ownerGhii, input.name, published);
    const refused = long.find(t => t.length > (stored.get(t.field) ?? 0));
    return refused ? `${refused.field} has ${refused.length} characters and takes at most ${refused.max}. Shorten it and publish again; nothing was written.` : null;
}
