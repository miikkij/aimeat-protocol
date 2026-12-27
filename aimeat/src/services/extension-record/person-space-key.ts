/**
 * @file src/services/extension-record/person-space-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The keys of an extension's own space in a person's memory:
 *   `ext.space.<name>.<part>.<key>`, in the person's own namespace, always `private`. A leaf module.
 *
 *   THE NAME. An extension's stored name is lowercase letters, digits and dashes with at most one `/`
 *   (EXT_ADDRESS_PATTERN), so `/` is stored as `~`, which no name contains: `alice/weather` is
 *   `alice~weather`, and two names never give one text.
 *
 *   THE PART keeps a name that is used again apart from the extension that had it before. It is 12 hex
 *   characters of SHA-256 over the installing account's name and the moment that account was made, so
 *   another installer has another part, and so has a later account that took the same account name. The
 *   person's records of the earlier extension stay theirs, under the earlier part. The same installer who
 *   installs again has the same part; the permission is asked again, because it is bound to one install
 *   (./person-permission.ts).
 * @structure PERSON_SPACE_PREFIX · PERSON_PERMISSION_PURPOSE · spaceNameOf() · extensionOfSpaceName() · spacePart() · spaceRoot() ·
 *   parseSpaceKey() · SPACE_KEY_RE
 * @usage const root = spaceRoot('alice/weather', part);   // ext.space.alice~weather.<part>.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { createHash } from 'node:crypto';

export const PERSON_SPACE_PREFIX = 'ext.space.';

/**
 * The purpose of the consent record that holds a person's permission (./person-permission.ts). Here, in
 * a leaf, because the general consent service refuses to withdraw one for an agent and leaves these out
 * of its count.
 */
export const PERSON_PERMISSION_PURPOSE = 'extension_person_data';

/** The key a script gives inside its space: 1 to 120 characters, no slash and no wildcard. */
export const SPACE_KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}$/;

export const spaceNameOf = (extName: string): string => extName.replace('/', '~');
export const extensionOfSpaceName = (stored: string): string => stored.replace('~', '/');

/** The part of one installer. `madeAt` is the installing account's createdAt. */
export function spacePart(installer: string, madeAt: string): string {
    const at = Date.parse(madeAt);
    return createHash('sha256').update(`${installer}\n${Number.isFinite(at) ? at : madeAt}`).digest('hex').slice(0, 12);
}

export const spaceRoot = (extName: string, part: string): string => `${PERSON_SPACE_PREFIX}${spaceNameOf(extName)}.${part}.`;

/** The extension, part and inner key a stored key names, or null when it is no key of a space. */
export function parseSpaceKey(key: string): { extension: string; part: string; key: string } | null {
    const m = /^ext\.space\.([a-z0-9~-]+)\.([0-9a-f]{12})\.(.+)$/.exec(key);
    return m ? { extension: extensionOfSpaceName(m[1]!), part: m[2]!, key: m[3]! } : null;
}
