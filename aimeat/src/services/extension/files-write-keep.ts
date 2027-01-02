/**
 * @file src/services/extension/files-write-keep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an app grant or an ecosystem app may store a file through an extension's
 *   ctx.files.write without storage:write, and the once-per-node step that keeps the apps published
 *   before that question was asked.
 *
 *   WHY. POST /v1/storage asks storage:write of every principal but the owner in person. ctx.files.write
 *   asked it of an agent only (E2E audit M253), so an app grant or an ecosystem app holding ext:invoke
 *   stored files in the owner's storage without the word (F-c93e56827c). Since 2026-12-18 it is asked of
 *   them too (services/extension/invoke.ts). A published app's permissions change only when its author
 *   publishes it again (purpose rule 4), so an app published before the change, and an ecosystem app
 *   approved before it, keep writing as they did (the owner's decision of 2026-12-18). A new one is asked.
 *
 *   WHICH. Every app with a version published before the step's time, and every approved or active
 *   ecosystem app made before it. The record lists them; nothing is written onto a scope list, because
 *   storage:write also opens POST /v1/storage, which these apps never had. The check asks that the app
 *   under the listed address is the one the step listed: an app whose every version is newer than the
 *   step, or an ecosystem app made after it, is a new app under a released name and is asked.
 *
 *   WHEN. Once, recorded under `system@<nodeId>` (FILES_WRITE_KEEP_KEY), claimed before the work
 *   (services/once-only-step.ts). Awaited before the node serves (server-bootstrap/once-only-keep-steps.ts).
 * @structure FILES_WRITE_KEEP_KEY · keepExtensionFilesWriteOnce(storage, config, opts?) ·
 *   renameAppInFilesWriteKeep(storage, nodeId, fromRef, toRef) · appFilesWriteAsk(storage, nodeId, caller)
 * @usage
 *   await keepExtensionFilesWriteOnce(storage, config);                       // boot
 *   const ask = await appFilesWriteAsk(storage, config.nodeId, caller);       // services/extension/invoke.ts
 * @version-history
 *   2027-01-02 — endAppInFilesWriteKeep: an app that is gone leaves the list.
 *   2026-12-26 — renameAppInFilesWriteKeep: an app that moves with its grants keeps writing (security review portion 76).
 *   2026-12-18 — Initial (security review portion 27, F-c93e56827c; the owner's decision).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { claimOnceOnlyStep, keptBefore, madeBefore } from '../once-only-step.js';
import { allowanceAppId } from '../app-record/scope-allowance-store.js';
import { equalAppId } from '../../utils/app-name-match.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';

/** The record under `system@<nodeId>` that lists the kept apps. */
export const FILES_WRITE_KEEP_KEY = 'migrations.extension-files-write-app-keep';

const WORD = 'storage:write';

/** One hosted app the step kept: its address `owner/filename` and where its versions are stored. */
interface KeptApp { id: string; ownerGaii: string; filename: string }
/** One ecosystem app the step kept. */
interface KeptEco { id: string; owner: string }
interface KeepRecord { at?: unknown; apps?: unknown; ecosystem?: unknown }

/** Record every app published and every ecosystem app approved before the step, once per node. */
export async function keepExtensionFilesWriteOnce(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, opts: { existedBefore?: string } = {},
): Promise<{ ran: boolean; apps: number; ecosystem: number }> {
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, FILES_WRITE_KEEP_KEY);
    if (!claim) return { ran: false, apps: 0, ecosystem: 0 };
    const cutoff = keptBefore(claim, opts.existedBefore);
    const apps: KeptApp[] = [];
    const ecosystem: KeptEco[] = [];
    try {
        for (let offset = 0; ; offset += 200) {
            const page = await storage.listApps({ adminView: true, limit: 200, offset, sort: 'newest' });
            for (const app of page.apps) {
                // The newest version's time: an app first published before the step has a newer version
                // only when its author published it again, which the check below still keeps.
                if (!madeBefore(app.createdAt, cutoff) && !(await firstPublishedBefore(storage, app.ownerGaii, app.filename, cutoff))) continue;
                apps.push({ id: `${app.ownerName}/${app.filename}`, ownerGaii: app.ownerGaii, filename: app.filename });
            }
            if (page.apps.length < 200 || offset + 200 >= page.total) break;
        }
        for (const owner of await storage.listOwners()) {
            for (const eco of await storage.getEcosystemAppsByOwner(owner.name)) {
                if (eco.status !== 'approved' && eco.status !== 'active') continue;
                if (!madeBefore(eco.createdAt, cutoff)) continue;
                ecosystem.push({ id: eco.geai, owner: eco.owner });
            }
        }
        await claim.finish({ at: new Date(cutoff).toISOString(), word: WORD, apps, ecosystem });
    } catch (err) {
        await claim.release();
        throw err;
    }
    if (apps.length || ecosystem.length) {
        logger.info(`Extension file writes: ${apps.length} published app(s) and ${ecosystem.length} ecosystem app(s) keep storing files without ${WORD}`);
    }
    return { ran: true, apps: apps.length, ecosystem: ecosystem.length };
}

/** True when some version of the app was published before `cutoff`. */
async function firstPublishedBefore(storage: Storage, ownerGaii: string, filename: string, cutoff: number): Promise<boolean> {
    const versions = await storage.listAppVersionSummaries(ownerGaii, filename);
    return versions.some(v => !!v.createdAt && madeBefore(v.createdAt, cutoff));
}

/**
 * An app moved to another owner with the grants people gave it: the step lists it under its new address,
 * so it keeps writing (services/app-rename/kept-permissions.ts). Its versions moved with the times they
 * were published at. A later app of the old address is a new app and is asked.
 */
export async function renameAppInFilesWriteKeep(storage: Storage, nodeId: string, fromRef: string, toRef: string): Promise<void> {
    await updateMemoryRecord(storage, `system@${nodeId}`, FILES_WRITE_KEEP_KEY, stored => {
        const rec = stored?.value as KeepRecord | undefined;
        const listed = Array.isArray(rec?.apps) ? rec.apps as KeptApp[] : [];
        const names = (ref: string) => (a: KeptApp): boolean => !!a && typeof a.id === 'string' && equalAppId(a.id, ref);
        const entry = listed.find(names(fromRef));
        if (!entry) return UNCHANGED;
        const slash = toRef.indexOf('/');
        const moved: KeptApp = { ...entry, id: toRef, ownerGaii: `${toRef.slice(0, slash)}@${nodeId}`, filename: toRef.slice(slash + 1) };
        return { value: { ...rec, apps: [...listed.filter(a => !names(fromRef)(a) && !names(toRef)(a)), moved] } };
    });
}

/** The app is gone, so the list names it no more (services/app-rename/ended-permissions.ts). */
export async function endAppInFilesWriteKeep(storage: Storage, nodeId: string, appRef: string): Promise<void> {
    await updateMemoryRecord(storage, `system@${nodeId}`, FILES_WRITE_KEEP_KEY, stored => {
        const rec = stored?.value as KeepRecord | undefined;
        const listed = Array.isArray(rec?.apps) ? rec.apps as KeptApp[] : [];
        const apps = listed.filter(a => !(a && typeof a.id === 'string' && equalAppId(a.id, appRef)));
        return apps.length === listed.length ? UNCHANGED : { value: { ...rec, apps } };
    });
}

/** Every app the keep step listed (`owner/filename`). */
export async function appsInFilesWriteKeep(storage: Storage, nodeId: string): Promise<string[]> {
    const rec = (await storage.getMemory(`system@${nodeId}`, FILES_WRITE_KEEP_KEY))?.value as KeepRecord | undefined;
    return (Array.isArray(rec?.apps) ? rec.apps as KeptApp[] : []).flatMap(a => (typeof a?.id === 'string' ? [a.id] : []));
}

/**
 * The refusal ctx.files.write gives an app grant or an ecosystem app without storage:write, or
 * undefined when the write may go ahead: another kind of caller (asked elsewhere), the word held, or
 * an app the keep step listed. A read failure answers with the refusal, as the rule without the
 * allowance would.
 */
export async function appFilesWriteAsk(
    storage: Storage, nodeId: string,
    caller: { kind: string; gaii: string; owner: string; scopes: readonly string[]; appGrantId?: string | null },
): Promise<string | undefined> {
    if (caller.kind !== 'app' && caller.kind !== 'ecosystem') return undefined;
    if (scopeIsCovered([...caller.scopes], WORD)) return undefined;
    const kept = await keptCaller(storage, nodeId, caller).catch((err: unknown) => {
        logger.warn('extension file writes: the keep record could not be read; the write is asked for the word', { error: String(err) });
        return false;
    });
    if (kept) return undefined;
    return caller.kind === 'app'
        ? 'This app may not store files in the account: its permissions do not include storage:write. The app\'s author adds storage:write to the app\'s aimeat-scopes and publishes it again, and the person allows it when the app asks. Nothing was stored.'
        : 'This ecosystem app may not store files in the account: the person did not allow it storage:write. The person approves the app again with storage:write. Nothing was stored.';
}

async function keptCaller(
    storage: Storage, nodeId: string, caller: { kind: string; gaii: string; owner: string; appGrantId?: string | null },
): Promise<boolean> {
    const rec = (await storage.getMemory(`system@${nodeId}`, FILES_WRITE_KEEP_KEY))?.value as KeepRecord | undefined;
    const at = typeof rec?.at === 'string' ? Date.parse(rec.at) : NaN;
    if (!rec || Number.isNaN(at)) return false;
    if (caller.kind === 'ecosystem') {
        const listed = Array.isArray(rec.ecosystem) ? rec.ecosystem as KeptEco[] : [];
        const entry = listed.find(e => e && e.id === caller.gaii);
        if (!entry) return false;
        const now = await storage.getEcosystemApp(caller.gaii);
        return !!now && now.owner === entry.owner && madeBefore(now.createdAt, at);
    }
    if (!caller.appGrantId) return false;
    const grant = await storage.getAppGrant(caller.appGrantId);
    if (!grant || grant.revoked) return false;
    const appId = allowanceAppId(grant.app);
    const listed = Array.isArray(rec.apps) ? rec.apps as KeptApp[] : [];
    const entry = listed.find(a => a && typeof a.id === 'string' && equalAppId(a.id, appId));
    if (!entry) return false;
    return firstPublishedBefore(storage, entry.ownerGaii, entry.filename, at);
}
