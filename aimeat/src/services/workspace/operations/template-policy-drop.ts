/**
 * @file src/services/workspace/operations/template-policy-drop.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Once per node: the AI rules the project template wrote leave the places that still hold
 *   them exactly as the template wrote them.
 *
 *   Until 2026-12-24 the project shape (data/organism-shapes.ts, and before it the project page) put
 *   level L3 and a list of four classes into the manifest of every project it made. Nobody chose them,
 *   and since 2026-12-03 they hold an agent's acts for a person. An act waits only where a person set
 *   that rule (Jouni, 2026-12-24).
 *
 *   THE EVIDENCE IS THE EXACT VALUE: `policy` holds the level and the list, the list in the template's
 *   own order, and nothing else. A place whose rules somebody saved holds `agentRules` too (both settings
 *   pages write it), or another level or list, and is left as it is.
 *
 *   A copy keeps its `updatedAt`, because the readers of an organism's manifest take the newest copy.
 * @structure TEMPLATE_POLICY · isTemplatePolicy · TEMPLATE_POLICY_STEP_KEY · dropTemplatePolicyOnce
 * @usage await dropTemplatePolicyOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { claimOnceOnlyStep } from '../../once-only-step.js';
import { listOrganismWorkspaceEntries } from '../meta.js';

/** The record under `system@<nodeId>` that says the step has run. */
export const TEMPLATE_POLICY_STEP_KEY = 'migrations.templatepolicy2026dec24.dropped';

/** What the project template wrote. */
const TEMPLATE_POLICY = { level: 'L3', list: ['external-release', 'spend', 'data-egress', 'data-model-change'] } as const;

const ORG_PAGE = 100;
/** A lost version race is tried again on the new copy, at most this many times. */
const TRIES = 3;

/** True when a manifest's `policy` is the template's own value and nothing else. */
export function isTemplatePolicy(policy: unknown): boolean {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false;
    const p = policy as Record<string, unknown>;
    return Object.keys(p).length === 2 && p.agentAutonomy === TEMPLATE_POLICY.level
        && Array.isArray(p.alwaysGate) && p.alwaysGate.length === TEMPLATE_POLICY.list.length
        && TEMPLATE_POLICY.list.every((c, i) => (p.alwaysGate as unknown[])[i] === c);
}

const policyOf = (rec: MemoryRecord | null): unknown => (rec?.value as { policy?: unknown } | null | undefined)?.policy;

/** Take the template's policy off every copy of one manifest. Answers whether a copy changed. */
async function dropAt(storage: Storage, key: string): Promise<boolean> {
    let dropped = false;
    const { items } = await storage.listAllMemory({ prefix: key, limit: 100, archived: 'include' });
    for (const copy of items.filter(r => r.key === key && isTemplatePolicy(policyOf(r)))) {
        for (let i = 0; i < TRIES; i++) {
            const rec = await storage.getMemory(copy.ownerGaii, key);
            if (!rec || !isTemplatePolicy(policyOf(rec))) break;
            const value = { ...(rec.value as Record<string, unknown>) };
            delete value.policy;
            if (await storage.setMemoryIfVersion({ ...rec, value, version: rec.version + 1 }, rec.version)) { dropped = true; break; }
        }
    }
    return dropped;
}

/**
 * Clear the template's AI rules from every organism and workspace manifest. Once per node. Throws when
 * the store cannot be read or written, and then the next start runs it again.
 * @returns how many places changed, or null on a node that ran the step before
 */
export async function dropTemplatePolicyOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<number | null> {
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, TEMPLATE_POLICY_STEP_KEY);
    if (!claim) return null;
    try {
        let changed = 0;
        for (let page = 1; ; page++) {
            const orgs = await storage.listOrganisms({ page, perPage: ORG_PAGE, archived: 'include' });
            for (const org of orgs) {
                if (await dropAt(storage, `organism.${org.id}.meta.manifest`)) changed++;
                for (const entry of await listOrganismWorkspaceEntries(storage, org.id)) {
                    if (await dropAt(storage, `organism.${org.id}.w.${entry.id}.meta.manifest`)) changed++;
                }
            }
            if (orgs.length < ORG_PAGE) break;
        }
        await claim.finish({ at: new Date().toISOString(), changed });
        return changed;
    } catch (err) {
        await claim.release();
        throw err;
    }
}
