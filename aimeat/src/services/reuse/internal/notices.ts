/**
 * @file src/services/reuse/internal/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person hears afterwards about material: the maker withdrew something they use, its
 *   licence changed, or somebody shared what they asked for or saved a search for (./watches.ts).
 *
 *   ALL COME FROM TWO EVENTS, a new or withdrawn `latest.json` of a data package
 *   (services/datapackage-record/latest-hooks.ts) and new files in a folder shared from somebody's own computer
 *   (services/folder-share/lists.ts), so nothing is polled. Each is told once: a withdrawal and a
 *   licence are marked in the material's own use record in the same write that decides to tell, and a
 *   match in the asker's record.
 *
 *   A LICENCE CHANGE DOES NOT REACH BACK. The receipt keeps the terms of the day it was taken; the notice
 *   says that a new version comes under other terms.
 *
 *   A MATCH is a public package that meets a third of the telling words of an open request, and at least
 *   two of them, so one everyday word in common tells nobody.
 * @structure MY_USES_PAGE · tellAboutPackage (an onLatestWritten hook) · tellAboutFolder (an onFolderNews hook)
 * @usage import './notices.js';   // from ./service.ts
 * @version-history
 *   2026-12-29 — Requests are matched all at once (./match-news.ts), and a folder's share is read again when
 *     somebody is to be told (security review portion 90).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.1.0 — 2026-12-24 — Folders shared from a home computer, and saved searches (./watches.ts).
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import type { Storage } from '../../../storage/interface.js';
import { currentNodeId, localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import type { LatestPointer } from '../../datapackage-record/contract.js';
import { onLatestWritten } from '../../datapackage-record/latest-hooks.js';
import { termsOfLicence } from '../../datapackage/reuse-terms.js';
import { trustedAudienceOf } from '../../datapackage-record/audience-record.js';
import { licenseOf } from '../../datapackage/version-audience.js';
import { audienceAllows, parseAudience } from '../../audience.js';
import { packageDescriptor } from '../../exchange/datapackage.js';
import { listNeeds } from '../../exchange/market.js';
import { notify } from '../../notify.js';
import { serviceRecords } from '../../service-records.js';
import { folderNow, onFolderNews, type FolderRow } from '../../folder-share/lists.js';
import { folderFor } from '../../folder-share/transfer.js';
import { COPY_KEYWORD, cut, type ReuseDeps } from '../contract.js';
import { changeMaterialUses } from '../receipts.js';
import { tellWatchers } from '../watches.js';
import { folderMaterial, matchNews, type News } from './match-news.js';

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
            type: 'reuse_withdrawn', wordsBy: owner, title: `${vars.title} was withdrawn`,
            body: `${owner} no longer offers it, and you have used it. Check where you used it and whether it has to change.`,
            link: MY_USES_PAGE, i18n: { key: 'reuse_withdrawn', vars },
        } : {
            type: 'reuse_licence_changed', wordsBy: owner, title: `${vars.title} has another licence now`,
            body: `The licence was ${vars.before} and is now ${vars.after}. What you took before keeps the terms on your receipt. A new version comes under the new licence.`,
            link: MY_USES_PAGE, i18n: { key: 'reuse_licence_changed', vars },
        });
    }
}

async function tellAskers(storage: Storage, nodeId: string, news: News): Promise<void> {
    const { owner } = news;
    const open = (await listNeeds(storage, { openOnly: true })).filter(n => n.requesterOwner !== owner);
    const hits = await matchNews(open.map(n => [n.description]), news);
    for (const [i, need] of open.entries()) {
        const hit = hits[i];
        if (!hit) continue;
        const { mark } = hit;
        const ghii = `${need.requesterOwner}@${nodeId}`;
        if (!await storage.getOwner(need.requesterOwner) || !await news.mayHave(need.requesterOwner)) continue;
        const state = { tell: false };
        const stillOpen = new Set(open.filter(n => n.requesterOwner === need.requesterOwner).map(n => n.needId));
        await serviceRecords<Told>(storage, 'reuse.told.').update(ghii, 'needs', live => {
            const needs = Object.fromEntries(Object.entries(live?.needs ?? {}).filter(([id]) => stillOpen.has(id)));
            const told = needs[need.needId] ?? [];
            state.tell = !told.includes(mark) && told.length < MATCHES_PER_NEED;
            return { needs: state.tell ? { ...needs, [need.needId]: [...told, mark] } : needs };
        });
        if (!state.tell) continue;
        const vars = { title: cut(hit.title, 120), maker: owner, asked: cut(need.description, 160) };
        await notify(storage, ghii, {
            type: 'reuse_found', wordsBy: owner, title: `Somebody published what you asked for: ${vars.title}`,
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
    // The audience the service recorded, not the pointer's.
    const { visibility } = await trustedAudienceOf(storage, nodeId, ownerGhii, name, pointer);
    const level = visibility ?? 'public';
    // A project's own copy of a dataset is news to nobody: its maker is somebody else.
    if (level !== 'public' && (d.keywords ?? []).includes(COPY_KEYWORD)) return;
    const audience = parseAudience(level);
    const news: News = {
        owner, material, terms: termsOfLicence(licenseOf(d), d.licenses?.[0]?.path),
        text: {
            title: d.title ?? d.name, description: d.description ?? '', keywords: d.keywords ?? [],
            body: d.resources.flatMap(r => [r.title ?? r.name, ...r.schema.fields.map(f => f.name)]).join(' '),
        },
        mayHave: async who => level === 'public' || (!!audience && audienceAllows(storage, audience, { sub: who, owner: who })),
    };
    if (level === 'public') await tellAskers(storage, nodeId, news);
    await tellWatchers({ storage }, news);
}

/** A folder was shared, or got new files. */
export async function tellAboutFolder(deps: ReuseDeps, row: FolderRow, fresh: readonly string[]): Promise<void> {
    const news: News = {
        owner: localAccountName(row.ownerGhii), material: folderMaterial(row), terms: termsOfLicence(row.card.licence), fresh,
        text: { title: row.card.title, description: row.card.description, keywords: [], body: '' },
        // Matching a large folder takes a while, so who may have it is asked of the share as it is then.
        mayHave: async (who) => {
            const now = await folderNow(deps, row);
            return !!now && folderFor(deps, now, { sub: who, owner: who });
        },
    };
    await tellAskers(deps.storage, deps.config.nodeId, news);
    await tellWatchers(deps, news);
}

onFolderNews(async (deps, row, fresh) => {
    void tellAboutFolder(deps, row, fresh)
        .catch((err: unknown) => logger.warn('reuse: the notices of a shared folder failed', { folder: row.card.id, error: String(err) }));
});

// In the background: a maker with many users does not wait for the notices to publish or to withdraw.
onLatestWritten(async (storage, ownerGhii, name, pointer) => {
    void tellAboutPackage(storage, ownerGhii, name, pointer)
        .catch((err: unknown) => logger.warn('reuse: the notices of a data package failed', { owner: ownerGhii, package: name, error: String(err) }));
});
