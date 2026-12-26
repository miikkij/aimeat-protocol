/**
 * @file src/services/app-space/promote.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Promote copies the draft side of an app space to its live side: the keys under one
 *   prefix, the files under one folder, or everything. It OVERWRITES AND ADDS, AND NEVER DELETES: a
 *   key or file the live side has and the draft does not stays. Who may promote is the owner, the
 *   owner's agents with app:write, and a co-developer at the publisher or full level (./access.ts).
 *
 *   EACH ITEM GOES THROUGH THE SAME WRITE: a key through storeSpaceKey (./memory.ts), a file through
 *   copyFileIntoSpace (./copy-file.ts) with its bytes copied. The quota is checked per item; the
 *   first refusal stops the promote, and the answer names what was copied and what was not, so a
 *   promote run again after a fix copies the rest. An item the live side already holds with the same
 *   content is passed over. One call copies at most PROMOTE_MAX items and answers `more: true` when
 *   others wait; the next call with the same scope passes over the copied ones and goes on.
 *
 *   The promote is written in the app's audit log (`space.promote`) with what it copied.
 * @structure promoteSpace · PROMOTE_MAX
 * @usage const out = await promoteSpace(deps, { caller, appId, prefix: 'levels.' });
 * @version-history
 *   v1.2.0 — 2026-12-22 — A call past 500 items goes on where the last one ended: it copied the same first
 *     500 again, so a larger space was never promoted whole. A copied file keeps its provenance record
 *     (security review portion 30).
 *   v1.1.0 — 2026-12-09 — A key under `adopt.` (the adopt tool's own record) is never copied to live.
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appSpaceOwner } from '../../utils/app-id.js';
import { stableStringify } from '../../utils/stable-json.js';
import { decideAppSpace, type AppSpaceAsk } from './access.js';
import { SPACE_KEY_PREFIX, RESERVED_SPACE_PREFIX, isSpaceKey, storeSpaceKey } from './memory.js';
import { SPACE_FILE_PREFIX, isSpacePath } from './files.js';
import { copyFileIntoSpace } from './internal/copy-file.js';
import { recordSpacePromote } from './audit.js';

/** The most keys and files one promote call copies. */
export const PROMOTE_MAX = 500;
const PAGE = 100;

type Deps = { storage: Storage; config: AimeatConfig };
type Refusal = { ok: false; status: number; code: string; message: string };

export interface PromoteResult {
  ok: true;
  keys: number;
  files: number;
  /** Items the live side already held with the same content: passed over, and not counted in the 500. */
  unchanged: number;
  /** True when more than PROMOTE_MAX items needed copying: call again with the same scope. */
  more: boolean;
  /** The item a refusal stopped at, and why; nothing after it was copied. */
  stopped?: { kind: 'keys' | 'files'; path: string; code: string; message: string };
}

export async function promoteSpace(
  deps: Deps,
  ask: Omit<AppSpaceAsk, 'act' | 'part' | 'side'> & { prefix?: string; folder?: string; only?: 'keys' | 'files' },
): Promise<PromoteResult | Refusal> {
  const { storage } = deps;
  if (ask.prefix && !/^[A-Za-z0-9._:-]{1,200}$/.test(ask.prefix)) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'prefix holds letters, digits, ".", "_", ":" or "-".' };
  }
  if (ask.folder && !isSpacePath(ask.folder.replace(/\/$/, ''))) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'folder is folders of letters, digits, ".", "_" and "-", joined by "/".' };
  }
  const d = await decideAppSpace(deps, { ...ask, act: 'promote' });
  if (!d.ok) return d;
  const draft = appSpaceOwner(d.app.appId, 'draft');
  const live = appSpaceOwner(d.app.appId, 'live');
  const result: PromoteResult = { ok: true, keys: 0, files: 0, unchanged: 0, more: false };
  let budget = PROMOTE_MAX;

  if (ask.only !== 'files') {
    let after: string | undefined;
    for (;;) {
      const rows = await storage.listMemory(draft, { prefix: SPACE_KEY_PREFIX + (ask.prefix ?? ''), limit: PAGE, ...(after ? { after } : {}) });
      for (const r of rows) {
        const key = r.key.slice(SPACE_KEY_PREFIX.length);
        if (!isSpaceKey(key) || key.startsWith(RESERVED_SPACE_PREFIX)) continue;
        const there = await storage.getMemory(live, r.key);
        if (there && stableStringify(there.value) === stableStringify(r.value)) { result.unchanged++; continue; }
        if (budget === 0) { result.more = true; break; }
        const out = await storeSpaceKey(deps, { app: d.app, side: 'live', key, value: r.value, principal: ask.caller.principal, scopes: ask.caller.scopes });
        if (!out.ok) { result.stopped = { kind: 'keys', path: key, code: out.code, message: out.message }; break; }
        result.keys++; budget--;
      }
      if (result.stopped || result.more || rows.length < PAGE) break;
      after = rows[rows.length - 1].key;
    }
  }

  if (ask.only !== 'keys' && !result.stopped && !result.more) {
    let after: string | undefined;
    for (;;) {
      const rows = await storage.listStorageFilesPage(draft, { prefix: SPACE_FILE_PREFIX + (ask.folder ?? ''), limit: PAGE, ...(after ? { after } : {}) });
      for (const meta of rows) {
        const out = await copyFileIntoSpace(deps, { owner: draft, key: meta.key, size: meta.size }, { owner: live, key: meta.key }, budget > 0);
        if (out.done === 'missing') continue;
        if (out.done === 'same') { result.unchanged++; continue; }
        if (out.done === 'waiting') { result.more = true; break; }
        if (out.done === 'refused') { result.stopped = { kind: 'files', path: meta.key.slice(SPACE_FILE_PREFIX.length), code: out.code, message: out.message }; break; }
        result.files++; budget--;
      }
      if (result.stopped || result.more || rows.length < PAGE) break;
      after = rows[rows.length - 1].key;
    }
  }

  await recordSpacePromote(storage, d.app, ask.caller.principal, {
    keys: result.keys, files: result.files, prefix: ask.prefix ?? null, folder: ask.folder ?? null,
  });
  return result;
}
