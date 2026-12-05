/**
 * @file src/services/ai-literacy/personal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's own AI onboarding record, for a person who is in no team (EU AI Act
 *   article 4). A team keeps its members' onboarding in the team's record
 *   (services/team/onboarding.ts); a person outside every team had nowhere to record it, so an
 *   organisation could not show a measure it took for that person.
 *
 *   WHAT IS GONE THROUGH. The node's own guide, the built-in skill `aimeat-ai-onboarding`
 *   (data/builtin-skills.ai-onboarding.ts). The person's AI goes through it with the person and
 *   records it only on the person's word. The record keeps who, which version of the guide and
 *   when. It is a record of the onboarding, not a training course or a test.
 *
 *   WHERE IT IS KEPT. One record per person in that account's service namespace
 *   (services/service-records.ts), key `ai-literacy.node`: one entry per guide version. No new
 *   table: a person's entries are few, the account export carries the record and the account
 *   erasure removes it, and no memory route writes there, so an agent with memory:write cannot
 *   record an onboarding the person did not confirm. The node-wide count reads this one key across
 *   the service namespaces and nothing else of an account.
 *
 *   WHO WRITES. The person confirms for themselves: the account in person, or their own AI on their
 *   word (`via` records which). The entry's account is always the caller's own account, so nobody
 *   records another person's onboarding.
 * @structure NODE_GUIDE_REF · recordOwnOnboarding · readOwnLiteracy · nodeLiteracyByAccount · latestOf
 * @usage const out = await recordOwnOnboarding({ storage, config }, caller);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-ai-act-tila-yhdell-sivulla-velvoitteet-todisteet-ja-puutteet).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { serviceRecords, ownerOfServiceNamespace, SERVICE_NAMESPACE_PREFIX } from '../service-records.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountName } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { teamSkillVersion, type LiteracyEntry } from '../team/onboarding.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Failure = { ok: false; status: number; code: string; message: string };

/** The node's own onboarding guide: a built-in skill, whose version is the guide's version. */
export const NODE_GUIDE_REF = 'node:aimeat-ai-onboarding';
export const PERSONAL_LITERACY_TYPE = 'aimeat.ai-literacy/v1' as const;
const PREFIX = 'ai-literacy.';
const KEY = 'node';
/** At most this many lines in one person's record; the oldest go first past it. */
const MAX_ENTRIES = 50;
/** How many accounts' records one node-wide read looks through. */
const NODE_SCAN_CEILING = 50_000;

interface PersonalLiteracy { type: typeof PERSONAL_LITERACY_TYPE; entries: LiteracyEntry[] }

function parse(v: unknown): PersonalLiteracy | null {
    const entries = Array.isArray((v as PersonalLiteracy | null)?.entries) ? (v as PersonalLiteracy).entries : null;
    if (!entries) return null;
    return { type: PERSONAL_LITERACY_TYPE, entries: entries.filter(e => e && typeof e.account === 'string' && typeof e.at === 'string') };
}

const records = (storage: Storage) => serviceRecords<PersonalLiteracy>(storage, PREFIX, { parse });

/** The newest entry of a list, or null. */
export function latestOf(entries: LiteracyEntry[]): LiteracyEntry | null {
    let latest: LiteracyEntry | null = null;
    for (const e of entries) if (!latest || latest.at < e.at) latest = e;
    return latest;
}

/** The person's own onboarding entries, oldest first. */
export async function readOwnLiteracy(storage: Storage, ownerGhii: string): Promise<LiteracyEntry[]> {
    return (await records(storage).get(ownerGhii, KEY))?.entries ?? [];
}

/** The node guide's current version, or null when the skill cannot be read. */
export async function nodeGuideVersion(deps: Deps, ownerName: string): Promise<string | null> {
    return teamSkillVersion(deps, NODE_GUIDE_REF, ownerName);
}

/** The caller confirms they went through the node's AI onboarding guide. */
export async function recordOwnOnboarding(deps: Deps, caller: CallerContext): Promise<Failure | { ok: true; entry: LiteracyEntry; already: boolean; guide: string }> {
    const { storage } = deps;
    if (!caller.owner || caller.visitor || caller.anonymous) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'An onboarding is recorded by an account of this node, for itself' };
    }
    const version = await nodeGuideVersion(deps, caller.owner);
    const entry: LiteracyEntry = {
        account: caller.owner, at: new Date().toISOString(), skill: NODE_GUIDE_REF, skill_version: version,
        via: caller.inPerson ? 'person' : 'ai', by: caller.principal,
    };
    const store = records(storage);
    const cur = (await store.get(caller.ownerGhii, KEY))?.entries ?? [];
    const same = cur.find(e => e.skill === NODE_GUIDE_REF && e.skill_version === version);
    if (same) return { ok: true, entry: same, already: true, guide: NODE_GUIDE_REF };
    await store.put(caller.ownerGhii, KEY, { type: PERSONAL_LITERACY_TYPE, entries: [...cur, entry].slice(-MAX_ENTRIES) });
    emitChange('compliance');
    return { ok: true, entry, already: false, guide: NODE_GUIDE_REF };
}

/**
 * Every account's newest personal entry, by account name, for the node-wide count. Reads the one
 * service key across the service namespaces of this node; `complete` is false when the read stopped
 * at its ceiling.
 */
export async function nodeLiteracyByAccount(storage: Storage, nodeId: string): Promise<{ latest: Map<string, LiteracyEntry>; complete: boolean }> {
    const { items, complete } = await listAllMemoryPages(storage, { prefix: `${PREFIX}${KEY}`, ownerPrefix: SERVICE_NAMESPACE_PREFIX }, undefined, NODE_SCAN_CEILING);
    const latest = new Map<string, LiteracyEntry>();
    for (const row of items) {
        if (row.key !== `${PREFIX}${KEY}`) continue;
        const ghii = ownerOfServiceNamespace(row.ownerGaii);
        if (!ghii || !ghii.endsWith(`@${nodeId}`)) continue;
        const account = localAccountName(ghii);
        const entry = latestOf(parse(row.value)?.entries ?? []);
        if (account && entry) latest.set(account, entry);
    }
    return { latest, complete };
}
