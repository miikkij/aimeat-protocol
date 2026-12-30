/**
 * @file skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for the skills registry (dedicated system — NOT knowledge packages).
 *   Five tools: publish (inline SKILL.md or presigned skill-dir ZIP upload), list (library /
 *   linked / mine views — the "which scopes am I working with, what can I load" surface), get
 *   (resolve one skill with bodies), link / unlink (attach a skill ref to a same-owner agent).
 *   All storage access + access control delegates to services/skills.ts (resolveSkillRef is
 *   the single choke point).
 * @structure
 *   - registerSkillsTools() — registers the 5 aimeat_skill_* tools on an McpServer instance
 * @usage
 *   import { registerSkillsTools } from './skills.js';
 *   registerSkillsTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
 * @version-history
 *   2026-12-30 — The upload address of aimeat_skill_publish carries the publish gate's answer for the session.
 *   2026-12-30 — aimeat_skill_get records which skill it loaded (services/skill/load-usage.ts).
 *   2026-12-29 — aimeat_skill_delete says who asks in every scope, so the owner is told when the agent deletes a
 *     skill it may not read.
 *   2026-12-27 — aimeat_skill_publish answers QUOTA_EXCEEDED for a skill the holder's storage limit does
 *     not take (security review portion 72, item 10).
 *   2026-12-25 — aimeat_skill_list view=linked refuses the shared anonymous principal with AUTH_REQUIRED,
 *     as GET /v1/agents/:name/skills/links refuses it.
 *   2026-12-17 — aimeat_skill_publish: a new skill bound to an app opened only to signed-in people or
 *     to one organism takes that audience's level (boundSkillLevel), and visibility_default says so
 *     (decision d of security review portion 23).
 *   2026-12-16 — aimeat_skill_list with `binding` asks the bound app's own gates first, as GET
 *     /v1/skills?binding= does: an app opened to one organism lists its skills to the readers it admits,
 *     and answers anyone else the empty list (security review portion 23).
 *   2026-12-16 — aimeat_skill_link and aimeat_skill_unlink refuse the shared anonymous principal with
 *     AUTH_REQUIRED, as POST and DELETE /v1/agents/:name/skills do: one visitor's link was read by every
 *     other anonymous visitor (security review portion 16, F-24dce49ac7).
 *   2026-12-15 — aimeat_skill_get carries the last caught error on its failure (withCaughtError), so a
 *     storage failure in the read answers INTERNAL_ERROR instead of the driver's text (security review
 *     M15, open item u005).
 *   2026-12-14 — aimeat_skill_publish without skill_md mints its upload address in
 *     services/upload/skill-upload-mint.ts, which POST /v1/skills (mode presigned) calls too.
 *   2026-11-29 — The accessor moved to mcp/skill-accessor.ts unchanged, so the MCP Skills extension
 *     (mcp/skills-extension.ts) decides access on the same code (wish-skills-over-mcp-noden-skillit-mcp-n-skills-laajennuksena).
 *   2026-11-21 — aimeat_skill_publish: a new user skill bound to an app with no visibility named is
 *     public (boundSkillLevel), and the answer says so in visibility_default; the ZIP upload too.
 *   2026-11-12 — aimeat_skill_delete: DELETE /v1/skills/:name had no tool, so an AI could publish a
 *     skill and hide it and never remove it (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a).
 *   2026-11-01 — aimeat_skill_list and aimeat_skill_get read the shared anonymous principal as a reader
 *     with no account, as GET /v1/skills and GET /v1/skills/:name do: no skill at 'members' is listed
 *     or returned to it, and an unscoped name is looked up in the node library only
 *     (secaudit2026oct31w2 round 11).
 *   2026-10-26 — Agent Skills standard (wish-agent-skills-standardin-t-ysi-tuki-skill-rekisteriss):
 *     aimeat_skill_publish takes a file as { content, encoding: "base64" } and `keep_files`, as POST
 *     /v1/skills does; aimeat_skill_get takes `body_only` and `path` and answers FILE_NOT_FOUND for a
 *     file the skill does not hold, as GET /v1/skills/:name does.
 *   2026-10-24 — aimeat_skill_publish (inline and upload) and aimeat_skill_update refuse the shared
 *     anonymous principal with AUTH_REQUIRED, as POST and PATCH /v1/skills do (secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — On a node that shows its content to signed-in accounts only, aimeat_skill_publish and
 *     aimeat_skill_update store a user skill asked as public at 'members', with `warnings`
 *     PUBLIC_IS_SIGNED_IN_HERE in the answer (closedSkillLevel, plan V1.6).
 *   2026-10-18 — aimeat_skill_publish and aimeat_skill_update ask the publish gate for a user skill
 *     made public, with the session's caller (services/skill-publish-gate.ts), and render
 *     `publish_request` (plan doc-mvcn6c7e4e5q, V4). The register function takes the caller.
 *   2026-10-17 — aimeat_skill_publish and aimeat_skill_update take `organism:<id>` for a user skill,
 *     refused unless the agent's owner is in that organism (plan doc-mvcn6c7e4e5q, V3.9); the publish
 *     hands the accessor to the service for every scope.
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-08 — aimeat_skill_publish takes ai_provenance and ai_provenance_id, inline and in the ZIP
 *     upload's token, and answers with the record SKILL.md carries (aiprov E12).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   2026-10-06 — skill_list, skill_link and skill_unlink take the catalog's schema too.
 *   v1.4.0 -- 2026-10-06 -- aimeat_skill_list view=linked asks memory:read, as its route does (secaudit
 *     2026-10 follow-up, A4).
 *   v1.3.0 -- 2026-09-29 -- TARGET-082 V4: the skill accessor carries the agent's ContentReader
 *     (readerForAgent), so the registry filters user and workspace skills through it.
 *   v1.2.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.2.0 -- 2026-09-24 -- SECURITY (audit A8-1): node-scope publishing and visibility, which put a
 *     skill into every member's library, ask the operator question of the agent through
 *     services/operator-principal.ts, so they take operator:admin. It was read off the owner record,
 *     so every agent of an operator holding memory:write carried it.
 *   v1.1.0 -- 2026-09-03 -- aimeat_skill_update: visibility without a republish, the same door as
 *     PATCH /v1/skills/:name.
 *   v1.0.0 -- 2026-07-05 -- Initial: Phase 2a registry tools (node + user scopes).
 */
import { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { parseGAII, localAccountName } from '../utils/gaii.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/operator/principal.js';
import { mcpSkillAccessor } from './skill-accessor.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { emitChange } from '../services/event-bus.js';
import { mintSkillUpload } from '../services/upload/skill-upload-mint.js';
import {
  publishSkill, listSkills, listSkillLibrary, resolveSkillRef, setSkillVisibility, deleteSkill,
  listSkillsByBinding, SkillAccessError, type SkillAccessor, type SkillScope,
} from '../services/skills.js';
import { readSkillFileInput } from '../services/skill/files.js';
import { SkillValidationError } from '../services/skill-record/errors.js';
import { getAgentSkillLinks, linkSkillToAgent, unlinkSkillFromAgent } from '../services/skill/agent-links.js';
import { holdsInstructions, recordSkillLoad } from '../services/skill/load-usage.js';
import type { SkillVisibility } from '../services/skill/audience.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { toolError } from './tool-error.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import type { PublishGateInput } from '../services/publish-requests/door.js';
import { publishAskOf } from '../services/publish-requests/ask.js';
import { skillPublishAsk, userSkillState, fileSkillAsk, closedSkillLevel, boundSkillLevel } from '../services/skill/publish-gate.js';
import { closedNodeWarnings } from '../services/closed-node-level.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';
import { boundAppRefusal, callerAppReader } from '../services/app-access/read-gate.js';

export function registerSkillsTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    /** This session's granted scopes: the node-scope operator question is asked of them. */
    scopes: readonly string[] = [],
    /** The session's caller (services/caller-context.ts): the publish gate asks about it. */
    caller?: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();
    const parsed = parseGAII(agentGaii);
    const ownerName = parsed ? localAccountName(agentGaii) : null;
    // The shared anonymous principal publishes no skill and changes no skill's audience, as POST and
    // PATCH /v1/skills refuse it (routes/skills.ts accessorOf): a members or public skill is read and
    // linked by other people.
    const refusesAnonymous = isAnonymousPrincipal({ sub: agentGaii });
    /** The publish gate's caller: the session's, or one built from this session's facts. */
    const publishGate = (): PublishGateInput => ({
        caller: caller ? caller() : agentSessionCaller(agentGaii, ownerName ?? '', scopes, config.nodeId, storage),
    });

    // Who reads: the same accessor the MCP Skills extension uses (mcp/skill-accessor.ts).
    const accessor: () => Promise<SkillAccessor> = mcpSkillAccessor(storage, config, agentGaii, scopes, caller);

    const err = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
    const ok = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });

    // ── aimeat_skill_publish ──
    mcp.registerTool(
        'aimeat_skill_publish',
        {
            description: descriptionFor('aimeat_skill_publish'),
            inputSchema: zodShapeFor('aimeat_skill_publish'),
            annotations: annotationsFor('aimeat_skill_publish'),
        },
        async ({ skill_md, files, keep_files, scope, visibility, organism_id, workspace_id, ai_provenance, ai_provenance_id }) => {
            if (!ownerName) return err('Could not resolve the calling agent\'s owner');
            if (refusesAnonymous) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const acc = await accessor();
            const targetScope: SkillScope = scope === 'node' ? 'node' : scope === 'workspace' ? 'workspace' : 'user';
            if (targetScope === 'node' && !acc.isOperator) {
                return err(`Node-scope skills are operator-managed. ${OPERATOR_AGENT_REFUSAL}`);
            }
            if (targetScope === 'workspace' && (!organism_id || !workspace_id)) {
                return err('Workspace scope requires organism_id and workspace_id');
            }

            // Upload mode: no inline content -> presigned URL for a skill-dir ZIP.
            // The same address POST /v1/skills mints with mode "presigned" (services/upload/skill-upload-mint.ts).
            if (!skill_md) {
                return ok(await mintSkillUpload(config, {
                    sub: agentGaii, scope: targetScope, visibility,
                    // The gate's answer for this session travels in the token, as POST /v1/skills carries it.
                    publishAsk: publishAskOf({ storage, config }, publishGate().caller, undefined, { quiet: true }),
                    organism: organism_id, ws: workspace_id, ai_provenance, ai_provenance_id,
                }));
            }

            // Making a user skill public asks the node's publish gate, as POST /v1/skills does.
            const gate = publishGate();
            // A new skill bound to an app, with no visibility named, asks for 'public' (the app's guide), or
            // for the app's own audience when the app is open only to signed-in people or one organism.
            const bound = await boundSkillLevel({ storage, config }, gate, targetScope, visibility, ownerName, skill_md, acc);
            // Before it, a closed node keeps a user skill asked as public at 'members' (plan V1.6).
            const closed = await closedSkillLevel({ storage, config }, targetScope, bound.visibility, ownerName, { skillMd: skill_md });
            const ask = skillPublishAsk({ storage, config }, gate, targetScope, closed.visibility);
            if (ask?.kind === 'refused') return toolError(ask.code, ask.message);

            try {
                const fileMap = new Map<string, string | Buffer>([['SKILL.md', skill_md]]);
                // A file's text, or { content, encoding: "base64" } for its bytes (skill-files.ts).
                for (const [path, content] of Object.entries(files ?? {})) fileMap.set(path, readSkillFileInput(path, content));
                const summary = await publishSkill(storage, config, {
                    scope: targetScope,
                    owner: ownerName,
                    publisher: agentGaii,
                    files: fileMap,
                    keepFiles: keep_files === true,
                    writer: gate.caller.auth,
                    visibility: ask ? undefined : closed.visibility as SkillVisibility | undefined,
                    // The accessor is the membership gate of a workspace and of an organisation level.
                    accessor: acc,
                    ...(targetScope === 'workspace' ? { organismId: organism_id, workspaceId: workspace_id } : {}),
                    // How SKILL.md was written, recorded as on POST /v1/skills (aiprov E12).
                    provenance: {
                        principal: agentGaii, scopes,
                        ...(ai_provenance ? { declared: toDeclaredProvenance(ai_provenance) } : {}),
                        ...(ai_provenance_id ? { declaredId: ai_provenance_id } : {}),
                    },
                });
                // routes/skills.ts emits this on publish, link and unlink. A skill is an agent's
                // operating guide, so the owner's skills view showing the old set is the wrong
                // answer to "what does this agent know how to do".
                emitChange('skills');
                emitResourceListChanged(agentGaii);
                const asked = ask ? await fileSkillAsk({ storage, config }, gate, ask, summary) : {};
                return ok({
                    published: true, skill: summary, ...(await writeProvenanceEcho(storage, config, summary.aiProvenanceId)),
                    ...(bound.note && summary.visibility === bound.visibility ? { visibility_default: bound.note } : {}),
                    ...(asked.publishRequest ? { publish_request: asked.publishRequest } : {}),
                    ...(asked.warnings ? { warnings: asked.warnings } : closedNodeWarnings(closed.warning)),
                });
            } catch (e) {
                if (e instanceof SkillValidationError && e.code === 'QUOTA_EXCEEDED') return toolError(e.code, e.message);
                // A refused SKILL.md names its code (NOT_STANDARD, BAD_FILE_PATH, BAD_ENCODING …), as the REST answer does.
                const code = e instanceof SkillValidationError ? `${e.code}: ` : '';
                return withCaughtError(err(`Skill publish failed: ${code}${(e as Error).message}`), e);
            }
        },
    );

    // ── aimeat_skill_list ──
    mcp.registerTool(
        'aimeat_skill_list',
        {
            description: descriptionFor('aimeat_skill_list'),
            inputSchema: zodShapeFor('aimeat_skill_list'),
            annotations: annotationsFor('aimeat_skill_list'),
        },
        async ({ view, agent_name, organism_id, workspace_id, binding }) => {
            if (!ownerName) return err('Could not resolve the calling agent\'s owner');
            const acc = await accessor();
            if (binding) {
                // The app's own gates first, as GET /v1/skills?binding= asks them (read-gate.ts
                // boundAppRefusal): a caller they refuse gets the empty list a name with no app gets.
                const session = publishGate().caller;
                const refused = await boundAppRefusal(storage, config, binding, (owner, filename) => callerAppReader(storage, config, session, filename)(owner));
                if (refused) return ok({ binding, skills: [] });
                const skills = await listSkillsByBinding(storage, config, binding, acc);
                return ok({ binding, skills });
            }
            const mode = view ?? 'library';
            if (mode === 'linked') {
                // The word GET /v1/agents/:name/skills/links asks; the other views ask none, as their
                // route does (secaudit 2026-10 follow-up, A4).
                if (!scopeIsCovered(scopes, 'memory:read')) return toolError('SCOPE_DENIED', 'view=linked needs the memory:read permission, as GET /v1/agents/:name/skills/links does.');
                // The shared anonymous principal reads no agent's links, as that route refuses it.
                if (refusesAnonymous) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
                const agentName = agent_name ?? parsed!.agent;
                const links = await getAgentSkillLinks(storage, config, ownerName, agentName);
                return ok({ view: 'linked', agent: agentName, links });
            }
            if (mode === 'mine') {
                const skills = await listSkills(storage, config, 'user', acc, ownerName);
                return ok({ view: 'mine', skills });
            }
            if (mode === 'workspace') {
                if (!organism_id || !workspace_id) return err('view=workspace requires organism_id and workspace_id');
                const skills = await listSkills(storage, config, 'workspace', acc, undefined, { org: organism_id, ws: workspace_id });
                return ok({ view: 'workspace', organism_id, workspace_id, skills });
            }
            const library = await listSkillLibrary(storage, config, acc);
            return ok({ view: 'library', library });
        },
    );

    // ── aimeat_skill_get ──
    mcp.registerTool(
        'aimeat_skill_get',
        {
            description: descriptionFor('aimeat_skill_get'),
            inputSchema: zodShapeFor('aimeat_skill_get'),
            annotations: annotationsFor('aimeat_skill_get'),
        },
        async ({ ref, name, manifest_only, body_only, path }) => {
            const acc = await accessor();
            const candidates: string[] = [];
            if (ref) candidates.push(ref);
            else if (name) {
                // The caller's own registry first, which the shared anonymous principal does not have.
                if (acc.ownerName) candidates.push(`user:${acc.ownerName}/${name}`);
                candidates.push(`node:${name}`);
            } else {
                return err('Provide ref or name');
            }
            let lastError = 'Skill not found';
            let lastCaught: unknown;
            for (const candidate of candidates) {
                try {
                    const skill = await resolveSkillRef(storage, config, candidate, acc, { manifestOnly: manifest_only ?? false, bodyOnly: body_only ?? false, path });
                    if (holdsInstructions(skill.fileContents)) recordSkillLoad({ ref: skill.ref, principal: agentGaii, nodeId: config.nodeId });
                    return ok({ skill });
                } catch (e) {
                    lastError = (e as Error).message;
                    lastCaught = e;
                    // The skill was found and holds no such file, as GET /v1/skills/:name stops there too.
                    if (e instanceof SkillAccessError && e.code === 'FILE_NOT_FOUND') return toolError('FILE_NOT_FOUND', lastError);
                }
            }
            // A storage or programming error is a fault (mcp/tool-fault.ts), never the driver's text.
            return lastCaught === undefined ? err(lastError) : withCaughtError(err(lastError), lastCaught);
        },
    );

    // ── aimeat_skill_link ──
    mcp.registerTool(
        'aimeat_skill_link',
        {
            description: descriptionFor('aimeat_skill_link'),
            inputSchema: zodShapeFor('aimeat_skill_link'),
            annotations: annotationsFor('aimeat_skill_link'),
        },
        async ({ ref, agent_name }) => {
            if (!ownerName || !parsed) return err('Could not resolve the calling agent\'s owner');
            // The shared anonymous agent's links are read by every anonymous visitor, as POST
            // /v1/agents/:name/skills refuses it (routes/skills.ts).
            if (refusesAnonymous) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const agentName = agent_name ?? parsed.agent;
            const targetGaii = `${agentName}#${ownerName}@${config.nodeId}`;
            const target = await storage.getAgent(targetGaii);
            if (!target) return err(`No agent "${agentName}" under owner ${ownerName}`);
            try {
                const links = await linkSkillToAgent(storage, config, ownerName, agentName, ref, agentGaii, await accessor());
                emitChange('skills');
                emitResourceListChanged(agentGaii);
                return ok({ agent: agentName, links });
            } catch (e) {
                return withCaughtError(err(`Link failed: ${(e as Error).message}`), e);
            }
        },
    );

    // ── aimeat_skill_unlink ──
    mcp.registerTool(
        'aimeat_skill_unlink',
        {
            description: descriptionFor('aimeat_skill_unlink'),
            inputSchema: zodShapeFor('aimeat_skill_unlink'),
            annotations: annotationsFor('aimeat_skill_unlink'),
        },
        async ({ ref, agent_name }) => {
            if (!ownerName || !parsed) return err('Could not resolve the calling agent\'s owner');
            if (refusesAnonymous) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const agentName = agent_name ?? parsed.agent;
            const links = await unlinkSkillFromAgent(storage, config, ownerName, agentName, ref);
            emitChange('skills');
            emitResourceListChanged(agentGaii);
            return ok({ agent: agentName, links });
        },
    );

    // ── aimeat_skill_update: visibility without a republish (the same door as PATCH /v1/skills/:name) ──
    mcp.registerTool(
        'aimeat_skill_update',
        {
            description: descriptionFor('aimeat_skill_update'),
            inputSchema: zodShapeFor('aimeat_skill_update'),
            annotations: annotationsFor('aimeat_skill_update'),
        },
        async ({ name, visibility, scope }) => {
            if (!ownerName) return err('Could not resolve the calling agent\'s owner');
            if (refusesAnonymous) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const acc = await accessor();
            const targetScope = scope === 'node' ? 'node' : 'user';
            if (targetScope === 'node' && !acc.isOperator) {
                return err(`Node-scope skills are operator-managed. ${OPERATOR_AGENT_REFUSAL}`);
            }
            // Making a user skill public asks the node's publish gate, as PATCH /v1/skills/:name does.
            const gate = publishGate();
            const state = targetScope === 'user' ? await userSkillState({ storage, config }, ownerName, name) : null;
            // A closed node keeps a user skill asked as public at 'members' (plan V1.6), before the gate.
            const closed = state
                ? await closedSkillLevel({ storage, config }, targetScope, visibility, ownerName, { current: state.visibility })
                : { visibility, warning: null };
            const ask = state ? skillPublishAsk({ storage, config }, gate, targetScope, closed.visibility, state.visibility) : null;
            if (ask?.kind === 'refused') return toolError(ask.code, ask.message);
            if (ask && state) {
                const asked = await fileSkillAsk({ storage, config }, gate, ask, { owner: ownerName, name, ...state });
                return ok({
                    updated: false, skill: { name, owner: ownerName, scope: targetScope, version: state.version, visibility: state.visibility },
                    ...(asked.publishRequest ? { publish_request: asked.publishRequest } : {}),
                    ...(asked.warnings ? { warnings: asked.warnings } : {}),
                });
            }
            let summary;
            try {
                summary = await setSkillVisibility(storage, config, targetScope, name, closed.visibility as SkillVisibility, targetScope === 'user' ? ownerName : undefined, acc);
            } catch (e) {
                // An organisation level the agent's owner is not in, refused before any write.
                return withCaughtError(err(`Visibility change failed: ${(e as Error).message}`), e);
            }
            if (!summary) return err(`Skill not found: ${name}`);
            emitChange('skills');
            return ok({ updated: true, skill: summary, ...closedNodeWarnings(closed.warning) });
        },
    );

    // ── aimeat_skill_delete: the same implementation as DELETE /v1/skills/:name (deleteSkill) ──
    mcp.registerTool(
        'aimeat_skill_delete',
        {
            description: descriptionFor('aimeat_skill_delete'),
            inputSchema: zodShapeFor('aimeat_skill_delete'),
            annotations: annotationsFor('aimeat_skill_delete'),
        },
        async ({ name, scope, organism_id, workspace_id }) => {
            if (!ownerName) return toolError('UNAUTHORIZED', 'Could not resolve the calling agent\'s owner');
            if (refusesAnonymous) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const acc = await accessor();
            const targetScope: SkillScope = scope === 'node' ? 'node' : scope === 'workspace' ? 'workspace' : 'user';
            if (targetScope === 'node' && !acc.isOperator) {
                return toolError('FORBIDDEN', `Node-scope skills are operator-managed. ${OPERATOR_AGENT_REFUSAL}`);
            }
            if (targetScope === 'workspace' && (!organism_id || !workspace_id)) {
                return toolError('INVALID_INPUT', 'A workspace skill is named with organism_id and workspace_id beside its name.');
            }
            let deleted: boolean;
            try {
                // The owner comes from the session, never from the input: a user-scope skill under
                // another name is not this principal's to remove.
                deleted = await deleteSkill(storage, config, targetScope, name, {
                    owner: ownerName, accessor: acc,
                    ...(targetScope === 'workspace' ? { org: organism_id, ws: workspace_id } : {}),
                });
            } catch (e) {
                // A workspace the agent's owner may not write, refused before any record goes.
                if (e instanceof SkillAccessError) return withCaughtError(toolError(e.code, e.message), e);
                throw e;
            }
            if (!deleted) return toolError('NOT_FOUND', `Skill not found: ${name}`);
            emitChange('skills');
            return ok({ deleted: true, name, scope: targetScope });
        },
    );
}
