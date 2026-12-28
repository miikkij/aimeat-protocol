/**
 * @file src/services/moderation/component-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which extension or cortex a report or a decision names. Its target id is the stored name, and
 *   an answer shows a component by three names (services/component-address/address.ts nameFieldsOf): the short
 *   one of its manifest, the full `<owner>/<name>`, and the stored one.
 *
 *   A full name is read by the shared resolver, so it means here what it means in every other address. A
 *   short name is not read by it: for a call the record that has the plain name comes first, but somebody
 *   who reports content by the name they saw may mean the one of any account. When one component has the
 *   name it is that one, and when several do the caller is told their full names and picks.
 *
 *   A reader is told only of components they can see (`Reader`), so an answer names nobody's private cortex.
 * @structure Reader · NamedTarget · isComponent() · targetNamed() · severalHolders()
 * @usage const { id, several } = await targetNamed(storage, type, text, config, { name: 'alice' });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, H-2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { contentWithheld } from '../../storage/withheld.js';
import { localAccountOf } from '../../utils/gaii.js';
import { isNodeSeedLock } from '../../utils/node-seed-lock.js';
import { findCortex, findExtension, nameFieldsOf, shortNameOf } from '../component-address/address.js';
import { resolveTargetId } from './target.js';

/** Who asks: an account name, or null for nobody known. `staff`: somebody who moderates the node. */
export interface Reader { name: string | null; staff?: 'moderator' | 'operator' }

/**
 * `id`: the target id, or the text as it came when it names nothing or several. `several`: the full names
 * when more than one component has the name. `stored`: the text is itself the stored name of one of them.
 */
export interface NamedTarget { id: string; several: string[]; stored: boolean }

type Component = { name: string; installedBy: string; visibility?: string };

export const isComponent = (type: string): type is 'extension' | 'cortex' => type === 'extension' || type === 'cortex';

/** May this reader know of the component? Every account lists the extensions; a cortex may be private. */
function seenBy(reader: Reader, type: 'extension' | 'cortex', rec: Component): boolean {
    if (reader.staff === 'operator' || (reader.name && localAccountOf(rec.installedBy) === reader.name)) return true;
    if (type === 'cortex' && rec.visibility !== 'public' && !isNodeSeedLock(rec.installedBy)) return false;
    return reader.staff === 'moderator' || !contentWithheld(rec.installedBy, type, rec.name);
}

/** `<account>@<node>/<name>` as `<account>/<name>`; any other text as it is. */
function addressOf(text: string): string {
    const slash = text.indexOf('/');
    const holder = text.slice(0, Math.max(0, slash));
    // An account of another node names nobody here, so its text stays.
    const account = holder.includes('@') ? localAccountOf(holder) : null;
    return account ? `${account}${text.slice(slash)}` : text;
}

/** The target id that `text` names for this reader: resolveTargetId, and an extension or a cortex by any of its names. */
export async function targetNamed(storage: Storage, type: string, text: string, config: Pick<AimeatConfig, 'nodeId'>, reader: Reader): Promise<NamedTarget> {
    const id = await resolveTargetId(storage, type, text, config);
    if (!isComponent(type) || !id) return { id, several: [], stored: true };
    const address = addressOf(id);
    if (address.includes('/')) {
        const rec = type === 'extension' ? await findExtension(storage, address) : await findCortex(storage, address);
        return rec && seenBy(reader, type, rec) ? { id: rec.name, several: [], stored: rec.name === id } : { id, several: [], stored: false };
    }
    const nameEndsWith = `/${address}`;
    const [plain, listed] = type === 'extension'
        ? await Promise.all([storage.getExtension(address), storage.listExtensions({ lean: true, nameEndsWith })])
        : await Promise.all([storage.getCortexExtension(address), storage.listCortexExtensions({ lean: true, nameEndsWith })]);
    // The storage filters by the end of the name, so the short name is compared here.
    const found = [...(plain ? [plain] : []), ...listed.filter(r => shortNameOf(r.name) === address)].filter(r => seenBy(reader, type, r));
    if (found.length > 1) return { id, several: found.map(r => nameFieldsOf(r).full_name).sort(), stored: !!plain };
    return found[0] ? { id: found[0].name, several: [], stored: found[0].name === id } : { id, several: [], stored: !!plain };
}

/** The refusal of a name that several components have: it names each of them in full. */
export function severalHolders(type: string, { id, several }: Pick<NamedTarget, 'id' | 'several'>): { ok: false; status: number; code: string; message: string } {
    return {
        ok: false, status: 409, code: 'SEVERAL_HOLDERS',
        message: `${several.length} accounts have ${type === 'cortex' ? 'a cortex' : 'an extension'} named ${id}. Give the full name of the one you mean: ${several.slice(0, 20).join(', ')}.`,
    };
}
