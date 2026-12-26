/**
 * @file src/services/extension/internal/person-bridge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.person` between the sandbox and the node: its interface, the guest object the
 *   prelude builds (runtime.ts buildSandboxScript) and the host functions behind it. Everything it does
 *   is in ./person-data.ts; this file only moves arguments and answers as JSON, so it imports nothing.
 * @structure ExtensionPersonApi · PERSON_GUEST_JS · personHostFunctions
 * @usage
 *   for (const [name, fn] of Object.entries(personHostFunctions(ctx.person))) host(name, fn);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */

/** What a script calls as ctx.person. */
export interface ExtensionPersonApi {
    /** One value of the extension's own space, or null. */
    get(key: string): Promise<unknown>;
    getVersioned(key: string): Promise<{ value: unknown; version: number } | null>;
    /** Answers as ctx.memory.set: a lost `ifVersion` writes nothing and answers the version that is there. */
    set(key: string, value: unknown, opts?: { ifVersion?: number }): Promise<{ ok: boolean; version: number | null }>;
    /** The keys of the space that start with `prefix`, without values. */
    list(prefix?: string): Promise<Array<{ key: string; version: number; updatedAt: string }>>;
    delete(key: string): Promise<boolean>;
    /** One record of the person's own memory, by its exact key: null when there is none. */
    read(key: string): Promise<unknown>;
    /** One stored file of the person's own, as ctx.files.read answers it. */
    readFile(ref: string): Promise<unknown>;
    /** What is declared, what the person allowed, and where they allow the rest. Never throws for a missing permission. */
    status(): Promise<{
        allowed: boolean; allow_url: string;
        areas: Array<{ id: string; kind: 'space' | 'memory' | 'file'; pattern: string | null; purpose: string; allowed: boolean }>;
    }>;
}

/** The guest side: `person: <this>` in the prelude's ctx. A key crosses raw, so the bridge refuses a missing one. */
export const PERSON_GUEST_JS = `__person_status ? {
            get:          async (key)              => __call(__person_get, [key]),
            getVersioned: async (key)              => __call(__person_getVersioned, [key]),
            set:          async (key, value, opts) => __call(__person_set, [key, JSON.stringify(value === undefined ? null : value), JSON.stringify(opts || {})]),
            list:         async (prefix)           => __call(__person_list, [prefix == null ? '' : String(prefix)]),
            delete:       async (key)              => __call(__person_delete, [key]),
            read:         async (key)              => __call(__person_read, [key]),
            readFile:     async (ref)              => __call(__person_readFile, [ref]),
            status:       async ()                 => __call(__person_status, []),
        } : undefined`;

/** The host functions by their names in GUEST_CALL_NAMES (host-bridge.ts); null for a run without ctx.person. */
export function personHostFunctions(person: ExtensionPersonApi | undefined): Record<string, ((...args: string[]) => Promise<unknown>) | null> {
    const on = (fn: (p: ExtensionPersonApi, ...args: string[]) => Promise<unknown>) => (person ? async (...args: string[]) => fn(person, ...args) : null);
    return {
        __person_get: on((p, key) => p.get(key!)),
        __person_getVersioned: on((p, key) => p.getVersioned(key!)),
        __person_set: on((p, key, value, opts) => p.set(key!, JSON.parse(value!), JSON.parse(opts || '{}') as { ifVersion?: number })),
        __person_list: on((p, prefix) => p.list(prefix)),
        __person_delete: on((p, key) => p.delete(key!)),
        __person_read: on((p, key) => p.read(key!)),
        __person_readFile: on((p, ref) => p.readFile(ref!)),
        __person_status: on(p => p.status()),
    };
}
