/**
 * @file services/packages/compose/package-withdrawals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Withdrawing a bad version of a package from the nodes that have it (T6 of
 *   https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e, section 5; phase 5).
 *
 *   WHAT A WITHDRAWAL IS. The package's author or an operator marks one version `withdrawn`, with a
 *   reason. From then on nothing serves it: install, the repository's channel and every pull read only
 *   published (and beta) versions. The reason is kept in one record per package group
 *   (package-withdrawal-record.ts). Who still reads the version is package-read.ts packageVisibleTo.
 *
 *   WHAT HAPPENS TO THE COPIES. Each installed copy of that version is told once, and the extensions it
 *   installed are switched off, because an extension is the part that runs by itself. Apps, records and
 *   skills stay as they are: switching them off would take the person's own data with them, and the
 *   owner decides. A copy on this node is reached at once; a copy on a customer node is reached by that
 *   node's daily check, which reads `withdrawn` on the repository's listing (package-upstream-refresh.ts).
 *
 *   AFTER IT. The author publishes a fixed version, which a managed copy then receives as an ordinary
 *   update. A version an operator withdrew goes back only by an operator; the author publishes again one
 *   they withdrew themselves (package-create.ts setPackageVersionStatus; Jouni, 2026-12-26).
 * @structure withdrawVersion() · actOnWithdrawn() · installedPages()
 * @version-history
 *   2026-12-26 — The record moved to package-withdrawal-record.ts and is written before the status, with the
 *     status the version had; a version withdrawn again after an operator put it back reaches its copies
 *     again (security review portion 63, decision U4-3).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-25 — A package the caller has no relation to answers as a missing one (package-read.ts
 *     knowsPackage; consumer accounts phase 1, row 7).
 *   2026-12-21 — The withdrawal record is written on its version (record-cas.ts updateRecord), so two
 *     withdrawals of one group at once keep both (F-1396f820f7); a withdrawal reaches every install of
 *     the group, a page at a time (installedPages), not the first 1000 (F-909a4fedca). Both security
 *     review portion 29.
 *   2026-11-10 — The notice opens the package (packageLink) (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 5).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, PackageInstanceRecord } from '../../../storage/interface.js';
import type { Scheduler } from '../../scheduler.js';
import { deactivateExtension } from '../../extension/lifecycle.js';
import { firstNoticeFor } from './internal/package-notices.js';
import { knowsPackage } from './package-read.js';
import { notify } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { packageLink } from '../../notifications/links.js';
import { resolveGhii } from '../../../utils/ghii-resolver.js';
import { logger } from '../../../utils/logger.js';
import { operatorWithdrawal, recordWithdrawal, type Withdrawal } from './internal/package-withdrawal-record.js';

type Fail = { ok: false; status: number; code: string; message: string };

type Deps = { storage: Storage; config: AimeatConfig; scheduler?: Scheduler | null };

/**
 * Withdraw one version: mark it, keep the reason, and act on every copy of it on this node. The
 * package's author or an operator.
 */
export async function withdrawVersion(
    deps: Deps, caller: { owner: string; isOperator: boolean }, input: { groupId: string; version: string; reason: unknown },
): Promise<{ ok: true; withdrawal: Withdrawal; copies_here: number } | Fail> {
    const { storage } = deps;
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 10 || reason.length > 1000) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'reason says why the version is withdrawn, in 10 to 1000 characters: every owner who has it reads it.' };
    }
    const pkg = await storage.getPackageByGroupAndVersion(input.groupId, input.version);
    if (!pkg || !(await knowsPackage(storage, pkg, caller))) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Version ${input.version} not found for package ${input.groupId}` };
    if (pkg.author !== caller.owner && !caller.isOperator) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only the package\'s author or an operator withdraws a version.' };
    }
    // Archived since an operator withdrew it: that withdrawal still stands.
    if (pkg.status === 'withdrawn' || (pkg.status === 'archived' && await operatorWithdrawal(storage, pkg))) {
        return { ok: false, status: 409, code: 'ALREADY_WITHDRAWN', message: `Version ${input.version} was withdrawn already.` };
    }
    const now = new Date().toISOString();
    // The record first: a status change of the author's that lands between the two writes reads it
    // (package-create.ts setPackageVersionStatus).
    const withdrawal = await recordWithdrawal(storage, pkg, { version: input.version, reason, by: caller.owner, at: now, was: pkg.status });
    await storage.updatePackage(pkg.id, { status: 'withdrawn', updatedAt: now });
    emitChange('packages');
    // Every install of the group on this node, a page at a time: the first 1000 were all it reached,
    // and the version was picked after the limit (F-909a4fedca).
    let copies = 0;
    for await (const inst of installedPages(storage, { packageGroupId: input.groupId })) {
        if (inst.packageVersion !== input.version || inst.forkedAt) continue;
        await actOnWithdrawn(deps, inst, withdrawal);
        copies++;
    }
    return { ok: true, withdrawal, copies_here: copies };
}

/** The installs a page holds; a page shorter than this is the last. */
const INSTALL_PAGE = 500;

/**
 * Every installed package on this node that `filter` names, a page at a time, each once. Shared with
 * the daily upstream check (package-upstream-refresh.ts), which read the first 1000 of the node too
 * (F-1f2fccef5f). An install that lands while the pages are read may be met on the next run.
 */
export async function* installedPages(storage: Storage, filter: { owner?: string; packageGroupId?: string }): AsyncGenerator<PackageInstanceRecord> {
    const seen = new Set<string>();
    for (let offset = 0; ; offset += INSTALL_PAGE) {
        const { instances } = await storage.listInstances({ ...filter, status: 'installed', limit: INSTALL_PAGE, offset });
        for (const inst of instances) {
            if (seen.has(inst.id)) continue;
            seen.add(inst.id);
            yield inst;
        }
        if (instances.length < INSTALL_PAGE) return;
    }
}

/**
 * One installed copy of a withdrawn version: its extensions off, and its owner told once for each
 * withdrawal (`round`). Never throws; a failure is logged and the next daily check tries again.
 */
export async function actOnWithdrawn(deps: Deps, inst: PackageInstanceRecord, w: { version: string; reason: string; round?: number }): Promise<void> {
    try {
        if (!await firstNoticeFor(deps.storage, `${inst.id}:withdrawn`, (w.round ?? 1) > 1 ? `${w.version}#${w.round}` : w.version)) return;
        const off: string[] = [];
        for (const c of inst.installedComponents.filter(x => x.type === 'extension')) {
            if (await deactivateExtension({ storage: deps.storage, config: deps.config, scheduler: deps.scheduler ?? null }, c.registeredAs)) off.push(c.registeredAs);
        }
        const ownerGhii = await resolveGhii(deps.storage, inst.owner, deps.config);
        await notify(deps.storage, ownerGhii, {
            type: 'package_version_withdrawn', wordsBy: null, // the author's reason
            title: `The version of ${inst.label} you have was withdrawn`,
            body: `Its author withdrew version ${w.version}: ${w.reason}${off.length ? ` Its extensions were switched off: ${off.join(', ')}.` : ''} Your apps and records stay as they are.`,
            link: packageLink(inst.packageGroupId),
            i18n: { key: 'package_version_withdrawn', vars: { label: inst.label, version: w.version, reason: w.reason } },
        });
        emitChange('notifications', ownerGhii);
    } catch (err) {
        logger.warn('package-withdrawals: acting on one copy failed', { instance: inst.id, error: String(err) });
    }
}
