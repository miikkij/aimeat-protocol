/**
 * @file src/services/app-space/internal/list-cursor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `next_cursor` of an app space's key and file lists. A page ends at a stored key or
 *   path, and a list leaves out the entries its reader may not read, so the last one of a page may be
 *   one of those: its name went out as the cursor. Such a cursor is sealed (AES-256-GCM under a key
 *   derived from the node's own), padded to one length, and opens only for the list it came from. A
 *   cursor that names an entry the reader sees is that name, as it always was, and one a caller kept
 *   from before is still taken.
 * @structure listCursor(deps, owner, name, seen) · cursorAfter(deps, owner, cursor, valid)
 * @usage
 *   const after = await cursorAfter(deps, owner, ask.cursor, isSpaceKey);
 *   next_cursor: await listCursor(deps, owner, lastName, lastIsShown)
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, F-cfdd119996).
 */
import { createHmac } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { gcmOpen, gcmSeal } from '../../../utils/aes-gcm.js';
import { pseudonymKey } from '../../classification/pseudonymise.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** A sealed cursor starts with a character no key and no path starts with. */
const SEALED = '~';
/** Longer than any key (200) or path (300) with its length, so every sealed cursor is one size. */
const PADDED = 320;
const IV = 12;
const TAG = 16;

async function cursorKey(deps: Deps): Promise<Buffer> {
  return createHmac('sha256', await pseudonymKey(deps.storage, deps.config.nodeId)).update('app-space-list-cursor').digest();
}

/** The cursor of a page that ended at `name`: the name when the reader sees it, else sealed. */
export async function listCursor(deps: Deps, owner: string, name: string, seen: boolean): Promise<string> {
  if (seen) return name;
  const { iv, tag, ct } = gcmSeal(await cursorKey(deps), name.padEnd(PADDED, ' '), Buffer.from(owner, 'utf8'));
  return SEALED + Buffer.concat([iv, tag, ct]).toString('base64url');
}

/** The name a cursor stands for, or null for one this list never gave (the list then starts over). */
export async function cursorAfter(
  deps: Deps, owner: string, cursor: string | undefined, valid: (name: unknown) => name is string,
): Promise<string | null> {
  if (!cursor) return null;
  if (!cursor.startsWith(SEALED)) return valid(cursor) ? cursor : null;
  const buf = Buffer.from(cursor.slice(SEALED.length), 'base64url');
  if (buf.length !== IV + TAG + PADDED) return null;
  const key = await cursorKey(deps);
  try {
    const parts = { iv: buf.subarray(0, IV), tag: buf.subarray(IV, IV + TAG), ct: buf.subarray(IV + TAG) };
    const name = gcmOpen(key, parts, Buffer.from(owner, 'utf8')).toString('utf8').trimEnd();
    return valid(name) ? name : null;
  // eslint-disable-next-line aimeat/no-silent-catch -- a cursor another list or nobody made does not open; the list starts over, as for any cursor it cannot read
  } catch { return null; }
}
