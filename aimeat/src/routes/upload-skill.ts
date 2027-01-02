/**
 * @file src/routes/upload-skill.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The presigned upload handler for utype 'skill': a skill-directory ZIP, unpacked
 *   through the hardened safeUnzip (traversal, symlink and bomb guards plus the skill-layout
 *   allowlist) and published into the skills registry. Moved out of routes/upload.ts
 *   (max-file-lines), which dispatches to it.
 * @structure SKILL_ZIP_LIMITS · handleSkillUpload(res, config, storage, sub, meta, data)
 * @usage await handleSkillUpload(res, config, storage, verified.sub, verified.meta, data);
 * @version-history
 *   2027-01-02 — Every answer is the response envelope, with the earlier fields beside it
 *     (upload/answer.ts; Core 2027-01, HTTP-01).
 *   2026-12-30 — The publish gate's answer the address carries is asked before the agent's record
 *     (uploadDoorGate): the session that asked for the address can hold less than the record.
 *   2026-12-27 — A skill the holder's storage limit does not take answers 413 QUOTA_EXCEEDED (security
 *     review portion 72, item 10).
 *   2026-12-17 — A new skill bound to an app opened only to signed-in people or to one organism takes
 *     that audience's level (boundSkillLevel), as the inline publish does (decision d of portion 23).
 *   2026-12-14 — A token minted for an owner name carries the publish gate's answer (`publish_ask`), and
 *     the upload asks with it: an app grant's address made a skill public that the inline publish
 *     holds for the owner's approval.
 *   2026-11-21 — A new user skill bound to an app with no visibility named is public (boundSkillLevel),
 *     and the answer says so in visibility_default.
 *   v1.5.0 — 2026-10-26 — Agent Skills standard: the ZIP may hold any file whose path stays inside the
 *     skill folder (LICENSE.txt, forms.md, templates/ …), a binary file is stored as its bytes
 *     (skill-files.ts), and the answer's skill names the standard's rules SKILL.md breaks.
 *   v1.4.0 — 2026-10-18 — On a node that shows its content to signed-in accounts only, a user skill
 *     asked as public is stored at 'members' with the warning PUBLIC_IS_SIGNED_IN_HERE (plan V1.6).
 *   v1.3.0 — 2026-10-18 — A user skill made public asks the publish gate with the uploader's grant:
 *     on an ask it keeps its level and the answer is 202 with `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   v1.2.0 — 2026-10-17 — The token's visibility may be `organism:<id>` (plan doc-mvcn6c7e4e5q, V3.9);
 *     a SkillAccessError from the publish (a workspace or an organisation the uploader is not in) is
 *     answered with its status instead of a 500.
 *   v1.1.0 — 2026-10-08 — The token's `ai_provenance` / `ai_provenance_id` are recorded against
 *     SKILL.md (services/skill-provenance.ts); a malformed block is 422, a declaration the uploader
 *     may not make is 403 SCOPE_DENIED before anything is stored (aiprov E12).
 *   v1.0.0 — 2026-10-08 — Moved from routes/upload.ts (max-file-lines); the handler dates from
 *     2026-07-05 (upload.ts v1.2.0).
 */
import type { Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { safeUnzip, ZipSecurityError } from '../services/compression/safe-zip.js';
import { isAllowedSkillPath } from '../services/skill/md.js';
import { SkillValidationError } from '../services/skill-record/errors.js';
import { publishSkill, SkillAccessError, type SkillScope } from '../services/skills.js';
import { parseSkillVisibility } from '../services/skill/audience.js';
import { ProvenanceScopeError } from '../services/ai-provenance/provenance.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import { localAccountName } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';
import { emitResourceListChanged } from '../services/resource-events.js';
import { skillPublishAsk, fileSkillAsk, closedSkillLevel, boundSkillLevel, type SkillGate } from '../services/skill/publish-gate.js';
import { publishAskFromMeta } from '../services/app/publish-gate.js';
import { closedNodeWarnings } from '../services/closed-node-level.js';
import { uploadDoorGate } from '../services/publish-requests/upload-gate.js';
import { uploadDone, uploadRefused } from './upload/answer.js';

/** Skill-directory ZIP layout: SKILL.md and any other file of the skill folder whose path stays inside it
 *  (isAllowedSkillPath), optionally inside ONE wrapping dir. A file that is not text is kept as its bytes. */
const SKILL_ZIP_LIMITS = {
    maxFiles: 200,
    maxFileBytes: 5 * 1024 * 1024,     // 5 MB per entry
    maxTotalBytes: 20 * 1024 * 1024,   // 20 MB total decompressed
    maxRatio: 50,
    allowName: (name: string) => {
        const parts = name.split('/');
        const rel = parts.length > 1 ? parts.slice(1).join('/') : name;
        return isAllowedSkillPath(name) || isAllowedSkillPath(rel);
    },
};

export async function handleSkillUpload(
    res: Response, config: AimeatConfig, storage: Storage,
    sub: string, meta: Record<string, unknown>, data: Buffer,
): Promise<void> {
    const ownerName = localAccountName(sub);
    const metaScope = meta.scope as SkillScope;
    const scope: SkillScope = metaScope === 'node' ? 'node' : metaScope === 'workspace' ? 'workspace' : 'user';
    // The token's visibility was checked by the tool that signed it; read it in its stored form.
    const visibility = parseSkillVisibility(meta.visibility) ?? undefined;

    let entries: Map<string, Buffer>;
    try {
        entries = await safeUnzip(data, SKILL_ZIP_LIMITS);
    } catch (err) {
        if (err instanceof ZipSecurityError) {
            logger.warn('Skill upload ZIP rejected', { code: err.code, entry: err.entry, by: sub });
            uploadRefused(res, config.nodeId, 422, 'ZIP_REJECTED', err.message, { details: { reason: err.code }, flat: { code: err.code } });
            return;
        }
        throw err;
    }

    // The Finder's own entries (__MACOSX/ resource forks, .DS_Store) are not files of the skill, and
    // an archive made on a Mac carries them; with every path allowed they would be stored as files.
    for (const name of [...entries.keys()]) {
        if (name.startsWith('__MACOSX/') || name === '.DS_Store' || name.endsWith('/.DS_Store')) entries.delete(name);
    }

    // Strip a single wrapping directory when every entry shares it (skill-name/SKILL.md ...).
    const names = [...entries.keys()];
    let wrapper: string | undefined;
    const firstSlash = names[0]?.indexOf('/') ?? -1;
    if (firstSlash > 0) {
        const candidate = names[0].slice(0, firstSlash);
        if (names.every(n => n.startsWith(`${candidate}/`))) wrapper = candidate;
    }
    const files = new Map<string, string | Buffer>();
    for (const [name, content] of entries) {
        files.set(wrapper ? name.slice(wrapper.length + 1) : name, content);
    }

    // How SKILL.md was written, carried in the signed token from the tool call that asked for the
    // URL; recorded as POST /v1/skills records it (aiprov E12).
    const declaration = parseDeclaredProvenanceInput(meta.ai_provenance);
    if (!declaration.ok) {
        const { violations } = declaration;
        uploadRefused(res, config.nodeId, 422, 'INVALID_INPUT', 'The ai_provenance block does not parse.', { details: { violations }, flat: { violations } });
        return;
    }

    // Making a user skill public asks the node's publish gate, as POST /v1/skills does (plan
    // doc-mvcn6c7e4e5q, V4). The answer the mint carried is asked first: it knew the session (an
    // agent's session can hold less than its record) and the app (services/publish-requests/upload-gate.ts).
    const gate: SkillGate | undefined = await uploadDoorGate(storage, config.nodeId, sub, publishAskFromMeta(meta.publish_ask));
    // Before it, a closed node keeps a user skill asked as public at 'members' (plan V1.6).
    const skillMd = files.get('SKILL.md');
    // A new skill bound to an app, with no visibility named, asks for 'public' (the app's guide), or for
    // the app's own audience when the app is open only to signed-in people or one organism.
    const bound = await boundSkillLevel({ storage, config }, gate, scope, visibility, ownerName, skillMd === undefined ? undefined : String(skillMd), { ownerName, sub });
    const closed = await closedSkillLevel({ storage, config }, scope, bound.visibility, ownerName, { skillMd: skillMd === undefined ? undefined : String(skillMd) });
    const ask = skillPublishAsk({ storage, config }, gate, scope, closed.visibility);
    if (ask?.kind === 'refused') {
        uploadRefused(res, config.nodeId, ask.status, ask.code, ask.message);
        return;
    }

    try {
        const summary = await publishSkill(storage, config, {
            scope,
            owner: ownerName,
            publisher: sub,
            files,
            visibility: ask ? undefined : closed.visibility,
            expectedName: wrapper,
            ...(scope === 'workspace' ? {
                organismId: meta.organism as string,
                workspaceId: meta.ws as string,
                accessor: { ownerName, sub, gaii: sub },
            } : {}),
            provenance: {
                principal: sub,
                ...(declaration.declared ? { declared: declaration.declared } : {}),
                ...(typeof meta.ai_provenance_id === 'string' && meta.ai_provenance_id ? { declaredId: meta.ai_provenance_id } : {}),
            },
        });
        logger.info(`Skill published via upload: ${summary.ref} v${summary.version}`, { by: sub });
        emitResourceListChanged(sub);
        const asked = ask && gate ? await fileSkillAsk({ storage, config }, gate, ask, summary) : {};
        uploadDone(res, config.nodeId, asked.publishRequest ? 202 : 200, {
            type: 'skill', skill: summary, ai_provenance_id: summary.aiProvenanceId ?? null,
            ...(bound.note && summary.visibility === bound.visibility ? { visibility_default: bound.note } : {}),
            ...(asked.publishRequest ? { publish_request: asked.publishRequest } : {}),
            ...(asked.warnings ? { warnings: asked.warnings } : closedNodeWarnings(closed.warning)),
        });
    } catch (err) {
        // The holder's storage limit, as POST /v1/skills answers it.
        if (err instanceof SkillValidationError && err.code === 'QUOTA_EXCEEDED') {
            uploadRefused(res, config.nodeId, 413, 'QUOTA_EXCEEDED', err.message);
            return;
        }
        if (err instanceof SkillValidationError) {
            uploadRefused(res, config.nodeId, 422, 'SKILL_INVALID', err.message, { details: { reason: err.code }, flat: { code: err.code } });
            return;
        }
        if (err instanceof ProvenanceScopeError) {
            uploadRefused(res, config.nodeId, 403, err.code, err.message);
            return;
        }
        // A workspace the uploader is not in (403), or an organisation level they may not name (400).
        if (err instanceof SkillAccessError) {
            const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'FORBIDDEN' ? 403 : 400;
            uploadRefused(res, config.nodeId, status, err.code, err.message);
            return;
        }
        throw err;
    }
}
