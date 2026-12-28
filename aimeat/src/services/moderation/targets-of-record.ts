/**
 * @file src/services/moderation/targets-of-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The targets of a decision that one memory record belongs to. A moderator decides against a
 *   whole (a skill, a knowledge package, a data package, an organism), and the whole is kept as many
 *   records. This is the one place that says which whole a key is a part of, so a decision against the
 *   whole holds for each of its records:
 *     memory      the record itself, `<holder>::<key>`
 *     skill       `skills.<name>.…`, under `<holder>::<name>`
 *     knowledge   `packages/<id>/…`, under `<holder>::<id>` and under the id alone, which no other package has
 *     organism    `organism.<id>.…`, under the organism's id
 *   A data package's catalogue record is kept as a knowledge package whose id is a hash of the package's
 *   name, so its decision is found from the account's decided packages (decisionOnRecord).
 *
 *   TWO READERS. services/known/withheld.ts asks each target of the hide state in memory, for what others
 *   see. decisionOnRecord asks the standing decision, for the bin.
 * @structure RecordTarget · targetsOfRecord(record) · decisionOnRecord(storage, config, record)
 * @usage const against = await decisionOnRecord(storage, config, { ownerGaii, key });
 *   if (against) return decisionHoldRefusal(against);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, H-3, C-1 and C-6). The skill and knowledge
 *     patterns moved from services/known/withheld.ts; the organism is new.
 */
import type { AimeatConfig } from '../../config.js';
import type { FlagRecord, Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { catalogueKeyRoot } from '../../utils/package-catalogue-key.js';
import { standingDecision } from './standing.js';

type RecordAddress = { ownerGaii: string; key: string };
export interface RecordTarget { type: 'memory' | 'skill' | 'knowledge' | 'organism'; id: string }

const PACKAGE_KEY = /^packages\/([^/]+)\//;

/** The record itself last, after every whole it is a part of. */
export function targetsOfRecord({ ownerGaii, key }: RecordAddress): RecordTarget[] {
    const skill = /^skills\.([a-z0-9-]+)\./.exec(key)?.[1];
    const pkg = PACKAGE_KEY.exec(key)?.[1];
    const organism = /^organism\.([^.]+)\./.exec(key)?.[1];
    return [
        ...(skill ? [{ type: 'skill' as const, id: `${ownerGaii}::${skill}` }] : []),
        ...(pkg ? [{ type: 'knowledge' as const, id: `${ownerGaii}::${pkg}` }, { type: 'knowledge' as const, id: pkg }] : []),
        ...(organism ? [{ type: 'organism' as const, id: organism }] : []),
        { type: 'memory' as const, id: `${ownerGaii}::${key}` },
    ];
}

/** The decided data package whose catalogue record this is. */
async function dataPackageDecision(storage: Storage, config: Pick<AimeatConfig, 'bindingDecisions'>, { ownerGaii, key }: RecordAddress): Promise<FlagRecord | null> {
    const id = PACKAGE_KEY.exec(key)?.[1];
    const account = localAccountOf(ownerGaii);
    if (!config.bindingDecisions || !account || !id || !/^[0-9a-f]{32}$/.test(id)) return null;
    for (const f of await storage.listFlagsOnContentOf([ownerGaii, account])) {
        if (f.targetType !== 'data_package' || f.status !== 'actioned') continue;
        const name = f.targetId.slice(f.targetId.indexOf('::') + 2);
        if (catalogueKeyRoot(`pkg:${account}/${name}`) === `packages/${id}`) return standingDecision(storage, config, f.targetType, f.targetId);
    }
    return null;
}

/**
 * The node's decision that holds this record: against the record, or against the skill or the package it is
 * a part of. A decision against an organism is not asked here: its members go on working in it among
 * themselves, and what others see of it is services/known/withheld.ts. Null always with
 * moderation.binding_decisions off.
 */
export async function decisionOnRecord(storage: Storage, config: Pick<AimeatConfig, 'bindingDecisions'>, record: RecordAddress): Promise<FlagRecord | null> {
    if (!config.bindingDecisions) return null;
    for (const { type, id } of targetsOfRecord(record)) {
        const against = type === 'organism' ? null : await standingDecision(storage, config, type, id);
        if (against) return against;
    }
    return dataPackageDecision(storage, config, record);
}
