/**
 * @file src/services/reuse/updates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description New versions of material in use: a daily round finds them, the person is told or lets the
 *   project fetch them by itself, and one call fetches one now (action `update` of aimeat_reuse).
 *
 *   THE ROUND ASKS AS THE PERSON. It compares the version on each receipt with the one its source has
 *   now, reading the source with the person's own rights, so nobody hears of a version they could not
 *   open. Material on another server is watched by the person's account there, which has a receipt too.
 *
 *   TOLD ONCE. A receipt is marked with the newer version it was told about, one notice a day names every
 *   material, and one material is named at most once a week: an hourly dataset is not an hourly notice.
 *   Of the receipts of one material only the newest counts, and the newest in each project: last year's
 *   newsletter is finished, and its numbers do not change.
 *
 *   FETCHED BY ITSELF only into a project, and only when somebody with the rights to import said so for
 *   that project. Each fetch runs as that maker with the permissions it has on that day
 *   (services/schedule/actor.ts). It stops, and the person is told, when the licence is another one, when
 *   the maker may not do it any more, or when a week of tries failed.
 *
 *   A CHANGED LICENCE IS NEVER TAKEN SILENTLY. The caller names the licence they read, as a buyer names
 *   the price, and the new version gets a receipt of its own under the new terms. Nothing is bought here.
 * @structure updateMaterial · setAutomatic · headsOf · runNewVersions
 * @usage const out = await updateMaterial(deps, caller, { receipt: 'use-…' });
 * @version-history
 *   2026-12-29 — A folder's file is found by the ids kept beside its list (security review portion 90).
 *   2026-12-27 — The search for updates waits while its account is read only, as while it is deactivated
 *     (account/paused.ts) (consumer accounts phase 7).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-26 — A package or folder whose maker's name an account registered after the receipt is no new
 *     version of the material: an update answers NOT_FOUND and the round fetches and tells nothing
 *     (nameHeldSince; security review portion 70, coherence C2).
 *   v1.1.0 — 2026-12-25 — A deactivated account waits; one project's refusal does not stop the others (`not_fetched`).
 *   v1.0.0 — 2026-12-24 — Initial (new versions of material in use).
 */
import { createHash } from 'node:crypto';
import { fileVersion } from '../folder-share/contract.js';
import { folderFileById } from '../folder-share/lists.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { pausedAccountSkip } from '../account/paused.js';
import { nameHeldSince } from '../account/instance.js';
import { isOrganismMember } from '../audience.js';
import { callerFromAuth, type CallerContext } from '../caller-context.js';
import { termsOfLicence, type ReuseTerms } from '../datapackage/reuse-terms.js';
import { openPackage } from '../datapackage/store.js';
import { licenseOf } from '../datapackage/version-audience.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { scheduleActor } from '../schedule/actor.js';
import { openCatalogueItem, type CatalogueFile } from './internal/catalogues.js';
import { cut, parseItemId, refuse, type AutoFetch, type ItemId, type Receipt, type ReceiptProject, type ReuseDeps, type ReuseRefusal, type ReuseResult } from './contract.js';
import { folderTerms, openFolder } from './internal/folders.js';
import { fileTerms, importMaterial, type ImportOptions } from './import.js';
import { changeReceipt, listReceipts, projectKey, receiptAccounts, settleReceipt } from './receipts.js';
import { takeMaterial } from './take.js';

/** Datasets of the catalogues one round asks about, and fetches it makes. What is left waits for the next day's order. */
const CATALOGUE_MAX = 500;
const FETCH_MAX = 300;
/** Failed rounds in a row before a fetch by itself ends. */
const TRIES = 7;
const WEEK = 7 * 86_400_000;
const USES_PAGE = '/v1/profile?tab=discover&reuse=uses';

interface Current { version: string | null; terms: ReuseTerms; files: CatalogueFile[] }

/** The ids this server can look up: material of its own, and the catalogues. */
type Watched = Exclude<ItemId, { kind: 'offer' }>;
function watched(materialId: string, nodeId: string): Watched | null {
    const id = parseItemId(materialId, nodeId);
    return !id || id.kind === 'offer' || (id.kind !== 'catalogue' && id.node) ? null : id;
}

const goneRefusal = (): ReuseRefusal => refuse(404, 'NOT_FOUND', 'The material is not offered to you any more. What you took before keeps the terms on your receipt.');

/** Whether the account named as the maker in `id` holds the name since `at`: a catalogue and the caller's own material always. */
async function makerSince(deps: ReuseDeps, caller: CallerContext, id: Watched, at: string): Promise<boolean> {
    return id.kind === 'catalogue' || id.owner === caller.owner || nameHeldSince(deps.storage, id.owner, at);
}

/**
 * The material as its source has it now, as this caller may open it. `at` is when the receipt was
 * written: a maker's name that an account registered after it belongs to somebody else, whose package
 * of the same name is no version of this material (services/account/instance.ts nameHeldSince; security
 * review portion 70, coherence C2).
 */
async function currentOf(deps: ReuseDeps, caller: CallerContext, id: Watched, at: string): Promise<ReuseResult<Current>> {
    const gone = goneRefusal();
    if (!await makerSince(deps, caller, id, at)) return gone;
    if (id.kind === 'catalogue') {
        const read = await openCatalogueItem(deps, id);
        return read.ok ? { ok: true, data: { version: read.data.item.updated, terms: read.data.item.terms, files: read.data.files } } : read;
    }
    if (id.kind === 'folder') {
        const row = await openFolder(deps, caller, id);
        const file = row && id.file ? await folderFileById(deps, row, id.file) : null;
        return !row || (id.file && !file) ? gone : { ok: true, data: { version: file ? fileVersion(file) : row.card.version, terms: folderTerms(row), files: [] } };
    }
    const opened = await openPackage(deps, `pkg:${id.owner}/${id.name}`, deps.config.nodeId, caller.auth);
    if (!opened) return gone;
    const d = opened.descriptor;
    return { ok: true, data: { version: d.aimeat.contentHash, terms: termsOfLicence(licenseOf(d), d.licenses?.[0]?.path), files: [] } };
}

/** The licences that are others now, of the material and of each project's file: what it was and what it is. */
function licenceChanges(receipt: Receipt, projects: readonly ReceiptProject[], now: Current): { before: string; after: string } | null {
    const pairs = [[receipt.terms.licence, now.terms.licence], ...projects.flatMap(p => {
        // A file the dataset no longer lists has no licence to compare; the fetch says that it is gone.
        const file = p.file ? now.files.find(f => f.url === p.file) : undefined;
        return p.file && !file ? [] : [[p.licence, (file ? fileTerms(now.terms, file) : now.terms).licence]];
    })].filter(([a, b]) => a !== b);
    if (!pairs.length) return null;
    const words = (at: 0 | 1): string => [...new Set(pairs.map(p => p[at] ?? 'none'))].join(', ');
    return { before: words(0), after: words(1) };
}

export interface Updated {
    /** False when the use has the newest version already. */
    changed: boolean;
    receipt: Receipt;
    /** Each project that got the new version. */
    projects: Array<{ organism_id: string; ws: string; title: string; rows: number | null; document: unknown; publish_request?: unknown }>;
    /** The projects that did not get it, each with the reason. */
    not_fetched?: Array<{ organism_id: string; ws: string; code: string; message: string }>;
    /** How the new version is read, when the material is in no project. */
    read?: Record<string, unknown>;
}

const IMPORT_WORDS = ['storage:write', 'memory:write', 'organism:write'];
function wordsMissing(caller: CallerContext): ReuseRefusal | null {
    const missing = IMPORT_WORDS.filter(w => !caller.has(w));
    return missing.length ? refuse(403, 'SCOPE_DENIED', `A new version is brought into the project, which needs ${missing.map(m => `"${m}"`).join(' and ')}.`) : null;
}

async function receiptOf(deps: ReuseDeps, ownerGhii: string, id: string): Promise<ReuseResult<Receipt>> {
    const receipt = (await listReceipts(deps.storage, ownerGhii)).find(r => r.id === id);
    return receipt ? { ok: true, data: receipt } : refuse(404, 'NOT_FOUND', 'The account has no receipt with this id. Action uses lists them.');
}

/** Fetch the newest version for one use, into every project the material is in (or into the one \`only\` names). */
export async function updateMaterial(
    deps: ReuseDeps, caller: CallerContext, input: { receipt: string; accept_licence?: string }, opts: ImportOptions = {}, only?: string,
): Promise<ReuseResult<Updated>> {
    const found = await receiptOf(deps, caller.ownerGhii, input.receipt);
    if (!found.ok) return found;
    const receipt = found.data;
    if (receipt.paid) return refuse(409, 'PAID_RECEIPT', 'This material was bought. Its contract says what you may read now; action take reads it again within the permission for money.');
    const id = watched(receipt.material.id, deps.config.nodeId);
    if (!id) return refuse(409, 'NOT_UPDATABLE', 'This material is on another server, or answers when it is called. Take it again with action take, which gives its newest version.');
    const projects = (receipt.projects ?? []).filter(p => !only || projectKey(p) === only);
    if (only && !projects.length) return refuse(404, 'NOT_FOUND', 'The material is not in this project any more.');
    const no = projects.length ? wordsMissing(caller) : null;
    if (no) return no;
    const now = await currentOf(deps, caller, id, receipt.at);
    if (!now.ok) return now;
    const { version } = now.data;
    const licence = licenceChanges(receipt, projects, now.data);
    if (licence && input.accept_licence !== licence.after) {
        return refuse(409, 'NEW_LICENCE', `The licence was ${licence.before} and is now ${licence.after}, so the new version was not fetched. The person reads the new licence and decides. To take the new version under it, send accept_licence "${licence.after}".`, { ...licence, title: receipt.material.title });
    }
    const todo = projects.filter(p => !!licence || version === null || p.version !== version);
    if (version !== null && !licence && !todo.length && receipt.material.version === version) return { ok: true, data: { changed: false, receipt, projects: [] } };

    // Under another licence it is another use, so its first fetch writes a receipt and the others join it.
    const how: ImportOptions = { ...opts, freeOnly: true, ...(licence ? {} : { renew: receipt.id }) };
    const what = { id: receipt.material.id, purpose: receipt.purpose, uses: receipt.uses, name_visible: receipt.name_visible, ...(receipt.work ? { work: receipt.work } : {}) };
    if (!todo.length) {
        const taken = await takeMaterial(deps, caller, what, how);
        if (!taken.ok) return taken;
        if (taken.data.receipt.id !== receipt.id) await settleReceipt(deps.storage, caller.ownerGhii, receipt.id);
        return { ok: true, data: { changed: true, receipt: taken.data.receipt, projects: [], read: taken.data.read } };
    }
    const done: Updated['projects'] = [];
    const left: NonNullable<Updated['not_fetched']> = [];
    let first: ReuseRefusal | null = null;
    let last = receipt;
    for (const p of todo) {
        const got = await importMaterial(deps, caller, { ...what, organism_id: p.organism_id, ws: p.ws, space: p.space, language: p.language, file: p.file, sheet: p.sheet, filter: p.filter, columns: p.columns }, how);
        // A project the account has left does not keep the version from the others.
        if (!got.ok) {
            first ??= got;
            left.push({ organism_id: p.organism_id, ws: p.ws, code: got.code, message: got.message });
            continue;
        }
        last = got.data.receipt;
        done.push({ organism_id: p.organism_id, ws: p.ws, title: got.data.title, rows: got.data.rows, document: got.data.document, ...(got.data.publish_request ? { publish_request: got.data.publish_request } : {}) });
    }
    if (first && !done.length) return first;
    return { ok: true, data: { changed: true, receipt: last, projects: done, ...(left.length ? { not_fetched: left } : {}) } };
}

/** Let the projects this material is in fetch its new versions by themselves, or end that. */
export async function setAutomatic(
    deps: ReuseDeps, caller: CallerContext, input: { receipt: string; auto: boolean }, appGrant?: string,
): Promise<ReuseResult<{ receipt: Receipt; auto: boolean }>> {
    const found = await receiptOf(deps, caller.ownerGhii, input.receipt);
    if (!found.ok) return found;
    if (input.auto) {
        const no = wordsMissing(caller);
        if (no) return no;
        if (!found.data.projects?.length) return refuse(409, 'NO_PROJECT', 'The material is in no project, so there is nowhere to fetch it. Bring it into one with action import first.');
        if (!watched(found.data.material.id, deps.config.nodeId)) return refuse(409, 'NOT_UPDATABLE', 'This material is on another server, so its new versions are not fetched from here.');
        // Each fetch asks what its maker may do on that day, so a maker that cannot be asked is none.
        if (!caller.inPerson && !caller.principal.includes('#') && !appGrant) return refuse(403, 'PERSON_OR_AGENT_ONLY', 'Only the person, their agent or an app they approved can let new versions be fetched.');
    }
    const maker: AutoFetch = { by: caller.principal, agent: !caller.inPerson, ...(appGrant ? { app: appGrant } : {}), at: new Date().toISOString() };
    const receipt = await changeReceipt(deps.storage, caller.ownerGhii, input.receipt, r => ({
        ...r, projects: r.projects?.map(({ auto, ...p }) => (input.auto ? { ...p, auto: auto ?? maker } : p)),
    }));
    return receipt ? { ok: true, data: { receipt, auto: input.auto } } : refuse(404, 'NOT_FOUND', 'The receipt is gone already.');
}

/** The receipts of one material that a new version concerns: the newest one, and the newest in each project. */
export function headsOf(receipts: readonly Receipt[]): Receipt[] {
    const when = (r: Receipt): string => r.renewed_at ?? r.at;
    const seen = new Set<string>();
    return [...receipts].sort((a, b) => (when(a) < when(b) ? 1 : -1)).filter((r, i) => {
        const fresh = (r.projects ?? []).map(projectKey).filter(k => !seen.has(k));
        for (const k of fresh) seen.add(k);
        return i === 0 || fresh.length > 0;
    });
}

interface Round { today: string; catalogues: Set<string>; fetches: number; told: number; fetched: number }

const asPerson = (deps: ReuseDeps, ownerGhii: string): CallerContext => {
    const owner = localAccountName(ownerGhii);
    return callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, deps.config.nodeId, deps.storage);
};

/** One fetch by itself, as the maker is today. Null when the project has the new version. */
async function fetchAsMaker(deps: ReuseDeps, ownerGhii: string, receipt: Receipt, project: ReceiptProject & { auto: AutoFetch }): Promise<ReuseRefusal | null> {
    const { auto } = project;
    const actor = await scheduleActor(deps.storage, { createdBy: auto.by, createdByAgent: auto.agent, ...(auto.app ? { createdByApp: auto.app } : {}), ownerScope: ownerGhii, createdAt: auto.at });
    if (!actor.ok) return refuse(403, 'MAKER_GONE', actor.reason);
    const owner = localAccountName(ownerGhii);
    const caller = callerFromAuth({ sub: actor.isOwner ? owner : actor.principal, owner, roles: actor.roles, scopes: actor.isOwner ? [] : actor.scopes }, deps.config.nodeId, deps.storage);
    const out = await updateMaterial(deps, caller, { receipt: receipt.id }, { ...(actor.appRef ? { app: actor.appRef } : {}), ...(auto.app ? { appGrant: auto.app } : {}) }, projectKey(project));
    return out.ok ? null : out;
}

/** Count a failure, or end the fetching by itself and say why. */
async function fetchFailed(deps: ReuseDeps, ownerGhii: string, receipt: Receipt, project: ReceiptProject & { auto: AutoFetch }, why: ReuseRefusal): Promise<void> {
    const failed = (project.auto.failed ?? 0) + 1;
    const mayPass = why.status >= 500 || why.status === 429 || why.code === 'CHANGED_MEANWHILE' || why.code === 'FILE_CHANGED';
    const ends = !mayPass || failed >= TRIES;
    const key = projectKey(project);
    logger.info('reuse: a new version was not fetched into a project', { code: why.code, ends });
    await changeReceipt(deps.storage, ownerGhii, receipt.id, r => ({
        ...r, projects: r.projects?.map(({ auto, ...p }) => (projectKey(p) !== key ? { ...p, ...(auto ? { auto } : {}) } : { ...p, ...(auto && !ends ? { auto: { ...auto, failed } } : {}) })),
    }));
    if (!ends) return;
    const title = cut(receipt.material.title, 120);
    if (why.code === 'NEW_LICENCE') {
        const vars = { title, before: cut(String(why.details?.before), 80), after: cut(String(why.details?.after), 80) };
        await notify(deps.storage, ownerGhii, {
            type: 'reuse_auto_licence', wordsBy: null, title: `${title} has a new version under another licence`,
            body: `The licence was ${vars.before} and is now ${vars.after}, so the new version was not fetched into your project, and new versions are not fetched automatically any more. If the new licence suits you, fetch the version yourself.`,
            link: USES_PAGE, i18n: { key: 'reuse_auto_licence', vars },
        });
        return;
    }
    await notify(deps.storage, ownerGhii, {
        type: 'reuse_auto_ended', wordsBy: null, title: `New versions of ${title} are not fetched any more`,
        body: 'A new version could not be fetched into your project, so automatic fetching was turned off. Fetch the new version yourself: if it does not work, the page says why.',
        link: USES_PAGE, i18n: { key: 'reuse_auto_ended', vars: { title } },
    });
}

/** One account's receipts of one material. The title, when the person is to be told of a new version. */
async function roundOfMaterial(deps: ReuseDeps, person: CallerContext, receipts: Receipt[], round: Round): Promise<string | null> {
    const id = watched(receipts[0]!.material.id, deps.config.nodeId);
    if (!id) return null;
    if (id.kind === 'catalogue' && !round.catalogues.has(id.id)) {
        if (round.catalogues.size >= CATALOGUE_MAX) return null;
        round.catalogues.add(id.id);
    }
    // Read once, for the newest receipt; each receipt then asks whether the maker's name is held by the
    // same account since it was written (coherence C2).
    const newest = receipts.reduce((a, r) => (r.at > a ? r.at : a), receipts[0]!.at);
    const current = await currentOf(deps, person, id, newest);
    const { ownerGhii } = person;
    const own = id.kind !== 'catalogue' && id.owner === person.owner;
    const recently = receipts.some(r => r.told_at && Date.parse(round.today) - Date.parse(r.told_at) < WEEK);
    let tell: string | null = null;
    for (const head of headsOf(receipts)) {
        const now = head.at === newest || await makerSince(deps, person, id, head.at) ? current : goneRefusal();
        const version = now.ok ? now.data.version : null;
        const behind = (head.projects ?? []).filter(p => !now.ok || (version !== null && p.version !== version));
        for (const p of behind) {
            if (!p.auto || round.fetches >= FETCH_MAX) continue;
            round.fetches++;
            const why = now.ok ? await fetchAsMaker(deps, ownerGhii, head, { ...p, auto: p.auto }) : now;
            if (why) await fetchFailed(deps, ownerGhii, head, { ...p, auto: p.auto }, why);
            else round.fetched++;
        }
        if (version === null) continue;
        // A project in an organism the account has left waits for nothing: the person cannot fetch into it.
        let open = false;
        for (const p of behind) if (!p.auto && !open) open = await isOrganismMember(deps.storage, p.organism_id, { sub: person.owner, owner: person.owner });
        const waits = open || (!behind.length && !head.projects?.length && head.material.version !== version);
        if (own || (!waits && !head.newer)) continue;
        await changeReceipt(deps.storage, ownerGhii, head.id, r => {
            const { newer, ...rest } = r;
            // The source went back to the version in use, or it was fetched meanwhile.
            if (!waits) return newer ? rest : null;
            if (newer?.version === version) return null;
            if (!newer && !recently) tell = r.material.title;
            return { ...rest, newer: { version, at: round.today }, ...(!newer && !recently ? { told_at: round.today } : newer || r.told_at ? { told_at: r.told_at ?? round.today } : {}) };
        });
    }
    return tell;
}

async function roundOfAccount(deps: ReuseDeps, ownerGhii: string, round: Round): Promise<void> {
    if (!await deps.storage.getOwner(localAccountName(ownerGhii))) return;
    // Nothing is switched off: the fetching goes on when the account is active again.
    if (await pausedAccountSkip(deps.storage, ownerGhii)) return;
    const person = asPerson(deps, ownerGhii);
    const materials = new Map<string, Receipt[]>();
    for (const r of await listReceipts(deps.storage, ownerGhii)) materials.set(r.material.id, [...(materials.get(r.material.id) ?? []), r]);
    const titles: string[] = [];
    const before = round.fetches;
    for (const receipts of materials.values()) {
        const title = await roundOfMaterial(deps, person, receipts, round);
        if (title) titles.push(cut(title, 120));
    }
    if (titles.length || round.fetches > before) emitChange('memory', ownerGhii);
    if (!titles.length) return;
    round.told++;
    const vars = { title: titles[0]!, n: titles.length - 1 };
    await notify(deps.storage, ownerGhii, titles.length === 1 ? {
        type: 'reuse_new_version', wordsBy: null, title: `New version: ${vars.title}`,
        body: 'Material you have taken into use has a newer version. Your receipts list it, and you can fetch it there.',
        link: USES_PAGE, i18n: { key: 'reuse_new_version', vars },
    } : {
        type: 'reuse_new_version', wordsBy: null, title: `New versions: ${vars.title} and ${vars.n} more`,
        body: 'Materials you have taken into use have newer versions. Your receipts list them, and you can fetch them there.',
        link: USES_PAGE, i18n: { key: 'reuse_new_versions', vars },
    });
}

/** The daily round over every account's receipts. The order changes by the day, so a limit leaves out others each time. */
export async function runNewVersions(deps: ReuseDeps, now = new Date()): Promise<{ told: number; fetched: number }> {
    const today = now.toISOString();
    const round: Round = { today, catalogues: new Set(), fetches: 0, told: 0, fetched: 0 };
    const turn = (ghii: string): string => createHash('sha256').update(`${today.slice(0, 10)} ${ghii}`).digest('hex');
    const accounts = (await receiptAccounts(deps.storage)).map(a => ({ a, at: turn(a) })).sort((x, y) => (x.at < y.at ? -1 : 1));
    for (const { a } of accounts) {
        await roundOfAccount(deps, a, round).catch((err: unknown) => logger.warn('reuse: the new versions of an account were not looked up', { error: String(err) }));
    }
    if (round.catalogues.size >= CATALOGUE_MAX || round.fetches >= FETCH_MAX) logger.warn('reuse: more new versions than one round looks up', { datasets: round.catalogues.size, fetches: round.fetches });
    return { told: round.told, fetched: round.fetched };
}
