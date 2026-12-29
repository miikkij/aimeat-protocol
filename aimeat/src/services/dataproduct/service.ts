/**
 * @file src/services/dataproduct/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data product capability, once, for every surface: define, get, list, delete,
 *   preview and run (plan doc-mvwxcas3dom3, D9). The REST routes in routes/dataproducts.ts and the MCP
 *   tool aimeat_dataproduct both call these functions and only render the answer.
 *
 *   WHO. The owner in person, or a principal of the owner (agent, app grant, ecosystem app) holding the
 *   words: storage:read to read a definition and to preview, storage:write and memory:write to define,
 *   run or delete one (the words a publish asks). Every source asks its own word as well, the one its
 *   direct read asks (./source-common.ts needWord). A visitor from another node and the shared
 *   anonymous principal are refused. A definition is read from the caller's own account only, so one
 *   account never reads, runs or deletes another's: such a name answers NOT_FOUND.
 *
 *   A DEFINITION IS CHECKED WHEN IT IS DEFINED. `define` reads every source as the caller before it
 *   stores anything, so a source the caller may not read, a mapping that names a missing column and an
 *   audience wider than a source are refused at once, not at the first scheduled run.
 *
 *   THE SCHEDULE BELONGS TO THE DEFINITION. `schedule: { cron }` makes one schedule of kind
 *   `dataproduct` (services/schedule/write.ts createScheduleRecord, as the caller, so it fires as its
 *   maker); a changed schedule replaces it, `schedule: null` removes it, and deleting the definition
 *   removes every `dataproduct` schedule naming it, whoever made it. A schedule that outlived what it
 *   acts for is the defect of the open incident "Deleting an agent leaves its schedule enabled".
 *
 *   EVERY RUN IS RECORDED on the definition as `lastRun`: when, whether it published, the version, the
 *   row counts, and for a failure the error and the source it came from. A failed run also goes on the
 *   package's pointer when the package exists (services/datapackage/store.ts recordFailure), so a
 *   consumer following the newest version sees that the newest attempt failed, with its code and
 *   without the error's own words, which can name a private source (failureForReaders). A run after a source
 *   change that fails also tells the owner, once until it succeeds again (tellChangeRunFailed).
 * @structure DataProductCtx · DataProductAnswer · defineProduct · getProduct · listProducts · deleteProduct
 *   · previewProductAnswer · runStored · tellChangeRunFailed · RunFacts · runFactsOf · putRunFactsBack
 * @usage
 *   const out = await defineProduct(ctx, name, body);
 *   if (!out.ok) return render(out.status, out.code, out.message);
 *
 *   A PRODUCT THAT RUNS WHEN ITS SOURCE CHANGES has no schedule record: define stores who it runs as
 *   (`runAs`, the fields a schedule record keeps of its maker) and tells ./on-change.ts, which runs it
 *   after a change as that maker, asked again at each run (services/schedule/actor.ts).
 * @version-history
 *   2026-12-29 — A run records the personal columns of its history nobody confirmed, and does not stop for them
 *     (./internal/unconfirmed-personal.ts; Jouni, 2026-12-29).
 *   2026-12-26 — runFactsOf and putRunFactsBack: a caller that takes a run back writes the definition's earlier
 *     lastRun and column snapshot back, on the record's version (security review U5, decision 7).
 *   2026-12-24 — DataProductCtx.fetched: a define and the run after it read a web address once.
 *   2026-12-23 — define refuses a schedule the clock would refuse before it stores anything, and the old
 *     schedule goes only after the new one is stored (security review portion 40, C4).
 *   2026-12-23 — `history`: a product that collects one runs once a day even with no clock of its own, its
 *     runs wait for each other, and the owner's confirmation of personal data is kept with its columns.
 *   2026-12-22 — get and list answer `origins`, the owner's own apps and products the data comes from,
 *     and list names the readers (`consumer_refs`) beside their count (./data-links.ts).
 *   2026-12-22 — The package pointer, which every reader reads, gets a failed run's code and not its
 *     message: the message named the private file or record that stopped the run.
 *   2026-12-22 — A run that changes the shape its readers rely on is refused unless accepted
 *     (acceptShapeChange); define says what a new definition changes; get and list answer the owner's
 *     own apps and products that read the package (./data-links.ts); a failed change run tells the owner.
 *   2026-11-28 — callerRefusal asks caller.anonymous, which covers the minted anonymous token (secaudit2026nov26).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   v1.2.1 — 2026-11-01 — A refusal carries its facts as `details` (the widest audience the sources
 *     allow), so a page says it in its own language (WP10e B9).
 *   v1.2.0 — 2026-11-01 — `schedule: { on: 'change' }` (WP9c): define keeps `runAs` and registers the
 *     product with the change runner; delete unregisters it. A clock schedule is removed for it. get
 *     answers `next_change_run_at` and `visitor_shares`, the live shares to people on other AIMEAT nodes.
 *   v1.1.0 — 2026-11-01 — The list carries each product's package, freshness, live shares, reads in the
 *     last seven days, next run and a short label of each source (./list-facts.ts; WP9a, the Offers page),
 *     and the node's data intermediation mode, which a sale on EXCHANGE is subject to (plan D7.1).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D9).
 */
import type { ScheduledJobRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { createScheduleRecord, newScheduleRefusal, type ScheduleWriteCaller } from '../schedule/write.js';
import { nodeContext } from '../node/context.js';
import { recordFailure } from '../datapackage/store.js';
import { readPointer } from '../datapackage/version-audience.js';
import { logger } from '../../utils/logger.js';
import {
    DataProductError, normaliseDefinition, dataProductKey, asDefinition, sourceLabel, failureForReaders,
    runsOnChange, type DataProductDefinition, type LastRun, type RunAs, type ShapeChange,
} from '../dataproduct-record/definition.js';
import { affectedBy, consumersOf, dataLinks, ownDefinitions } from './data-links.js';
import { notify } from '../notify.js';
import { sharedDataLink } from '../notifications/links.js';
import { noteChangeWatch, nextChangeRunAt } from './on-change.js';
import { isLiveShare, isNamedShare, packageOfPattern, shareMetaOf, shareView } from '../parties/shares.js';
import { shareReadStats } from '../parties/read-stats.js';
import { productListFacts } from './internal/list-facts.js';
import { intermediationMode } from '../data-intermediation-rule/gate.js';
import { prepareBuild, previewProduct, runProduct, type BuildContext, type RunMemory, type RunOutcome } from './internal/build.js';
import { confirmationOf, oneAtATime, personalRefusal } from './internal/history.js';
import { dailyCron, zoneOf } from '../dataproduct-record/history-clock.js';
import { DATAPRODUCT_SCHEDULE_KIND } from '../dataproduct-record/schedule-input.js';
import type { SourceDeps } from './internal/source-common.js';

export interface DataProductCtx {
    deps: SourceDeps;
    caller: CallerContext;
    /** `req.auth.app` of an app grant, for the publish gate. */
    app?: string;
    /** `req.auth.app_grant`, so an app's schedule fires as that app. */
    appGrant?: string;
    /** The schedule that fired a run. */
    schedule?: string;
    /** run: the caller accepts that this version changes the shape its readers rely on (./shape.ts). */
    acceptShapeChange?: boolean;
    /** Files of `url` sources fetched in this request, so a define and the run right after it read an address once. */
    fetched?: BuildContext['fetched'];
}

export type DataProductAnswer<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string; source?: string; details?: Record<string, unknown> };

const READ_WORDS = ['storage:read'] as const;
const WRITE_WORDS = ['storage:write', 'memory:write'] as const;

function refusal(e: unknown): { ok: false; status: number; code: string; message: string; source?: string; details?: Record<string, unknown> } {
    if (e instanceof DataProductError) {
        return { ok: false, status: e.status, code: e.code, message: e.message, ...(e.source ? { source: e.source } : {}), ...(e.details ? { details: e.details } : {}) };
    }
    throw e;
}

/** Who may do this: a node account of its own, holding the words. */
function callerRefusal(caller: CallerContext, words: readonly string[]): { ok: false; status: number; code: string; message: string } | null {
    if (caller.anonymous) return { ok: false, status: 401, code: 'AUTH_REQUIRED', message: 'A data product belongs to an account: sign in.' };
    if (caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'A session from another node does not define or run data products here.' };
    const missing = words.filter(w => !caller.has(w));
    if (missing.length) {
        return { ok: false, status: 403, code: 'SCOPE_DENIED', message: `This needs the ${missing.map(w => `"${w}"`).join(' and ')} permission${missing.length > 1 ? 's' : ''}. Ask the owner to grant ${missing.length > 1 ? 'them' : 'it'}.` };
    }
    return null;
}

async function readDefinition(ctx: DataProductCtx, name: string): Promise<DataProductDefinition | null> {
    const rec = await ctx.deps.storage.getMemory(ctx.caller.ownerGhii, dataProductKey(name));
    return asDefinition(rec?.value);
}

const notFound = (name: string) => ({ ok: false as const, status: 404, code: 'NOT_FOUND', message: `You have no data product "${name}". aimeat_dataproduct action "list" lists yours.` });

/** The schedules of kind dataproduct that build this product. */
async function schedulesOf(ctx: DataProductCtx, name: string): Promise<ScheduledJobRecord[]> {
    const jobs = await ctx.deps.storage.listScheduledJobs({ ownerScope: ctx.caller.ownerGhii, type: DATAPRODUCT_SCHEDULE_KIND });
    return jobs.filter(j => (j.input as { name?: unknown } | undefined)?.name === name);
}

/**
 * Remove a schedule that builds this product, whoever made it. Not deleteScheduleRecord: that asks
 * whether the caller may manage the schedule, and an agent may not manage one its owner made, which
 * would leave the owner's schedule firing at a product that no longer exists.
 */
async function removeSchedule(ctx: DataProductCtx, job: ScheduledJobRecord): Promise<void> {
    nodeContext().scheduler?.removeJob(job.id);
    await ctx.deps.storage.deleteScheduledJob(job.id);
    emitChange('scheduler');
}

function scheduleCallerOf(ctx: DataProductCtx): ScheduleWriteCaller {
    const c = ctx.caller;
    return {
        owner: c.owner, identity: c.principal, isOwnerSession: c.inPerson, scopes: [...c.scopes], roles: [...c.roles],
        ...(ctx.appGrant ? { appGrant: ctx.appGrant } : {}), isApp: c.kind === 'app', isEcosystem: c.kind === 'ecosystem',
    };
}

/** What the definition asks of the clock, beside the schedules the product has: the matching one of this maker is kept. */
async function schedulePlan(ctx: DataProductCtx, def: DataProductDefinition): Promise<{
    existing: ScheduledJobRecord[]; want: { cron: string; timezone?: string } | null; keep: ScheduledJobRecord | undefined;
}> {
    const existing = await schedulesOf(ctx, def.name);
    // A product that runs on a source change has no clock: every schedule record of it goes.
    // One with a history has a daily one all the same: a day nothing changed on has its state too.
    const want = def.schedule?.cron ? def.schedule as { cron: string; timezone?: string }
        : def.history ? { cron: dailyCron(def.name), timezone: await zoneOf(ctx.deps, ctx.caller.ownerGhii, def) } : null;
    const keep = want ? existing.find(j => j.cron === want.cron && (j.timezone ?? undefined) === want.timezone && j.createdBy === ctx.caller.principal) : undefined;
    return { existing, want, keep };
}

/**
 * Why the schedule this definition asks for cannot be made, or null. Asked before anything is stored: a
 * time the clock cannot read took the product's old schedule away and made no new one, so the product
 * stopped updating (security review portion 40, C4).
 */
async function scheduleRefusal(ctx: DataProductCtx, def: DataProductDefinition): Promise<{ ok: false; status: number; code: string; message: string } | null> {
    const { existing, want, keep } = await schedulePlan(ctx, def);
    if (!want || keep) return null;
    return newScheduleRefusal(ctx.deps, scheduleCallerOf(ctx), { kind: DATAPRODUCT_SCHEDULE_KIND, ...want }, existing.map(j => j.id));
}

/**
 * Make the stored schedules match the definition: keep a matching one of this maker, replace the rest.
 * The new schedule is stored before the old ones go, so a create that fails leaves the product its clock.
 */
async function syncSchedule(ctx: DataProductCtx, def: DataProductDefinition): Promise<{ schedule: ScheduledJobRecord | null } | { ok: false; status: number; code: string; message: string }> {
    const { existing, want, keep } = await schedulePlan(ctx, def);
    let schedule = keep ?? null;
    if (want && !keep) {
        const made = await createScheduleRecord({ storage: ctx.deps.storage, config: ctx.deps.config }, scheduleCallerOf(ctx), {
            kind: DATAPRODUCT_SCHEDULE_KIND, cron: want.cron, ...(want.timezone ? { timezone: want.timezone } : {}),
            input: { name: def.name }, display_name: `Data product ${def.title ?? def.name}`,
            purpose: `Builds a new version of the data package ${def.name} from its sources.`,
        }, undefined, { replaces: existing.map(j => j.id) });
        if (!made.ok) {
            return { ok: false, status: made.status, code: made.code, message: `The definition is stored, and its new schedule was not made${existing.length ? ', so the product keeps the schedule it had' : ''}: ${made.message}` };
        }
        schedule = made.schedule;
    }
    for (const j of existing) if (j !== keep) await removeSchedule(ctx, j);
    return { schedule };
}

const scheduleView = (j: ScheduledJobRecord | null) => (j ? { id: j.id, cron: j.cron, ...(j.timezone ? { timezone: j.timezone } : {}), enabled: j.enabled, next_run_at: j.nextRunAt ?? null } : null);

/** Store a definition, after reading every source as the caller. */
export async function defineProduct(ctx: DataProductCtx, name: string, body: Record<string, unknown>): Promise<DataProductAnswer<Record<string, unknown>>> {
    const who = callerRefusal(ctx.caller, WRITE_WORDS);
    if (who) return who;
    const norm = normaliseDefinition(name, body);
    if (!norm.ok) return { ok: false, status: 400, code: norm.code, message: norm.message };
    const now = new Date().toISOString();
    const previous = await readDefinition(ctx, name);
    const draft: DataProductDefinition = {
        ...norm.definition, definedBy: ctx.caller.principal, createdAt: previous?.createdAt ?? now, updatedAt: now,
        ...historyConfirmedBefore(norm.definition, previous),
        ...(runsOnChange(norm.definition) ? { runAs: runAsOf(ctx) } : {}),
    };
    const badSchedule = await scheduleRefusal(ctx, draft);
    if (badSchedule) return badSchedule;
    // Every source read as the caller, before anything is stored. A refusal of the audience or of a
    // personal column is the definition's own error, so it is refused here too. A changed shape is
    // what a new definition is often for: the answer says it, and the run asks whether it is accepted.
    let changes: ShapeChange[];
    let stored: DataProductDefinition;
    try {
        const mayConfirm = confirmsHistory(ctx);
        const prepared = await prepareBuild({ ...buildCtx(ctx), acceptShapeChange: true, defining: true, mayConfirm }, { ...draft, ...keptByRuns(previous) });
        if (prepared.refusal) throw prepared.refusal;
        const personal = prepared.history?.state.personal ?? [];
        const confirmedNow = !!draft.history?.confirm_personal && mayConfirm;
        if (draft.history && confirmedNow) draft.history = { ...draft.history, confirmed: confirmationOf(draft.history, ctx.caller.principal, now, personal) };
        changes = prepared.changes;
        // The record as it is now, not as it was before the sources were read: a run that ended meanwhile
        // keeps what it recorded, and a confirmation the owner took back meanwhile is not written again.
        stored = await updateRecord<DataProductDefinition>(ctx.deps.storage, ctx.caller.ownerGhii, dataProductKey(name),
            v => asDefinition(v) as DataProductDefinition, cur => {
                const next = { ...draft, ...keptByRuns(cur) };
                if (!draft.history || confirmedNow) return next;
                const { confirmed, ...asked } = draft.history;
                void confirmed;
                next.history = { ...asked, ...historyConfirmedBefore({ history: asked }, cur).history };
                const open = personalRefusal(next.history, personal, false);
                if (open) throw open;
                return next;
            }, { tag: 'dataproduct' });
    } catch (e) { return refusal(e); }
    const consumers = changes.length ? affectedBy(await consumersOf(ctx.deps, ctx.caller.ownerGhii, name), changes) : [];
    emitChange('memory', ctx.caller.ownerGhii);
    noteChangeWatch(ctx.caller.ownerGhii, name, stored);
    const synced = await syncSchedule(ctx, stored);
    if ('ok' in synced) return synced;
    return { ok: true, data: { definition: shownDefinition(stored), created: !previous, schedule: scheduleView(synced.schedule),
        ...(changes.length ? { shape_changes: changes, consumers } : {}) } };
}

/**
 * What runs wrote on a definition, which a new definition of the same name keeps. Not the unconfirmed personal
 * columns: a definition with one is refused, so the new one has none.
 */
function keptByRuns(def: DataProductDefinition | null | undefined): Pick<DataProductDefinition, 'lastRun' | 'sourceShapes'> {
    const { personal_unconfirmed, ...lastRun } = def?.lastRun ?? {} as LastRun;
    void personal_unconfirmed;
    return {
        ...(def?.lastRun ? { lastRun } : {}), ...(def?.sourceShapes ? { sourceShapes: def.sourceShapes } : {}),
    };
}

/** May this caller say that a history keeps personal data? The owner, or an agent the owner told; never an app about itself. */
const confirmsHistory = (ctx: DataProductCtx): boolean => !ctx.app && !ctx.schedule && ctx.caller.kind !== 'app' && ctx.caller.kind !== 'ecosystem';

/** The confirmation given before stands, for what it was given for, while the definition still says it. */
function historyConfirmedBefore(next: Pick<DataProductDefinition, 'history'>, previous: DataProductDefinition | null): Pick<DataProductDefinition, 'history'> {
    const confirmed = previous?.history?.confirmed;
    return next.history?.confirm_personal && confirmed ? { history: { ...next.history, confirmed } } : {};
}

/** A definition as an answer shows it: without what the node compares a source with (its shape, the origins a confirmation is for). */
function shownDefinition(def: DataProductDefinition): Record<string, unknown> {
    const { sourceShapes, ...shown } = def;
    void sourceShapes;
    if (!shown.history?.confirmed) return shown;
    const { origins, ...confirmed } = shown.history.confirmed;
    void origins;
    return { ...shown, history: { ...shown.history, confirmed } };
}

/** Whom a change run of this caller's definition acts as: what a schedule record would keep of it. */
function runAsOf(ctx: DataProductCtx): RunAs {
    const s = scheduleCallerOf(ctx);
    return { createdBy: s.identity, createdByAgent: !s.isOwnerSession, ...(s.appGrant ? { createdByApp: s.appGrant } : {}) };
}

function buildCtx(ctx: DataProductCtx): BuildContext {
    return {
        deps: ctx.deps, caller: ctx.caller, ...(ctx.app ? { app: ctx.app } : {}), ...(ctx.schedule ? { schedule: ctx.schedule } : {}),
        // A run nobody started accepts nothing, whatever the caller of this function set.
        ...(ctx.acceptShapeChange && !ctx.schedule ? { acceptShapeChange: true } : {}),
        ...(ctx.fetched ? { fetched: ctx.fetched } : {}),
    };
}

/** One definition, with its schedule and the package it builds. */
export async function getProduct(ctx: DataProductCtx, name: string): Promise<DataProductAnswer<Record<string, unknown>>> {
    const who = callerRefusal(ctx.caller, READ_WORDS);
    if (who) return who;
    const def = await readDefinition(ctx, name);
    if (!def) return notFound(name);
    const [job] = await schedulesOf(ctx, name);
    const pointer = await readPointer(ctx.deps, ctx.caller.ownerGhii, name);
    // The live shares to people on other AIMEAT nodes: no party holds them, so the parties list does not.
    const stats = await shareReadStats(ctx.deps.storage, ctx.caller.ownerGhii);
    const visitorShares = (await ctx.deps.storage.listConsents(ctx.caller.ownerGhii, { status: 'active' }))
        .filter(c => isNamedShare(c) && shareMetaOf(c).visitor === true && packageOfPattern(c.dataPattern) === name && isLiveShare(c))
        .map(c => shareView(c, {
            recipient_kind: 'visitor', display_name: typeof c.metadata?.displayName === 'string' ? c.metadata.displayName : c.recipient,
            last_read_at: stats.get(c.id)?.last_read_at ?? null, reads_7d: stats.get(c.id)?.reads_7d ?? 0,
        }));
    // Which of the owner's own apps and products the data comes from, and which read the package.
    const links = await dataLinks(ctx.deps, ctx.caller.ownerGhii);
    return { ok: true, data: { definition: shownDefinition(def), schedule: scheduleView(job ?? null), next_change_run_at: nextChangeRunAt(ctx.caller.ownerGhii, name), origins: links.origins.get(name) ?? [], consumers: links.consumers.get(name) ?? [], visitor_shares: visitorShares, package: pointer ? { package_id: pointer.packageId, content_hash: pointer.contentHash || null, updated_at: pointer.updatedAt, visibility: pointer.visibility ?? 'public', ...(pointer.lastError ? { last_error: pointer.lastError } : {}) } : null } };
}

/** The caller's own definitions, newest first. */
export async function listProducts(ctx: DataProductCtx): Promise<DataProductAnswer<Record<string, unknown>>> {
    const who = callerRefusal(ctx.caller, READ_WORDS);
    if (who) return who;
    const defs = (await ownDefinitions(ctx.deps.storage, ctx.caller.ownerGhii))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    // Each row's package, freshness, live shares and reads, so the list answers "what do I offer,
    // is any of it stale, who reads it" without a second call per product.
    const facts = await productListFacts(ctx.deps, ctx.caller.ownerGhii, defs.map(d => d.name));
    const links = defs.length ? await dataLinks(ctx.deps, ctx.caller.ownerGhii) : null;
    // A list row names each reader once; the columns and the purpose are in the product's own answer.
    const consumerRefs = (name: string) => [...new Map((links?.consumers.get(name) ?? [])
        .map(c => [`${c.kind}:${c.ref}`, { kind: c.kind, ref: c.ref, ...(c.title ? { title: c.title } : {}) }])).values()];
    const jobs = await ctx.deps.storage.listScheduledJobs({ ownerScope: ctx.caller.ownerGhii, type: DATAPRODUCT_SCHEDULE_KIND });
    // A product that runs on a source change has its next run only while a seen change waits.
    const nextRunOf = (name: string) => jobs.find(j => (j.input as { name?: unknown } | undefined)?.name === name)?.nextRunAt
        ?? nextChangeRunAt(ctx.caller.ownerGhii, name);
    return { ok: true, data: { products: defs.map(d => ({
        name: d.name, title: d.title ?? null, visibility: d.visibility, sources: d.sources.map(s => ({ id: s.id, kind: s.kind, ...sourceLabel(s) })),
        combine: d.combine.mode, schedule: d.schedule ?? null, next_run_at: nextRunOf(d.name), last_run: d.lastRun ?? null, updated_at: d.updatedAt,
        ...(facts.get(d.name) ?? { package: null, freshness: null, shares: 0, reads_7d: 0 }), consumers: links?.consumers.get(d.name)?.length ?? 0,
        origins: links?.origins.get(d.name) ?? [], consumer_refs: consumerRefs(d.name),
    })), total: defs.length, data_intermediation: intermediationMode(ctx.deps.config) } };
}

/** Delete a definition and every schedule that builds it. The package and its versions stay. */
export async function deleteProduct(ctx: DataProductCtx, name: string): Promise<DataProductAnswer<Record<string, unknown>>> {
    const who = callerRefusal(ctx.caller, WRITE_WORDS);
    if (who) return who;
    const def = await readDefinition(ctx, name);
    if (!def) return notFound(name);
    const jobs = await schedulesOf(ctx, name);
    for (const j of jobs) await removeSchedule(ctx, j);
    await ctx.deps.storage.deleteMemory(ctx.caller.ownerGhii, dataProductKey(name), ctx.caller.principal);
    noteChangeWatch(ctx.caller.ownerGhii, name, null);
    emitChange('memory', ctx.caller.ownerGhii);
    return { ok: true, data: { name, deleted: true, schedules_removed: jobs.map(j => j.id), package_kept: !!(await readPointer(ctx.deps, ctx.caller.ownerGhii, name)) } };
}

/** Preview a stored definition, or a draft body that is not stored yet. Publishes nothing. */
export async function previewProductAnswer(ctx: DataProductCtx, name: string, draftBody?: Record<string, unknown>): Promise<DataProductAnswer<Record<string, unknown>>> {
    const who = callerRefusal(ctx.caller, READ_WORDS);
    if (who) return who;
    let def: DataProductDefinition | null;
    let draft = false;
    if (draftBody && Array.isArray(draftBody.sources)) {
        const norm = normaliseDefinition(name, draftBody);
        if (!norm.ok) return { ok: false, status: 400, code: norm.code, message: norm.message };
        const now = new Date().toISOString();
        const previous = await readDefinition(ctx, name);
        def = { ...norm.definition, definedBy: ctx.caller.principal, createdAt: now, updatedAt: now, ...keptByRuns(previous), ...historyConfirmedBefore(norm.definition, previous) };
        draft = true;
    } else {
        def = await readDefinition(ctx, name);
        if (!def) return notFound(name);
    }
    try {
        return { ok: true, data: await previewProduct({ ...buildCtx(ctx), ...(draft ? { defining: true, mayConfirm: confirmsHistory(ctx) } : {}) }, def) };
    } catch (e) { return refusal(e); }
}

/** Record a run on the definition, on its version, so a concurrent define is not lost. `remember`: what a run that published saw. */
async function recordRun(deps: SourceDeps, ownerGhii: string, name: string, run: LastRun, remember?: RunMemory): Promise<void> {
    await updateRecord(deps.storage, ownerGhii, dataProductKey(name), v => asDefinition(v),
        cur => {
            if (!cur) return UNCHANGED;
            // A failed run saw nothing of the history, so what the run before it said of the personal columns stands.
            const open = run.ok ? undefined : cur.lastRun?.personal_unconfirmed;
            return { ...cur, lastRun: open ? { ...run, personal_unconfirmed: open } : run, ...(remember ?? {}) };
        }, { tag: 'dataproduct' });
}

/** What a run records on a definition: its `lastRun` and the column snapshot of its sources. */
export type RunFacts = Pick<DataProductDefinition, 'lastRun' | 'sourceShapes'>;

/** The run facts definition `name` holds now, read before a run whose outcome its caller may take back; null with no definition. */
export async function runFactsOf(deps: Pick<SourceDeps, 'storage'>, ownerGhii: string, name: string): Promise<RunFacts | null> {
    const def = asDefinition((await deps.storage.getMemory(ownerGhii, dataProductKey(name)))?.value);
    return def ? { ...(def.lastRun ? { lastRun: def.lastRun } : {}), ...(def.sourceShapes ? { sourceShapes: def.sourceShapes } : {}) } : null;
}

/**
 * Write back the run facts `earlier` of definition `name` after a run its caller took back (services/reuse:
 * a take refused after the copy, security review U5, decision 7), on the record's version. Only while the
 * definition still records the run that was taken back (`runAt`, its lastRun.at): a later run, an edit's
 * own facts and a definition deleted meanwhile stay as they are. A fact absent before is removed.
 */
export async function putRunFactsBack(deps: Pick<SourceDeps, 'storage'>, ownerGhii: string, name: string, earlier: RunFacts, runAt: string): Promise<boolean> {
    let wrote = false;
    await updateRecord(deps.storage, ownerGhii, dataProductKey(name), v => asDefinition(v),
        cur => {
            wrote = false;
            if (!cur || cur.lastRun?.at !== runAt) return UNCHANGED;
            const { lastRun, sourceShapes, ...rest } = cur;
            void lastRun; void sourceShapes;
            wrote = true;
            return { ...rest, ...(earlier.lastRun ? { lastRun: earlier.lastRun } : {}), ...(earlier.sourceShapes ? { sourceShapes: earlier.sourceShapes } : {}) };
        }, { tag: 'dataproduct' });
    return wrote;
}

/**
 * Tell the owner that a run after a source change failed, on the first failure after a good run. A run
 * on a clock is told by the scheduler (services/schedule/failures.ts), and a run by hand answers the
 * person who started it; until 2026-12-22 a change run told nobody. A failure the run could not record
 * itself (the maker lost its permission, an unexpected error) is recorded here first, so the
 * product's page says it too. Best-effort: a notice that fails changes nothing about the run.
 */
export async function tellChangeRunFailed(deps: SourceDeps, ownerGhii: string, before: DataProductDefinition, error: string): Promise<void> {
    try {
        const now = asDefinition((await deps.storage.getMemory(ownerGhii, dataProductKey(before.name)))?.value);
        if (!now) return;   // deleted while it ran
        if (now.lastRun?.at === before.lastRun?.at) {
            await recordRun(deps, ownerGhii, before.name, { at: new Date().toISOString(), ok: false, error });
            if (await readPointer(deps, ownerGhii, before.name)) await recordFailure(deps, ownerGhii, before.name, failureForReaders());
        }
        if (before.lastRun?.ok === false) return;
        const name = now.title ?? now.name;
        const run = now.lastRun?.ok === false && now.lastRun.at !== before.lastRun?.at ? now.lastRun : undefined;
        const detail = run?.error ?? error;
        const link = sharedDataLink(now.name);
        // A changed shape waits for the owner's word, so it is said as that, with the names it concerns.
        const what = [...new Set((run?.shape_changes ?? []).map(c => c.published_as ?? c.column ?? c.table ?? ''))].filter(Boolean).join(', ');
        await notify(deps.storage, ownerGhii, {
            type: 'dataproduct_failed',
            title: `Your data product "${name}" could not update`,
            body: `Its source changed, and the run failed. Readers keep the last version. ${detail}`,
            link, i18n: what ? { key: 'dataproduct_shape', vars: { name, what } } : { key: 'dataproduct_failed', vars: { name, detail } },
        });
        emitChange('notifications', ownerGhii);
    } catch (err) {
        logger.warn('dataproduct: the owner could not be told about a failed change run', { name: before.name, error: String(err) });
    }
}

/** Build and publish one version of a stored definition. */
export async function runStored(ctx: DataProductCtx, name: string): Promise<DataProductAnswer<RunOutcome & { last_run: LastRun }>> {
    const who = callerRefusal(ctx.caller, WRITE_WORDS);
    if (who) return who;
    const def = await readDefinition(ctx, name);
    if (!def) return notFound(name);
    if (!def.history) return runDefinition(ctx, def);
    // Two runs of one history at once would each add their day to the same version, and one day would be
    // lost. The second reads the definition again, because the first wrote where the history is.
    return oneAtATime(`${ctx.caller.ownerGhii}/${name}`, async () => {
        const now = await readDefinition(ctx, name);
        return now ? runDefinition(ctx, now) : notFound(name);
    });
}

async function runDefinition(ctx: DataProductCtx, def: DataProductDefinition): Promise<DataProductAnswer<RunOutcome & { last_run: LastRun }>> {
    const { name } = def;
    const at = new Date().toISOString();
    try {
        const { outcome: out, remember, unconfirmed } = await runProduct(buildCtx(ctx), def);
        const run: LastRun = { at, ok: true, version: out.content_hash, unchanged: out.unchanged, rows: out.rows, sources: out.sources,
            ...(out.shape_changes ? { shape_changes: out.shape_changes } : {}),
            ...(out.publish_request ? { publish_request: out.publish_request } : {}),
            ...(unconfirmed.length ? { personal_unconfirmed: unconfirmed } : {}) };
        await recordRun(ctx.deps, ctx.caller.ownerGhii, name, run, remember);
        return { ok: true, data: { ...out, last_run: run } };
    } catch (e) {
        if (!(e instanceof DataProductError)) throw e;
        const run: LastRun = { at, ok: false, error: e.message, code: e.code, ...(e.source ? { source: e.source } : {}),
            ...(e.code === 'SHAPE_CHANGED' ? { shape_changes: e.details?.changes as ShapeChange[] } : {}) };
        await recordRun(ctx.deps, ctx.caller.ownerGhii, name, run);
        // The package's own pointer says the newest attempt failed, when the package exists already. Every
        // reader of the package reads the pointer, so it gets the code and not the refusal's own words.
        if (await readPointer(ctx.deps, ctx.caller.ownerGhii, name)) {
            await recordFailure(ctx.deps, ctx.caller.ownerGhii, name, failureForReaders(e.code))
                .catch(err => logger.warn('dataproduct: the failure could not be recorded on the package pointer', { name, error: String(err) }));
        }
        return refusal(e);
    }
}
