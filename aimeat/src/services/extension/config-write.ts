/**
 * @file src/services/extension/config-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one writer of an installed extension's config: the change a caller made to the copy
 *   it read is laid over the config stored NOW, and written only while the row is still the one it was
 *   laid over (storage.updateExtensionIf), re-read and laid over again when another write landed first.
 *
 *   WHY. An extension's config holds the owner's values and the node's own marks beside them: the
 *   operator's code hold (code-hold.ts), the installer's shared vault list (shared-vault-secrets.ts),
 *   the first-use keep (first-use-keep.ts), the unvetted host fields. Five code paths read the record,
 *   built the next config from that copy and wrote it whole: PATCH .../config (config-set.ts), the code
 *   hold, the shared vault list, the PATCH of one script and the in-place update. A write that landed
 *   between another's read and its write was dropped: an owner's config change could take the
 *   operator's code hold away and let unapproved code be switched on, or bring back a key share the
 *   installer had stopped (F-03b0406e0f, F-e76610d3d9, coherence review remark 5).
 *
 *   THE MERGE. Per key, three ways: a key the caller left as it read it takes the stored value (another
 *   writer's change survives); a key the caller changed or removed takes the caller's. Every caller
 *   still decides its own keys exactly as before; it only stops deciding the keys it never touched.
 * @structure mergeConfigChange(base, next, current) · writeExtensionConfig(storage, name, change) ·
 *   replaceExtensionConfig(storage, name, change)
 * @usage
 *   const updated = await writeExtensionConfig(storage, ext.name, { base: ext.config, next: nextConfig });
 *   if (!updated) return refuse(500, 'WRITE_NOT_APPLIED', …);
 * @version-history
 *   2026-12-29 — replaceExtensionConfig: the same write answers the record it replaced, so an update can
 *     say that it removed a grant given after the caller's read (email-policy-ask.ts).
 *   2026-12-18 — `newCode`: a write that stores new code removes a node-owned key (`emailPolicy`) its
 *     config does not carry, also one another writer set after the read, so an operator's email grant
 *     given to the old code while a script PATCH or a redeploy ran does not pass to the new code
 *     (change proof, portion 26).
 *   2026-12-17 — Initial (security review portion 26, F-03b0406e0f, F-e76610d3d9).
 */
import type { Storage, ExtensionRecord } from '../../storage/interface.js';
import { stableStringify } from '../../utils/stable-json.js';
import { NODE_OWNED_CONFIG_KEYS } from './manifest.js';

/** How many times a write lost to another is laid over again before it gives up. */
const ATTEMPTS = 5;

const same = (a: unknown, b: unknown): boolean => stableStringify(a ?? null) === stableStringify(b ?? null);

/** `config` without the node-owned keys (manifest.ts NODE_OWNED_CONFIG_KEYS) that `next` does not carry. */
function withoutNodeOwnedNotIn(config: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
    const out = { ...config };
    for (const key of NODE_OWNED_CONFIG_KEYS) if (!(key in next)) delete out[key];
    return out;
}

/**
 * `next` laid over `current`, judged against `base`, the copy `next` was made from: a key equal in
 * `base` and `next` takes `current`'s value (absent stays absent); any other key takes `next`'s.
 */
export function mergeConfigChange(
    base: Record<string, unknown> | undefined, next: Record<string, unknown>, current: Record<string, unknown> | undefined,
): Record<string, unknown> {
    const b = base ?? {};
    const c = current ?? {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(b), ...Object.keys(next), ...Object.keys(c)])) {
        const inBase = key in b;
        const inNext = key in next;
        const untouched = inBase === inNext && (!inBase || same(b[key], next[key]));
        if (untouched) {
            if (key in c) out[key] = c[key];
        } else if (inNext) {
            out[key] = next[key];
        }
    }
    return out;
}

interface ConfigChange {
    base: Record<string, unknown> | undefined; next: Record<string, unknown>; also?: Partial<ExtensionRecord>;
    /** The write stores new code: a node-owned key (`emailPolicy`) `next` does not carry is removed,
     *  also when another writer set it after `base` was read. Such a grant approves specific code,
     *  so one written while new code was on its way stays with the code it was given to. */
    newCode?: boolean;
}
type ConfigStore = Pick<Storage, 'getExtension' | 'updateExtensionIf'>;

/**
 * Write an extension's config, with `also` (other fields the same write sets, such as new code) beside
 * it. `base` is the config the caller read, `next` the config it would store. Answers the stored record,
 * or null when the extension is gone or the write kept losing to others.
 */
export async function writeExtensionConfig(storage: ConfigStore, name: string, change: ConfigChange): Promise<ExtensionRecord | null> {
    return (await replaceExtensionConfig(storage, name, change))?.record ?? null;
}

/**
 * The same write, answering also the record it replaced: what the extension held when this landed,
 * which the caller's own earlier read may not say (an operator's email grant approved in between).
 */
export async function replaceExtensionConfig(
    storage: ConfigStore, name: string, change: ConfigChange,
): Promise<{ record: ExtensionRecord; replaced: ExtensionRecord } | null> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const current = await storage.getExtension(name);
        if (!current) return null;
        const merged = mergeConfigChange(change.base, change.next, current.config);
        const config = change.newCode ? withoutNodeOwnedNotIn(merged, change.next) : merged;
        const written = await storage.updateExtensionIf(name, current, { ...(change.also ?? {}), config });
        if (written) return { record: written, replaced: current };
    }
    return null;
}
