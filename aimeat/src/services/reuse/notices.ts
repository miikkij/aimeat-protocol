/**
 * @file src/services/reuse/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person hears afterwards about material: the maker withdrew something they use, its
 *   licence changed, or somebody published what they asked for.
 *
 *   ALL THREE COME FROM ONE EVENT, a new or withdrawn `latest.json` of a data package
 *   (services/datapackage/latest-hooks.ts), so nothing is polled. Each is told once: a withdrawal and a
 *   licence are marked in the material's own use record in the same write that decides to tell, and a
 *   match in the asker's record.
 *
 *   A LICENCE CHANGE DOES NOT REACH BACK. The receipt keeps the terms of the day it was taken; the notice
 *   says that a new version comes under other terms.
 *
 *   A MATCH is a public package that meets a third of the telling words of an open request, and at least
 *   two of them, so one everyday word in common tells nobody.
 * @structure MY_USES_PAGE · tellAboutPackage (registered as an onLatestWritten hook)
 * @usage import './notices.js';   // from ./service.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { currentNodeId, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import type { LatestPointer } from '../datapackage/contract.js';
import { onLatestWritten } from '../datapackage/latest-hooks.js';
import { termsOfLicence } from '../datapackage/reuse-terms.js';
import { trustedAudienceOf } from '../datapackage/audience-record.js';
import { licenseOf } from '../datapackage/version-audience.js';
import { purposeQuery, rankByPurpose } from '../discovery/purpose-match.js';
import { packageDescriptor } from '../exchange/datapackage.js';
import { listNeeds } from '../exchange/market.js';
import { notify } from '../notify.js';
import { serviceRecords } from '../service-records.js';
import { cut } from './contract.js';
import { changeMaterialUses } from './receipts.js';

export const MY_USES_PAGE = '/v1/profile?tab=discover&reuse=uses';
/** The packages one request is told about; after that the asker knows where to search. */
const MATCHES_PER_NEED = 20;

interface Told { needs: Record<string, string[]> }

async function tellHolders(storage: Storage, nodeId: string, owner: string, material: string, now: { withdrawn: boolean; licence: string | null; version: string | null }): Promise<void> {
    const state: { kind: 'withdrawn' | 'licence' | null; holders: string[]; title: string; before: string } = { kind: null, holders: [], title: '', before: '' };
    await changeMaterialUses(storage, nodeId, owner, material, live => {
        state.kind = null;
        state.holders = Object.keys(live.holders);
        state.title = live.title;
        state.before = live.licence ?? '-';
        if (now.withdrawn) {
            if (live.withdrawn_told) return null;
            state.kind = 'withdrawn';
            return { ...live, withdrawn_told: new Date().toISOString() };
        }
        const { withdrawn_told: back, ...rest } = live;
        if (live.licence !== now.licence) {
            state.kind = 'licence';
            return { ...rest, licence: now.licence, version: now.version };
        }
        // Published again after a withdrawal: a later withdrawal is news again.
        return back ? rest : null;
    });
    if (!state.kind) return;
    const vars = { title: cut(state.title, 120), maker: owner, before: state.before, after: now.licence ?? '-' };
    for (const ghii of state.holders) {
        await notify(storage, ghii, state.kind === 'withdrawn' ? {
            type: 'reuse_withdrawn', title: `${vars.title} was withdrawn`,
            body: `${owner} no longer offers it, and you have used it. Check where you used it and whether it has to change.`,
            link: MY_USES_PAGE, i18n: { key: 'reuse_withdrawn', vars },
        } : {
            type: 'reuse_licence_changed', title: `${vars.title} has another licence now`,
            body: `The licence was ${vars.before} and is now ${vars.after}. What you took before keeps the terms on your receipt. A new version comes under the new licence.`,
            link: MY_USES_PAGE, i18n: { key: 'reuse_licence_changed', vars },
        });
    }
}

async function tellAskers(storage: Storage, nodeId: string, owner: string, material: string, text: { title: string; description: string; keywords: string[]; columns: string }): Promise<void> {
    const mark = createHash('sha256').update(material).digest('hex').slice(0, 12);
    const open = (await listNeeds(storage, { openOnly: true })).filter(n => n.requesterOwner !== owner);
    for (const need of open) {
        const query = purposeQuery(need.description);
        if (!query) continue;
        const [hit] = rankByPurpose([material], query, () => ({ name: text.title, tags: text.keywords, lead: text.description, body: text.columns }));
        const words = query.words.length;
        if (!hit || hit.met < Math.max(Math.min(2, words), Math.ceil(words * 0.3))) continue;
        const ghii = `${need.requesterOwner}@${nodeId}`;
        if (!await storage.getOwner(need.requesterOwner)) continue;
        const state = { tell: false };
        const stillOpen = new Set(open.filter(n => n.requesterOwner === need.requesterOwner).map(n => n.needId));
        await serviceRecords<Told>(storage, 'reuse.told.').update(ghii, 'needs', live => {
            const needs = Object.fromEntries(Object.entries(live?.needs ?? {}).filter(([id]) => stillOpen.has(id)));
            const told = needs[need.needId] ?? [];
            state.tell = !told.includes(mark) && told.length < MATCHES_PER_NEED;
            return { needs: state.tell ? { ...needs, [need.needId]: [...told, mark] } : needs };
        });
        if (!state.tell) continue;
        const vars = { title: cut(text.title, 120), maker: owner, asked: cut(need.description, 160) };
        await notify(storage, ghii, {
            type: 'reuse_found', title: `Somebody published what you asked for: ${vars.title}`,
            body: `You asked for: ${vars.asked}. ${owner} published "${vars.title}". Look at its licence and take it into use on the Discover page.`,
            link: `/v1/profile?tab=discover&reuse=find&q=${encodeURIComponent(vars.title)}`, i18n: { key: 'reuse_found', vars },
        });
    }
}

/** Every notice one new or withdrawn pointer gives. */
export async function tellAboutPackage(storage: Storage, ownerGhii: string, name: string, pointer: LatestPointer): Promise<void> {
    const nodeId = currentNodeId() ?? ownerGhii.slice(ownerGhii.lastIndexOf('@') + 1);
    const owner = localAccountName(ownerGhii);
    const material = `pkg:${owner}/${name}`;
    const withdrawn = pointer.status === 'withdrawn';
    const d = pointer.contentHash ? await packageDescriptor(storage, ownerGhii, name, pointer.contentHash) : null;
    if (!d && !withdrawn) return;
    await tellHolders(storage, nodeId, owner, material, { withdrawn, licence: d ? termsOfLicence(licenseOf(d), d.licenses?.[0]?.path).licence : null, version: pointer.contentHash || null });
    if (withdrawn || !d) return;
    // The audience the service recorded, not the pointer's: only what everybody may read is told to an asker.
    const { visibility } = await trustedAudienceOf(storage, nodeId, ownerGhii, name, pointer);
    if ((visibility ?? 'public') !== 'public') return;
    await tellAskers(storage, nodeId, owner, material, {
        title: d.title ?? d.name, description: d.description ?? '', keywords: d.keywords ?? [],
        columns: d.resources.flatMap(r => [r.title ?? r.name, ...r.schema.fields.map(f => f.name)]).join(' '),
    });
}

// In the background: a maker with many users does not wait for the notices to publish or to withdraw.
onLatestWritten(async (storage, ownerGhii, name, pointer) => {
    void tellAboutPackage(storage, ownerGhii, name, pointer)
        .catch((err: unknown) => logger.warn('reuse: the notices of a data package failed', { owner: ownerGhii, package: name, error: String(err) }));
});
