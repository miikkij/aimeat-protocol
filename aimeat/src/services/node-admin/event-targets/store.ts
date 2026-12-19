/**
 * @file src/services/node-admin/event-targets/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the operator's list of event targets is kept: one record,
 *   `security.event-targets`, under the node's own security account, written on its version
 *   (services/record-cas.ts). Each process holds a copy with the secrets opened and hands it to the
 *   exporter (siem-export.ts setListedTargets), which reads it on every event without waiting.
 *
 *   SECRETS. A target's secret (an OTLP header's value, a webhook's signing secret) is sealed with
 *   the node's data key and bound to this node (encryptBound), so the ciphertext opens on no other
 *   node and no route or tool answers it. A node without a data key stores no secret. A secret this
 *   node's key no longer opens leaves the target without one, and the list says so (`secret_readable`).
 *
 *   SEVERAL PROCESSES. A process that writes the list holds the new one at once; every other process
 *   reads the record again within five seconds.
 * @structure EVENT_TARGETS_KEY · StoredTarget · secretContext · sealTargetSecret · openTargetSecret · sendTargetOf ·
 *   readTargets · writeTargets · startEventTargetsSync · stopEventTargetsSync
 * @version-history
 *   v1.0.2 — 2026-12-19 — Each write hands its list to the exporter: two writes in one millisecond
 *     shared a version, and the second was not handed over until the five-second refresh.
 *   v1.0.1 — 2026-12-19 — The live event `event-targets` also fires when a target starts to fail or
 *     takes events again, so an open Security page shows it without a reload.
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { decryptBound, encryptBound, getEncryptionKey } from '../../encryption.js';
import { emitChange } from '../../event-bus.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { securityOwner } from '../../security-incident.js';
import { setListedTargets, type ListedTarget } from '../siem-export.js';
import type { SiemFormat } from '../siem-formats.js';
import type { SiemKind } from '../siem-wire.js';
import { onTargetFailure, onTargetRecovered, type SendTarget, type TargetType } from './sender.js';

export const EVENT_TARGETS_KEY = 'security.event-targets';
const SPEC = 'aimeat.event-targets/v1';
const SYNC_MS = 5000;

export interface StoredTarget {
    id: string;
    name: string;
    type: TargetType;
    address: string;
    format: SiemFormat;
    /** The kinds it takes; empty: every kind but the ones sent only when named. */
    kinds: SiemKind[];
    enabled: boolean;
    /** otlp: the request header that takes the secret. */
    header?: string;
    /** syslog over TLS: the PEM certificate of the receiver's own authority. Not a secret. */
    ca?: string;
    /** encryptBound of the secret; absent when the target has none. */
    secret?: string;
    createdAt: string; createdBy: string; updatedAt: string; updatedBy: string;
}

interface TargetsRecord { spec: typeof SPEC; targets: StoredTarget[] }
type Ctx = { storage: Storage; config: AimeatConfig };

const parse = (v: unknown): TargetsRecord => {
    const r = v as TargetsRecord | null | undefined;
    return r && r.spec === SPEC && Array.isArray(r.targets) ? r : { spec: SPEC, targets: [] };
};

/** The context a target's secret is bound to; the data key's re-encrypt job reseals it with it. */
export const secretContext = (nodeId: string): string => `event-target@${nodeId}`;

/** The secret sealed for this node. Null when the node has no data key: nothing is stored then. */
export function sealTargetSecret(config: AimeatConfig, secret: string): string | null {
    const key = getEncryptionKey(config);
    return key ? encryptBound(secret, key, secretContext(config.nodeId)) : null;
}

/** The secret in the clear, or null when the target has none or this node's key does not open it. */
export function openTargetSecret(config: AimeatConfig, t: Pick<StoredTarget, 'name' | 'secret'>): string | null {
    if (!t.secret) return null;
    const key = getEncryptionKey(config);
    if (!key) return null;
    try {
        return decryptBound(t.secret, key, secretContext(config.nodeId));
    } catch (err) {
        // The node's data key changed since the secret was stored: an operator enters it again.
        logger.warn('event targets: a target\'s secret cannot be opened with this node\'s key', { target: t.name, error: err instanceof Error ? err.message : String(err) });
        return null;
    }
}

/** A stored target as the sender takes it, with its secret opened. */
export function sendTargetOf(config: AimeatConfig, t: StoredTarget): SendTarget {
    const secret = openTargetSecret(config, t);
    return {
        id: t.id, name: t.name, type: t.type, address: t.address, format: t.format,
        ...(secret ? { secret } : {}), ...(t.header ? { header: t.header } : {}), ...(t.ca ? { ca: t.ca } : {}),
    };
}

// process-local: every process binds the same storage and settings at boot.
let bound: Ctx | null = null;
// process-local: nothing; each process runs its own refresh.
let timer: ReturnType<typeof setInterval> | null = null;
// process-local: the record's version this process last handed to the exporter, so an unchanged list is not rebuilt.
let handedVersion: string | null = null;
// process-local: how many times this process wrote the list, so each write hands a list of its own to the exporter.
let writes = 0;
// process-local: this process's listeners on its own targets' failures and recoveries, for the live event.
let offState: Array<() => void> = [];

function hand(ctx: Ctx, targets: StoredTarget[], version: string): void {
    if (version === handedVersion) return;
    handedVersion = version;
    const list: ListedTarget[] = targets.map(t => ({ send: sendTargetOf(ctx.config, t), kinds: t.kinds, enabled: t.enabled }));
    setListedTargets(list);
}

async function refresh(): Promise<void> {
    if (!bound) return;
    try {
        const rec = await bound.storage.getMemory(securityOwner(bound.config.nodeId), EVENT_TARGETS_KEY);
        hand(bound, parse(rec?.value).targets, `${rec?.version ?? 0}:${rec?.updatedAt ?? ''}`);
    } catch (err) {
        logger.warn('event targets: the list could not be read; the last known list holds', { error: String(err) });
    }
}

/** Read the list now and every five seconds, and hand it to the exporter. */
export function startEventTargetsSync(storage: Storage, config: AimeatConfig): void {
    bound = { storage, config };
    void refresh();
    if (timer) return;
    // An open Security page reads the targets again when one starts to fail or takes events again.
    offState = [
        onTargetFailure(f => { if (f.first) emitChange('event-targets'); }),
        onTargetRecovered(() => emitChange('event-targets')),
    ];
    // process-local: each process reads the record again every five seconds, so a target added in another sends from here too.
    timer = setInterval(() => { void refresh(); }, SYNC_MS);
    timer.unref?.();
}

export function stopEventTargetsSync(): void {
    if (timer) { clearInterval(timer); timer = null; }
    for (const off of offState) off();
    offState = [];
    bound = null;
    handedVersion = null;
}

/** The list from the record, for a reader that must see the latest. */
export async function readTargets(ctx: Ctx): Promise<StoredTarget[]> {
    const rec = await ctx.storage.getMemory(securityOwner(ctx.config.nodeId), EVENT_TARGETS_KEY);
    return parse(rec?.value).targets;
}

/**
 * Change the list on the record's version. `mutate` answers the new list, or UNCHANGED. This
 * process sends to the written list at once, and the Security page hears of it.
 */
export async function writeTargets(ctx: Ctx, mutate: (cur: StoredTarget[]) => StoredTarget[] | typeof UNCHANGED): Promise<StoredTarget[]> {
    let changed = false;
    const out = await updateRecord<TargetsRecord>(ctx.storage, securityOwner(ctx.config.nodeId), EVENT_TARGETS_KEY, parse, cur => {
        const next = mutate(cur.targets);
        if (next === UNCHANGED) return UNCHANGED;
        changed = true;
        return { spec: SPEC, targets: next };
    }, { tag: 'event-targets' });
    if (changed) {
        // A version this process has not seen. A count, not the time: two writes in one millisecond
        // had the same time, and the second list was then not handed over until the next refresh.
        hand(ctx, out.targets, `written:${++writes}`);
        emitChange('event-targets');
    }
    return out.targets;
}

export { UNCHANGED };
