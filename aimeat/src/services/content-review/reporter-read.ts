/**
 * @file src/services/content-review/reporter-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Can the reporter of a target read it? The read gate of the target's own kind, asked for the
 *   reporter. A report opens private content to a moderator only when the answer was yes at the moment of the
 *   report (report.ts keeps it on the flag, decide.ts reads it; Jouni, 2026-12-28).
 *
 *   WHO IS ASKED ABOUT. The person behind the report, and the agent or app that sent it: either of them who
 *   can read the target is enough. A report without an account, by the node itself or by an account of another
 *   node answers no.
 *
 *   NOTHING IS WRITTEN. An ordinary read keeps an audit row of a refused reader, which the owner of the content
 *   can see. Here that row would name the reporter, so every gate is asked in its form that writes none.
 *
 *   WHAT IT CANNOT KNOW. Somebody who opened an app with its access code, or a document through a share link,
 *   holds nothing the node can ask about, so the answer is no and an operator opens the content. A decision
 *   against the content is not counted either: it hides the content from everybody, and the review still needs it.
 * @structure reporterCouldRead() · GATES
 * @usage if (await reporterCouldRead({ storage, config }, { type: 'memory', id }, flag.flaggedBy)) …
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, A-9 and D-2).
 */
import type { AimeatConfig } from '../../config.js';
import type { ContentLabelTarget, Storage } from '../../storage/interface.js';
import { ANONYMOUS_ACCOUNT } from '../../auth/anonymous-principal.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';
import { localAccountName, localAccountOf } from '../../utils/gaii.js';
import { isSameAccount } from '../../utils/same-account.js';
import { authorizeRead, canReadWorkspaceRecords, decideWorkspaceRead } from '../access-guard.js';
import { mayOpenApp } from '../app-access/access.js';
import { accountAppReader, gatesRefusal } from '../app-access/read-gate.js';
import { appIsPaced } from '../app-record/pacing.js';
import { effectiveDevLevel } from '../app-rights/dev-grant.js';
import { hasLicenseUnderAnyName } from '../app-rights/former-names.js';
import { boardVisibleToCaller } from '../boards/write.js';
import { SPACE_FILE_PREFIX, SPACE_KEY_PREFIX } from '../app-space-record/prefixes.js';
import { decideAppSpace } from '../app-space/access.js';
import { agentSessionCaller, callerFromAuth } from '../caller-context.js';
import { audienceCheck } from '../classification/audience.js';
import { labelById } from '../classification/defaults.js';
import { effectiveLabels } from '../classification/effective.js';
import { fileTarget, memoryTarget, targetId } from '../classification/labels.js';
import { scopeOrganism } from '../classification/policy.js';
import { activePolicies } from '../classification/reader.js';
import { checkConsentForRead } from '../consent/consent.js';
import { seesAction } from '../cortex/action-reach.js';
import { canSeeCortex } from '../cortex/lifecycle.js';
import { datapackageReadable } from '../datapackage-record/audience.js';
import { trustedPackageOf } from '../datapackage-record/audience-record.js';
import { contractReadOf, contractReadOfFile } from '../datapackage/contract-read.js';
import { packageFileVerdict } from '../datapackage/file-read.js';
import { agentHiddenFrom } from '../known/agent.js';
import { knowledgeAudienceAllows, packageAudienceOf } from '../knowledge-record/audience.js';
import { findPackageCopy } from '../knowledge-record/package-copy.js';
import { isVisitorReport, reporterAccount } from '../moderation/flags.js';
import type { Target, TargetType } from '../moderation/target.js';
import { NODE_REPORTER } from '../moderation/review.js';
import { organismShownTo } from '../organism-read/member.js';
import { mayOpenPage } from '../page/access.js';
import { readOrganismMetaCopy } from '../place/record-helpers.js';
import { portfolioConfigInForce, portfolioReadGaiis } from '../portfolio-record/config.js';
import { mayReadSkill } from '../skill/audience.js';
import { manifestKey } from '../skill/refs.js';
import { publiclyResolvableWithShares } from '../workspace/shared-provenance.js';

interface Deps { storage: Storage; config: AimeatConfig }

/** One reader a gate is asked for: the person, or the agent or app that acts for them. */
interface Reader {
    /** The account name. */
    owner: string;
    /** The person's full identity, `name@node`. */
    ghii: string;
    /** The full identity of this reader. */
    gaii: string;
    /** As a token carries it: the account name for the person, the full identity for an agent. */
    auth: { sub: string; owner: string; roles: string[]; scopes: string[] };
}

type Gate = (deps: Deps, who: Reader, id: string) => Promise<boolean>;

const split = (id: string): [string, string] | null => {
    const at = id.indexOf('::');
    return at > 0 && at + 2 < id.length ? [id.slice(0, at), id.slice(at + 2)] : null;
};

/** Does the classification label let this reader see it? The part of a content reader's answer that is about a person. */
async function labelAdmits({ storage, config }: Deps, who: Reader, target: ContentLabelTarget): Promise<boolean> {
    const policy = (await activePolicies({ storage, config }, [target.scope])).get(target.scope);
    if (!policy) return true;
    const labels = await effectiveLabels(storage, policy, [target]);
    const label = labelById(policy, labels.get(targetId(target))?.label) ?? labelById(policy, policy.defaultLabel);
    if (!label) return true;
    if (!(await audienceCheck(storage, { owner: who.ghii, ownerName: who.owner })(label.audience, target.scope))) return false;
    const organism = label.mayLeaveOrganism ? null : scopeOrganism(target.scope);
    return !organism || (await storage.getMembership(organism, who.owner))?.status === 'active';
}

/** An organism's record is read by who reads its workspace, or the organism's own pages for a record outside one. */
async function readsPlaceRecord({ storage, config }: Deps, who: Reader, key: string): Promise<boolean> {
    const at = /^organism\.([^.]+)\.(?:w\.([^.]+)\.)?/.exec(key);
    const organism = at ? await storage.getOrganism(at[1]!) : null;
    if (!at || !organism) return false;
    if (at[2]) return canReadWorkspaceRecords(storage, config, organism, who.auth.sub, who.owner, who.gaii, at[2]);
    const manRec = await readOrganismMetaCopy(storage, organism.id, 'meta.manifest');
    return (await decideWorkspaceRead(storage, config, organism, who.auth.sub, who.owner, who.gaii, null, { manRec })).canRead;
}

/** A key or a file of an app's own space, by the space's own gate. An operator's reading for moderation is not the reporter's own. */
async function readsAppSpace(deps: Deps, who: Reader, ownerGaii: string, kind: 'keys' | 'files', key: string): Promise<boolean> {
    const space = parseAppSpaceOwner(ownerGaii);
    const prefix = kind === 'keys' ? SPACE_KEY_PREFIX : SPACE_FILE_PREFIX;
    if (!space || !key.startsWith(prefix)) return false;
    const caller = callerFromAuth(who.auth, deps.config.nodeId, deps.storage);
    const read = await decideAppSpace(deps, { caller, ...space, act: 'read', part: { kind, path: key.slice(prefix.length) } });
    return read.ok && !read.operatorRead;
}

/** A file of a data package is read on the package's audience, or on a contract that covers the version. */
async function readsPackageFile(deps: Deps, who: Reader, ownerGaii: string, key: string): Promise<boolean> {
    return (await packageFileVerdict(deps.storage, ownerGaii, key, who.auth, deps.config.nodeId)).kind === 'open'
        || !!(await contractReadOfFile(deps, who.auth, ownerGaii, key))?.ok;
}

const readsMemory: Gate = async (deps, who, id) => {
    const at = split(id);
    const rec = at ? await deps.storage.getMemory(at[0], at[1]) : null;
    if (!rec) return false;
    const opened = (await authorizeRead(deps.storage, deps.config, {
        ownerGaii: rec.ownerGaii, accessorGaii: who.gaii, resourceKey: rec.key, visibility: rec.visibility, groupId: rec.groupId, workspaceRef: rec.workspaceRef,
        accessorSub: who.auth.sub, accessorOwner: who.owner, action: 'read', noAudit: true,
    })).allowed || await readsPlaceRecord(deps, who, rec.key) || await readsAppSpace(deps, who, rec.ownerGaii, 'keys', rec.key);
    return opened && labelAdmits(deps, who, memoryTarget(rec.ownerGaii, rec.key));
};

/** The gate of each kind. A `link` is no content of this node, and a message is settled where it is reported (moderation/flags.ts). */
const GATES: Partial<Record<TargetType, Gate>> = {
    memory: readsMemory,
    async file(deps, who, id) {
        const at = split(id);
        const file = at ? await deps.storage.getStorageFile(at[0], at[1]) : null;
        if (!file) return false;
        const opened = (await authorizeRead(deps.storage, deps.config, {
            ownerGaii: file.ownerGaii, accessorGaii: who.gaii, resourceKey: `storage:${file.key}`, visibility: file.visibility, groupId: file.groupId,
            workspaceRef: file.workspaceRef, accessorSub: who.auth.sub, accessorOwner: who.owner, action: 'read', noAudit: true,
        })).allowed || await readsPackageFile(deps, who, file.ownerGaii, file.key) || await readsAppSpace(deps, who, file.ownerGaii, 'files', file.key);
        return opened && labelAdmits(deps, who, fileTarget(file.ownerGaii, file.key, file.workspaceRef));
    },
    async app({ storage, config }, who, id) {
        const slash = id.indexOf('/');
        const app = slash > 0 ? await storage.getAppByOwnerName(id.slice(0, slash), id.slice(slash + 1)) : null;
        if (!app) return false;
        if (isSameAccount(who.owner, app.ownerName)) return true;
        if (await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal: who.gaii })) return true;
        if (app.parked && !app.community) return false;
        const admitted = app.operatorHidden ? await mayOpenApp(storage, config, app, who.auth)
            : (await gatesRefusal(storage, config, app, app, accountAppReader(who.auth, who.owner), '')) === null;
        if (!admitted || app.accessCode) return false;
        return !appIsPaced(config, app.manifest) || hasLicenseUnderAnyName(storage, who.ghii, app.ownerGaii, app.filename);
    },
    async board_post({ storage }, who, id) {
        const at = split(id);
        const postId = at ? at[1] : id;
        for (const board of at ? [await storage.getBoard(at[0])] : await storage.listBoards()) {
            if (!board || !(await storage.getPost(board.id, postId))) continue;
            return await boardVisibleToCaller(storage, board, { gaii: who.gaii, auth: who.auth })
                || (await checkConsentForRead(storage, `board:${board.id}`, board.ownerGaii, who.gaii, board.visibility)).allowed;
        }
        return false;
    },
    async skill({ storage, config }, who, id) {
        const at = split(id);
        const owner = at ? localAccountName(at[0]) : null;
        const rec = at ? await storage.getMemory(`${owner}@${config.nodeId}`, manifestKey(at[1])) : null;
        return !!rec && mayReadSkill(storage, { value: rec.value, visibility: rec.visibility }, 'user', owner, { ownerName: who.owner, sub: who.auth.sub, auth: who.auth });
    },
    async data_package({ storage, config }, who, id) {
        const at = split(id);
        const pkg = at ? await trustedPackageOf(storage, config.nodeId, at[0], at[1]) : null;
        return !!at && !!pkg && (await datapackageReadable(storage, at[0], pkg.trusted.visibility, who.auth)
            || !!(await contractReadOf({ storage, config }, who.auth, { owner: localAccountName(at[0]), name: at[1] }))?.ok);
    },
    async knowledge(deps, who, id) {
        const at = split(id);
        const key = `packages/${at ? at[1] : id}/manifest`;
        const rec = at ? await deps.storage.getMemory(at[0], key) : await findPackageCopy(deps.storage, deps.config.nodeId, key);
        if (!rec) return false;
        return await knowledgeAudienceAllows(deps.storage, packageAudienceOf(rec.value), who.auth, localAccountName(rec.ownerGaii))
            || readsMemory(deps, who, `${rec.ownerGaii}::${key}`);
    },
    async portfolio({ storage, config }, who, id) {
        const owner = localAccountName(id);
        if (isSameAccount(who.owner, owner)) return true;
        const settings = await portfolioConfigInForce(storage, await portfolioReadGaiis(storage, owner, config.nodeId));
        return !!settings?.enabled && mayOpenPage(storage, config, settings.access, who.auth);
    },
    async agent({ storage, config }, who, id) {
        const agent = await storage.getAgent(id);
        return !!agent && !(await agentHiddenFrom(storage, config, agent, { principal: who.gaii }));
    },
    async action({ storage }, who, id) {
        const at = split(id);
        const action = at ? await storage.getAction(at[1], at[0]) : null;
        return !!action && seesAction({ anonymous: false, kind: 'owner', inPerson: true, principal: who.gaii }, action);
    },
    // An extension's own page, with its name and what it does, is served to every caller.
    extension: async ({ storage }, _who, id) => (await storage.getExtension(id)) !== null,
    async cortex({ storage, config }, who, id) {
        const ext = await storage.getCortexExtension(id);
        return !!ext && canSeeCortex({ ownerName: who.owner, isOperator: false }, ext, config.nodeId);
    },
    organism: async ({ storage }, who, id) => (await organismShownTo(storage, id, { owner: who.owner })).ok,
    async ai_provenance({ storage, config }, who, id) {
        const rec = await storage.getAiProvenance(id);
        return !!rec && (rec.ownerGhii === who.ghii || (await publiclyResolvableWithShares(storage, config, [id])).has(id));
    },
    account: async ({ storage }, _who, id) => (await storage.getGHIIByOwner(localAccountName(id))) !== null,
};

/** The readers behind a reporter: the person, and the agent or app when one sent it. None: nobody with an account here. */
function readersBehind({ storage, config: { nodeId } }: Deps, flaggedBy: string): Reader[] {
    if (isVisitorReport({ flaggedBy })) return [];
    const account = reporterAccount(flaggedBy, nodeId);
    const owner = localAccountOf(account);
    if (!owner || owner === NODE_REPORTER || owner === ANONYMOUS_ACCOUNT) return [];
    const ghii = `${owner}@${nodeId}`;
    const person: Reader = { owner, ghii, gaii: ghii, auth: { sub: owner, owner, roles: ['owner'], scopes: [] } };
    return flaggedBy === owner || flaggedBy === ghii ? [person]
        : [person, { owner, ghii, gaii: flaggedBy, auth: agentSessionCaller(flaggedBy, owner, [], nodeId, storage).auth }];
}

/** Can the account behind `flaggedBy` read this target now? */
export async function reporterCouldRead(deps: Deps, target: Target, flaggedBy: string): Promise<boolean> {
    const readers = readersBehind(deps, flaggedBy);
    if (target.type === 'message') {
        const at = split(target.id);
        const held = at && readers[0] ? await deps.storage.getDirectMessage(at[1], readers[0].ghii) : null;
        return !!held && held.senderGhii === at![0] && held.senderGhii !== held.ownerGhii;
    }
    for (const who of readers) {
        if (await GATES[target.type]?.(deps, who, target.id)) return true;
    }
    return false;
}
