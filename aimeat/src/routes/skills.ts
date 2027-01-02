/**
 * @file skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST surface of the skills registry (dedicated system — NOT knowledge packages).
 *   Registry CRUD on /v1/skills (node + user scopes) and the agent attachment surface on
 *   /v1/agents/:name/skills — the read the crewaimeat connector consumes to materialize an
 *   agent's linked skills (SkillRefs resolved to manifest + file bodies). All access decisions
 *   delegate to services/skills.ts (resolveSkillRef is the single choke point).
 * @structure
 *   - GET    /v1/skills                — list: library (node + own user), or one scope
 *   - POST   /v1/skills                — publish/update a skill (inline SKILL.md + files)
 *   - GET    /v1/skills/:name          — resolve one skill (scope/owner via query)
 *   - DELETE /v1/skills/:name          — delete (own user skill; node scope = operator)
 *   - GET    /v1/agents/:name/skills   — an agent's linked skills, resolved (owner or self agent)
 *   - POST   /v1/agents/:name/skills   — link a skill to an agent (owner, or same-owner agent)
 *   - DELETE /v1/agents/:name/skills   — unlink (owner, or same-owner agent)
 * @usage
 *   import { skillsRouter } from '../routes/skills.js';
 *   app.use(skillsRouter(config, storage));
 * @version-history
 *   2027-01-02 -- GET /v1/skills?include=links reads the caller's own agents and gives them to the library.
 *   2027-01-02 -- GET /v1/skills/:name/zip names the skill's provenance record in the headers (Core 2027-01 PROV-12).
 *   2026-12-30 -- GET /v1/skills/:name and GET /v1/agents/:name/skills record which skills an agent or an app loaded
 *     (services/skill/load-usage.ts).
 *   2026-12-29 -- DELETE /v1/skills/:name says who asks in every scope, so the owner is told when an agent
 *     deletes a skill it may not read.
 *   2026-12-27 -- POST /v1/skills answers 413 QUOTA_EXCEEDED for a skill the holder's storage limit does
 *     not take (security review portion 72, item 10).
 *   2026-12-26 -- GET /v1/apps/:owner/:filename/skills with nothing to list names the app as the caller sent it, so
 *     it does not say that an app closed to them exists (consumer accounts phase 3).
 *   2026-12-26 -- GET and POST /v1/agents/:name/skills decide with the caller's own accessor (accessorOf),
 *     as the registry reads and the MCP tools do: they decided as the owner, so an agent that the organism
 *     does not admit read a linked workspace skill. POST answers 404 for an agent that does not exist, as
 *     aimeat_skill_link does (security review portion 62, CA1).
 *   2026-12-17 -- POST /v1/skills: a new skill bound to an app opened only to signed-in people or to
 *     one organism takes that audience's level (boundSkillLevel), and visibility_default says so
 *     (decision d of security review portion 23).
 *   2026-12-16 -- GET /v1/apps/:owner/:filename/skills and GET /v1/skills?binding= ask the app read's
 *     gates first (read-gate.ts boundAppRefusal): an app the operator hid, and an app opened to
 *     signed-in people or to one organism to a caller its audience does not admit, answer the empty
 *     list a name with no app answers, as the app listing leaves such an app out (security review
 *     portion 23).
 *   2026-12-14 -- POST /v1/skills with mode "presigned" answers an upload address for a skill directory
 *     ZIP, the one aimeat_skill_publish gives without skill_md (services/upload/skill-upload-mint.ts).
 *   2026-12-06 -- The skill zip is named through attachmentDisposition.
 *   2026-12-04 -- POST, PATCH and DELETE /v1/skills ask skills:write, which memory:write still covers
 *     (utils/scope-coverage.ts); attaching a skill to an agent stays memory:write.
 *   2026-11-21 — POST /v1/skills: a new user skill bound to an app with no visibility named asks for
 *     public (services/skill/publish-gate.ts boundSkillLevel), and the answer says so in visibility_default.
 *   2026-10-26 — Agent Skills standard (wish-agent-skills-standardin-t-ysi-tuki-skill-rekisteriss): POST
 *     /v1/skills takes a file as { content, encoding: "base64" } and `keep_files`, and its answer names
 *     the standard's rules SKILL.md breaks (`skill.standardIssues`); GET /v1/skills/:name takes
 *     `body_only` and `path` (404 FILE_NOT_FOUND for a file the skill does not hold); the ZIP writes a
 *     base64-stored file as its bytes.
 *   2026-10-22 — The skill ZIP answers 404 for a stored name that is not a skill name and leaves out a file
 *     path that would leave the {name}/ wrapper (secaudit2026oct22, skill-zip/entry-name-not-contained).
 *   2026-10-21 — The reader and isAnonymous ask isAnonymousPrincipal: the minted anonymous token read the
 *     skills kept for this node's members (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-18 — On a node that shows its content to signed-in accounts only, POST /v1/skills and PATCH
 *     /v1/skills/:name store a user skill asked as public at 'members' with the warning
 *     PUBLIC_IS_SIGNED_IN_HERE, before the publish gate (services/skill-publish-gate.ts closedSkillLevel, plan V1.6).
 *   2026-10-18 — POST /v1/skills and PATCH /v1/skills/:name ask the publish gate for a user skill made
 *     public: an agent without publish:public keeps the skill's level (`owner` when new) and the answer
 *     is 202 with `publish_request` (plan doc-mvcn6c7e4e5q, V4; services/skill-publish-gate.ts).
 *   2026-10-17 — POST /v1/skills and PATCH /v1/skills/:name take `organism:<id>` for a user skill:
 *     the active members of one organism read it (plan doc-mvcn6c7e4e5q, V3.9). Naming an organism the
 *     caller is not in is 400 NOT_ORGANISM_MEMBER before anything is written; the accessor carries the
 *     session's auth for services/audience.ts.
 *   2026-10-17 — SECURITY: a session from another node reads skills as an anonymous caller does, so a
 *     'members' skill is this node's accounts only (plan doc-mvcn6c7e4e5q, V0.6).
 *   2026-10-16 — GET /v1/agents/:name/skills asks memory:read (requireScopeUnlessSelf: an agent's own record excepted), as GET /v1/skills does for the same data (QA audit P3-03).
 *   v1.8.0 -- 2026-10-12 -- requireRestScope (auth/rest-scope-gate.ts): memory:read on GET /v1/skills. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.7.0 -- 2026-10-09 -- GET /v1/skills/:name and its /zip answer a caller who is not signed in, with
 *     public skills only (Jouni's decision of 2026-10-09: a public skill is readable without sign-in).
 *   v1.6.0 -- 2026-10-09 -- GET /v1/apps/:owner/:filename/skills answers a caller who is not signed in
 *     (public skills only), as the app's agent surfaces already advertised; it answered 401 before.
 *   v1.5.0 -- 2026-10-08 -- POST /v1/skills takes `ai_provenance` and `ai_provenance_id`, records how
 *     SKILL.md was written (the node's stamp for an agent publisher) and answers `ai_provenance_id`;
 *     a declaration the publisher may not make is 403 SCOPE_DENIED before anything is stored (aiprov E12).
 *   v1.4.0 -- 2026-10-05 -- Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.3.0 -- 2026-09-29 -- TARGET-082 V4: the skill accessor carries the caller's ContentReader, so
 *     the registry filters user and workspace skills through it; GET /v1/agents/:name/skills passes
 *     one too.
 *   v1.2.1 -- 2026-09-26 -- The app owner in the app-bound skills read comes from localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local
 *     namesake (secaudit 2026-09, F-1).
 *   v1.2.0 -- 2026-09-03 -- PATCH /v1/skills/:name changes visibility without a republish (own user
 *     skill; node scope for operators); GET /v1/skills?include=links adds each library skill's
 *     `linkedBy` (the caller's agents holding the ref). Design canvas "AIMEAT Taidot-sivu".
 *   v1.1.0 -- 2026-07-06 -- GET /v1/skills/:name/zip — upload-ready skill ZIP ({name}/SKILL.md …)
 *     for claude.ai skill uploads and manual installs into ~/.claude/skills; supports @semver pins.
 *   v1.0.0 -- 2026-07-05 -- Initial: Phase 2a registry REST surface (node + user scopes).
 */
import { Router, type Request, type Response } from 'express';
import { ZipArchive } from 'archiver';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { resolveIdentity, localAccountName, isForeignPrincipal } from '../utils/gaii.js';
import { mintSkillUpload } from '../services/upload/skill-upload-mint.js';
import { publishAskOf } from '../services/publish-requests/ask.js';
import { success, error } from '../middleware/envelope.js';
import { attachmentDisposition } from '../utils/file-download-headers.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { emitChange } from '../services/event-bus.js';
import { logger } from '../utils/logger.js';
import { isAllowedSkillPath, SKILL_NAME_RE } from '../services/skill/md.js';
import { SkillValidationError } from '../services/skill-record/errors.js';
import { readSkillFileInput, skillFileBytes, skillFileEncodings } from '../services/skill/files.js';
import { parseSkillVisibility, SKILL_VISIBILITY_HINT } from '../services/skill/audience.js';
import { ProvenanceScopeError } from '../services/ai-provenance/provenance.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import { provenanceWriteEcho } from '../services/ai/provenance-echo.js';
import { loadServedProvenance, setProvenanceHeaders } from '../services/ai/provenance-marks.js';
import { readerFor } from '../services/classification/reader.js';
import { isOperatorCaller } from '../services/operator/override.js';
import {
  publishSkill, deleteSkill, listSkills, listSkillLibrary, resolveSkillRef,
  listSkillsByBinding, setSkillVisibility, SkillAccessError, type SkillAccessor, type SkillScope,
} from '../services/skills.js';
import { getAgentSkillLinks, linkSkillToAgent, unlinkSkillFromAgent, resolveAgentSkills } from '../services/skill/agent-links.js';
import { holdsInstructions, recordSkillLoad } from '../services/skill/load-usage.js';
import { requireRestScope } from '../auth/rest-scope-gate.js';
import { requireScopeUnlessSelf } from '../auth/self-or-scope.js';
import { callerOf } from '../middleware/caller.js';
import { boundAppRefusal, readerOfCaller } from '../services/app-access/read-gate.js';
import { skillPublishAsk, userSkillState, fileSkillAsk, closedSkillLevel, boundSkillLevel } from '../services/skill/publish-gate.js';
import { closedNodeWarnings } from '../services/closed-node-level.js';
import { loadOwnerAgents } from '../services/owner-scope/owner-identity.js';
import type { PublishGateInput } from '../services/publish-requests/door.js';

export function skillsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // An agent, an app or an ecosystem app loads a skill to work by it (the connector's aimeat_skill_get
  // and its read of an agent's linked skills are these routes). A person who opens one on a page reads
  // it, and a caller who is not signed in names nobody.
  function recordLoads(accessor: SkillAccessor, skills: Array<{ ref: string; fileContents: Record<string, string> }>): void {
    const caller = accessor.caller;
    if (!caller || (caller.kind !== 'agent' && caller.kind !== 'app' && caller.kind !== 'ecosystem')) return;
    for (const skill of skills) {
      if (!holdsInstructions(skill.fileContents)) continue;
      recordSkillLoad({ ref: skill.ref, principal: caller.principal, nodeId: config.nodeId, ...(caller.kind === 'app' ? { actorKind: 'app' as const } : {}) });
    }
  }

  /** Caller identity for the read gate — anonymous sessions carry no owner. sub/gaii feed
   *  the workspace membership gate (canReadWorkspace). */
  async function accessorOf(req: Express.Request): Promise<SkillAccessor> {
    const auth = req.auth as (typeof req.auth & { anonymous?: boolean }) | undefined;
    // A session from another node reads what an anonymous caller reads: 'members' means this node's
    // accounts, and a visitor holds none here (plan doc-mvcn6c7e4e5q, V0.6).
    if (!auth || isAnonymousPrincipal(auth) || isForeignPrincipal(auth)) return { ownerName: null, reader: readerFor({ storage, config }, null) };
    return {
      ownerName: (auth.owner as string) ?? null,
      // The operator in person, or the operator's agent holding operator:admin (the MCP answer).
      isOperator: await isOperatorCaller(storage, auth),
      sub: auth.sub as string,
      gaii: resolveIdentity(req.auth!, config.nodeId),
      reader: readerFor({ storage, config }, req.auth),
      // The organisation level asks services/audience.ts with the session itself.
      auth,
      // The workspace WRITE rule for a workspace skill decides on the session (secaudit 2026-10).
      caller: callerOf(req as Request, config.nodeId, storage),
    };
  }

  /**
   * The skills bound to an app follow the app's own gates (read-gate.ts boundAppRefusal), as the app
   * listing does: a caller the app's hide or audience refuses gets the empty list a name with no app
   * gets, so the list neither shows the skills nor says that the app is there. Answers true after
   * sending that list.
   */
  async function boundAppRefused(req: Request, res: Response, binding: string): Promise<boolean> {
    const caller = req.auth && !isAnonymousPrincipal(req.auth) ? callerOf(req, config.nodeId, storage) : null;
    const refusal = await boundAppRefusal(storage, config, binding, (owner, filename) => readerOfCaller(storage, config, caller, filename)(owner));
    if (!refusal) return false;
    res.json(success(config.nodeId, { binding, skills: [] }));
    return true;
  }

  /** The caller the publish gate asks about (services/skill/publish-gate.ts): the session, and an app grant's app. */
  function publishGateOf(req: Request): PublishGateInput {
    return { caller: callerOf(req, config.nodeId, storage), ...(req.auth?.app ? { app: req.auth.app } : {}) };
  }

  /** Anon-mode injects a truthy shared identity — never treat it as an owner/agent. */
  function isAnonymous(req: Express.Request): boolean {
    return isAnonymousPrincipal(req.auth);
  }

  function sendSkillError(res: Response, err: unknown): void {
    // The holder's storage limit, as every other write answers it.
    if (err instanceof SkillValidationError && err.code === 'QUOTA_EXCEEDED') {
      res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED', err.message));
      return;
    }
    if (err instanceof SkillValidationError) {
      res.status(422).json(error(config.nodeId, 'SKILL_INVALID', err.message, 422, { code: err.code }));
      return;
    }
    if (err instanceof SkillAccessError) {
      const status = err.code === 'NOT_FOUND' || err.code === 'FILE_NOT_FOUND' ? 404 : err.code === 'FORBIDDEN' ? 403 : 400;
      res.status(status).json(error(config.nodeId, err.code, err.message));
      return;
    }
    // A provenance declaration the publisher may not make, refused before the skill's first write.
    if (err instanceof ProvenanceScopeError) {
      res.status(403).json(error(config.nodeId, err.code, err.message));
      return;
    }
    logger.error('Skills route failed', { error: (err as Error).message, stack: (err as Error).stack });
    res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Skill operation failed'));
  }

  /* ── GET /v1/skills — list the library (default) or one scope. Manifests only, no bodies. ── */
  router.get('/v1/skills', requireAuth(), requireRestScope('memory:read'), async (req, res) => {
    try {
      const accessor = await accessorOf(req);
      // 2d: ?binding=app:{owner}/{filename} — skills bound to one app, across scopes.
      if (typeof req.query.binding === 'string') {
        if (await boundAppRefused(req, res, req.query.binding)) return;
        const skills = await listSkillsByBinding(storage, config, req.query.binding, accessor);
        res.json(success(config.nodeId, { binding: req.query.binding, skills }));
        return;
      }
      const scope = (req.query.scope as string) ?? 'library';
      if (scope === 'library') {
        // ?include=links: each skill also says which of the caller's agents hold a ref to it.
        const linkAgents = req.query.include === 'links' && accessor.ownerName ? await loadOwnerAgents(storage, accessor.ownerName) : undefined;
        const library = await listSkillLibrary(storage, config, accessor, linkAgents ? { linkAgents } : {});
        res.json(success(config.nodeId, { library }));
        return;
      }
      if (scope !== 'node' && scope !== 'user' && scope !== 'workspace') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'scope must be library, node, user, or workspace'));
        return;
      }
      if (scope === 'workspace' && (!req.query.organism || !req.query.ws)) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'workspace scope requires organism and ws query params'));
        return;
      }
      const owner = (req.query.owner as string) ?? accessor.ownerName ?? undefined;
      const wsTarget = scope === 'workspace'
        ? { org: req.query.organism as string, ws: req.query.ws as string }
        : undefined;
      const skills = await listSkills(storage, config, scope as SkillScope, accessor, owner, wsTarget);
      res.json(success(config.nodeId, { scope, skills }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── POST /v1/skills — publish or update. Body: { skill_md, files?, keep_files?, scope?, visibility? }.
   *    A file is its text, or { content, encoding: "base64" } for one that is not text. ── */
  router.post('/v1/skills', requireAuth(), requireScope('skills:write'), async (req, res) => {
    try {
      const accessor = await accessorOf(req);
      if (!accessor.ownerName) {
        res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Authentication required'));
        return;
      }
      const { skill_md, files: extraFiles, keep_files: keepFiles, scope: scopeRaw, visibility, organism, ws } = req.body ?? {};
      const scope: SkillScope = scopeRaw === 'node' ? 'node' : scopeRaw === 'workspace' ? 'workspace' : 'user';
      if (scope === 'node' && !accessor.isOperator) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Skills shared with the whole node are looked after by whoever runs it. Ask them, or publish this one under your own name instead.'));
        return;
      }
      if (scope === 'workspace' && (typeof organism !== 'string' || typeof ws !== 'string')) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'workspace scope requires organism and ws in the body'));
        return;
      }
      const level = visibility === undefined ? undefined : parseSkillVisibility(visibility);
      if (level === null) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', SKILL_VISIBILITY_HINT));
        return;
      }
      // Presigned mode: an upload address for a skill directory ZIP, the one aimeat_skill_publish
      // answers without skill_md (services/upload/skill-upload-mint.ts). The upload applies the
      // publish gate and the workspace access, as it does for the MCP tool's address. The gate is
      // asked here too and its answer travels in the token: an app grant's address names the owner,
      // whom the PUT alone would read as the owner in person.
      if ((req.body ?? {}).mode === 'presigned') {
        const provenanceId = (req.body ?? {}).ai_provenance_id;
        const gateIn = publishGateOf(req);
        res.json(success(config.nodeId, await mintSkillUpload(config, {
          sub: resolveIdentity(req.auth!, config.nodeId), scope,
          publishAsk: publishAskOf({ storage, config }, gateIn.caller, gateIn.app, { quiet: true }),
          ...(level ? { visibility: level } : {}),
          ...(scope === 'workspace' ? { organism: organism as string, ws: ws as string } : {}),
          ...((req.body ?? {}).ai_provenance ? { ai_provenance: (req.body ?? {}).ai_provenance } : {}),
          ...(typeof provenanceId === 'string' && provenanceId ? { ai_provenance_id: provenanceId } : {}),
        })));
        return;
      }
      if (typeof skill_md !== 'string' || skill_md.length === 0) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'skill_md (the SKILL.md content) is required, or mode "presigned" for an upload address'));
        return;
      }
      // Making a user skill public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4): on an ask
      // the skill keeps its level (`owner` when new) and the owner gets a request.
      const gate = publishGateOf(req);
      // A new skill bound to an app, with no visibility named, asks for 'public' (the app's guide), or for
      // the app's own audience when the app is open only to signed-in people or one organism.
      const bound = await boundSkillLevel({ storage, config }, gate, scope, level, accessor.ownerName, skill_md, accessor);
      // Before it, a closed node keeps a user skill asked as public at 'members' (plan V1.6).
      const closed = await closedSkillLevel({ storage, config }, scope, bound.visibility, accessor.ownerName, { skillMd: skill_md });
      const ask = skillPublishAsk({ storage, config }, gate, scope, closed.visibility);
      if (ask?.kind === 'refused') {
        res.status(ask.status).json(error(config.nodeId, ask.code, ask.message));
        return;
      }
      // How SKILL.md was written: a declaration or an attached record id, validated as every REST
      // declaration is; publishSkill records it, or the node's stamp for an agent publisher.
      const declaration = parseDeclaredProvenanceInput((req.body ?? {}).ai_provenance);
      if (!declaration.ok) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'The ai_provenance block does not parse.', 400, { violations: declaration.violations }));
        return;
      }
      const provenanceIdIn = (req.body ?? {}).ai_provenance_id;
      if (keepFiles !== undefined && typeof keepFiles !== 'boolean') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'keep_files must be true or false'));
        return;
      }
      const files = new Map<string, string | Buffer>([['SKILL.md', skill_md]]);
      if (extraFiles && typeof extraFiles === 'object' && !Array.isArray(extraFiles)) {
        for (const [path, content] of Object.entries(extraFiles as Record<string, unknown>)) {
          // The file's text, or { content, encoding: "base64" } for its bytes (skill-files.ts).
          try { files.set(path, readSkillFileInput(path, content)); }
          catch (err) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', (err as Error).message));
            return;
          }
        }
      }
      const summary = await publishSkill(storage, config, {
        scope,
        owner: accessor.ownerName,
        publisher: req.auth!.sub as string,
        files,
        keepFiles: keepFiles === true,
        writer: req.auth!,
        visibility: ask ? undefined : closed.visibility,
        // The accessor is the membership gate of a workspace and of an organisation level.
        accessor,
        ...(scope === 'workspace' ? { organismId: organism, workspaceId: ws } : {}),
        provenance: {
          principal: resolveIdentity(req.auth!, config.nodeId), scopes: req.auth!.scopes,
          ...(declaration.declared ? { declared: declaration.declared } : {}),
          ...(typeof provenanceIdIn === 'string' && provenanceIdIn ? { declaredId: provenanceIdIn } : {}),
        },
      });
      emitChange('skills');
      const asked = ask ? await fileSkillAsk({ storage, config }, gate, ask, summary) : {};
      // 202 when the skill kept its level and making it public waits for the owner.
      res.status(asked.publishRequest ? 202 : 201).json(success(config.nodeId, {
        skill: summary, ai_provenance_id: summary.aiProvenanceId ?? null,
        ...(bound.note && summary.visibility === bound.visibility ? { visibility_default: bound.note } : {}),
        ...(asked.publishRequest ? { publish_request: asked.publishRequest } : {}),
        ...(asked.warnings ? { warnings: asked.warnings } : closedNodeWarnings(closed.warning)),
        ...(await provenanceWriteEcho(storage, config, {
          storedId: summary.aiProvenanceId, declared: declaration.declared,
          declaredId: typeof provenanceIdIn === 'string' && provenanceIdIn ? provenanceIdIn : undefined,
        })),
      }, [
        { description: 'Resolve this skill', method: 'GET', url: `/v1/skills/${summary.name}?scope=${summary.scope}` },
      ]));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── GET /v1/skills/:name — resolve one skill. Query: scope (user|node), owner, and which files:
   *    manifest_only (none), body_only (SKILL.md), path (one file), or every file without them.
   *    Open without sign-in: accessorOf gives such a caller no owner, so the scope read gate lets
   *    only a public skill through. An app's guide page (/v1/use-with-ai/…) shows a public bound
   *    skill's text to anyone, as its owner chose by making it public. ── */
  router.get('/v1/skills/:name', async (req, res) => {
    try {
      const name = req.params.name as string;
      const accessor = await accessorOf(req);
      const manifestOnly = req.query.manifest_only === 'true';
      const bodyOnly = req.query.body_only === 'true';
      const path = typeof req.query.path === 'string' ? req.query.path : undefined;
      const scopeQ = req.query.scope as string | undefined;
      const ownerQ = (req.query.owner as string | undefined) ?? accessor.ownerName ?? undefined;

      const refs: string[] = [];
      if (scopeQ === 'node') refs.push(`node:${name}`);
      else if (scopeQ === 'user') refs.push(`user:${ownerQ}/${name}`);
      else if (scopeQ === 'workspace') {
        const org = req.query.organism as string | undefined;
        const wsId = req.query.ws as string | undefined;
        if (!org || !wsId) {
          res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'workspace scope requires organism and ws query params'));
          return;
        }
        refs.push(`ws:${org}/${wsId}/${name}`);
      } else {
        // Unscoped lookup: the caller's own registry first, then the node library.
        if (ownerQ) refs.push(`user:${ownerQ}/${name}`);
        refs.push(`node:${name}`);
      }

      let lastErr: unknown = new SkillAccessError('NOT_FOUND', `Skill not found: ${name}`);
      for (const ref of refs) {
        try {
          const skill = await resolveSkillRef(storage, config, ref, accessor, { manifestOnly, bodyOnly, path });
          recordLoads(accessor, [skill]);
          res.json(success(config.nodeId, { skill }));
          return;
        } catch (err) {
          lastErr = err;
          // The skill was found and holds no such file: another registry's skill of the name is not the answer.
          if (err instanceof SkillAccessError && err.code === 'FILE_NOT_FOUND') break;
        }
      }
      sendSkillError(res, lastErr);
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── GET /v1/skills/:name/zip — download a skill as a ZIP (dir layout: {name}/SKILL.md …).
   *    The ZIP is upload-ready for claude.ai's skill upload and for manual installs into
   *    ~/.claude/skills. Same addressing as the resolve route; the :name segment may carry
   *    an @semver pin ({name}@1.0.2 → the retained snapshot). Open without sign-in for a public
   *    skill, by the same read gate as the resolve route. ── */
  router.get('/v1/skills/:name/zip', async (req, res) => {
    try {
      const nameParam = req.params.name as string;
      const accessor = await accessorOf(req);
      const scopeQ = req.query.scope as string | undefined;
      const ownerQ = (req.query.owner as string | undefined) ?? accessor.ownerName ?? undefined;

      const refs: string[] = [];
      if (scopeQ === 'node') refs.push(`node:${nameParam}`);
      else if (scopeQ === 'user') refs.push(`user:${ownerQ}/${nameParam}`);
      else if (scopeQ === 'workspace') {
        const org = req.query.organism as string | undefined;
        const wsId = req.query.ws as string | undefined;
        if (!org || !wsId) {
          res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'workspace scope requires organism and ws query params'));
          return;
        }
        refs.push(`ws:${org}/${wsId}/${nameParam}`);
      } else {
        if (ownerQ) refs.push(`user:${ownerQ}/${nameParam}`);
        refs.push(`node:${nameParam}`);
      }

      let skill = null;
      let lastErr: unknown = new SkillAccessError('NOT_FOUND', `Skill not found: ${nameParam}`);
      for (const ref of refs) {
        try { skill = await resolveSkillRef(storage, config, ref, accessor); break; }
        catch (err) { lastErr = err; }
      }
      if (!skill) { sendSkillError(res, lastErr); return; }

      const bareName = skill.name;   // pin stripped — the wrapper dir must equal the skill name
      // The wrapper is a directory a reader extracts into, so it must be a skill name (secaudit2026oct22).
      if (!SKILL_NAME_RE.test(bareName)) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Skill not found: ${nameParam}`)); return; }
      // The bytes of the archive are not the bytes the record describes, so the headers name it (PROV-12).
      setProvenanceHeaders(res, await loadServedProvenance(storage, config, skill.aiProvenanceId));
      const archive = new ZipArchive({ zlib: { level: 6 } });
      const chunks: Buffer[] = [];
      archive.on('data', (c: Buffer) => chunks.push(c));
      archive.on('end', () => {
        const buffer = Buffer.concat(chunks);
        res.set({
          'Content-Type': 'application/zip',
          'Content-Disposition': attachmentDisposition(`${bareName}.zip`),
          'Content-Length': String(buffer.length),
          'X-Skill-Ref': skill!.ref,
          'X-Skill-Version': skill!.version,
        });
        res.send(buffer);
      });
      archive.on('error', (err: Error) => {
        res.status(500).json(error(config.nodeId, 'ZIP_ERROR', `Failed to build skill ZIP: ${err.message}`));
      });
      // A path stored before isAllowedSkillPath checked every segment is left out, so every entry
      // stays inside the {name}/ wrapper (secaudit2026oct22). A file stored as base64 goes in as its bytes.
      const encodings = skillFileEncodings(skill.files);
      for (const [path, content] of Object.entries(skill.fileContents)) {
        if (!isAllowedSkillPath(path)) continue;
        archive.append(skillFileBytes(content, encodings[path]), { name: `${bareName}/${path}` });
      }
      await archive.finalize();
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── PATCH /v1/skills/:name — visibility without a republish. Body: { visibility }. Own user
   *    skill, or node scope for operators; a workspace skill is always workspace-visible. ── */
  router.patch('/v1/skills/:name', requireAuth(), requireScope('skills:write'), async (req, res) => {
    try {
      const name = req.params.name as string;
      const accessor = await accessorOf(req);
      if (!accessor.ownerName) {
        res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Authentication required'));
        return;
      }
      const visibility = parseSkillVisibility(req.body?.visibility);
      if (!visibility) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', SKILL_VISIBILITY_HINT));
        return;
      }
      const scopeQ = req.query.scope;
      if (scopeQ !== undefined && scopeQ !== 'user' && scopeQ !== 'node') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'scope must be user or node; a workspace skill is always visible to its workspace'));
        return;
      }
      const scope: 'node' | 'user' = scopeQ === 'node' ? 'node' : 'user';
      if (scope === 'node' && !accessor.isOperator) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Skills shared with the whole node are looked after by whoever runs it. Ask them, or publish this one under your own name instead.'));
        return;
      }
      // Making a user skill public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4): on an ask
      // the skill keeps its level and the owner gets a request.
      const gate = publishGateOf(req);
      const state = scope === 'user' ? await userSkillState({ storage, config }, accessor.ownerName, name) : null;
      // A closed node keeps a user skill asked as public at 'members' (plan V1.6), before the gate.
      const closed = state
        ? await closedSkillLevel({ storage, config }, scope, visibility, accessor.ownerName, { current: state.visibility })
        : { visibility, warning: null };
      const ask = state ? skillPublishAsk({ storage, config }, gate, scope, closed.visibility, state.visibility) : null;
      if (ask?.kind === 'refused') {
        res.status(ask.status).json(error(config.nodeId, ask.code, ask.message));
        return;
      }
      if (ask && state) {
        const asked = await fileSkillAsk({ storage, config }, gate, ask, { owner: accessor.ownerName, name, ...state });
        res.status(asked.publishRequest ? 202 : 200).json(success(config.nodeId, {
          skill: { name, owner: accessor.ownerName, scope, version: state.version, visibility: state.visibility },
          ...(asked.publishRequest ? { publish_request: asked.publishRequest } : {}),
          ...(asked.warnings ? { warnings: asked.warnings } : {}),
        }));
        return;
      }
      // The owner comes from the session, never from the request: a user-scope skill under
      // another name is not this principal's to change, whatever the query says.
      const summary = await setSkillVisibility(storage, config, scope, name, closed.visibility, scope === 'user' ? accessor.ownerName : undefined, accessor);
      if (!summary) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Skill not found: ${name}`));
        return;
      }
      emitChange('skills');
      res.json(success(config.nodeId, { skill: summary, ...closedNodeWarnings(closed.warning) }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── DELETE /v1/skills/:name — own user skill, or node scope for operators ── */
  router.delete('/v1/skills/:name', requireAuth(), requireScope('skills:write'), async (req, res) => {
    try {
      const name = req.params.name as string;
      const accessor = await accessorOf(req);
      if (!accessor.ownerName) {
        res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Authentication required'));
        return;
      }
      const scope: SkillScope = req.query.scope === 'node' ? 'node' : req.query.scope === 'workspace' ? 'workspace' : 'user';
      if (scope === 'node' && !accessor.isOperator) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Skills shared with the whole node are looked after by whoever runs it. Ask them, or publish this one under your own name instead.'));
        return;
      }
      const deleted = await deleteSkill(storage, config, scope, name, {
        owner: accessor.ownerName ?? undefined, accessor,
        ...(scope === 'workspace' ? { org: req.query.organism as string, ws: req.query.ws as string } : {}),
      });
      if (!deleted) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Skill not found: ${name}`));
        return;
      }
      emitChange('skills');
      res.json(success(config.nodeId, { deleted: true, name, scope }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── GET /v1/agents/:name/skills — linked skills, resolved (the crewaimeat consumer read).
   *    memory:read, the word GET /v1/skills and GET /v1/agents/:name/skills/links ask for the same
   *    data; an agent reading its own record passes without it, so the crewaimeat liaison keeps
   *    reading its own skills. Before 2026-10-16 only the agent role was confined, and an app grant
   *    or ecosystem app of the owner read every agent's skills with no scope. requireScope rather
   *    than requireRestScope: the gate is new after the 4.0.0 keep-working grant ran, so it has no
   *    deprecation window and no entry in REST_SCOPE_KEEP_WORKING_WORDS to answer to. ── */
  router.get('/v1/agents/:name/skills', requireAuth(), requireScopeUnlessSelf('memory:read', config.nodeId), async (req, res) => {
    try {
      if (isAnonymous(req)) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Authentication required'));
        return;
      }
      const agentName = req.params.name as string;
      const owner = req.auth!.owner as string;
      const roles = req.auth!.roles as string[];
      // Owner sessions may read any of their agents; an agent may read only itself.
      if (roles.includes('agent') && !roles.includes('owner')) {
        const sub = req.auth!.sub as string;
        if (!sub.startsWith(`${agentName}#`)) {
          res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Agents may only read their own skills'));
          return;
        }
      }
      const manifestOnly = req.query.manifest_only === 'true';
      const accessor = await accessorOf(req);
      const { skills, unresolved } = await resolveAgentSkills(storage, config, owner, agentName, { manifestOnly, accessor });
      recordLoads(accessor, skills);
      res.json(success(config.nodeId, { agent: agentName, skills, unresolved }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── POST /v1/agents/:name/skills — link a skill. Owner sessions, or agents acting for
   *    their owner (links always target agents under req.auth.owner). Body: { ref } ── */
  router.post('/v1/agents/:name/skills', requireAuth(), requireScope('memory:write'), async (req, res) => {
    try {
      if (isAnonymous(req)) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Authentication required'));
        return;
      }
      const agentName = req.params.name as string;
      const owner = req.auth!.owner as string;
      const ref = req.body?.ref;
      if (typeof ref !== 'string' || ref.length === 0) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ref is required (e.g. node:my-skill or user:alice/my-skill)'));
        return;
      }
      if (!(await storage.getAgent(`${agentName}#${owner}@${config.nodeId}`))) {
        res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `No agent "${agentName}" under owner ${owner}`));
        return;
      }
      const links = await linkSkillToAgent(storage, config, owner, agentName, ref, req.auth!.sub as string, await accessorOf(req));
      emitChange('skills', `${owner}@${config.nodeId}`);
      res.json(success(config.nodeId, { agent: agentName, links }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── DELETE /v1/agents/:name/skills — unlink. Same access as link. Body or query: { ref } ── */
  router.delete('/v1/agents/:name/skills', requireAuth(), requireScope('memory:write'), async (req, res) => {
    try {
      if (isAnonymous(req)) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Authentication required'));
        return;
      }
      const agentName = req.params.name as string;
      const owner = req.auth!.owner as string;
      const ref = req.body?.ref ?? req.query.ref;
      if (typeof ref !== 'string' || ref.length === 0) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ref is required'));
        return;
      }
      const links = await unlinkSkillFromAgent(storage, config, owner, agentName, ref);
      emitChange('skills', `${owner}@${config.nodeId}`);
      res.json(success(config.nodeId, { agent: agentName, links }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── 2d: GET /v1/apps/:owner/:filename/skills — registry skills bound to one app.
   *    Mounted before the apps router, so this wins over the greedy app-download route.
   *    Open to a caller who is not signed in: the app's llms.txt, AGENTS.md and agent-discovery
   *    block name this URL as public discovery. accessorOf gives such a caller no owner, so the
   *    scope read gate lets only public skills through. The app's own gates come first, as the app
   *    read asks them (read-gate.ts boundAppRefusal): an app the operator hid, and an app opened to
   *    signed-in people or to one organism to a caller its audience does not admit, answer the empty
   *    list a name with no published app answers (decision-the-app-listing-follows-the-app-s-audience;
   *    security review portion 23). ── */
  router.get('/v1/apps/:owner/:filename/skills', async (req, res) => {
    try {
      const ownerParam = req.params.owner as string;
      const owner = localAccountName(ownerParam);
      const filename = req.params.filename as string;
      const binding = `app:${owner}/${filename}`;
      if (await boundAppRefused(req, res, binding)) return;
      const skills = await listSkillsByBinding(storage, config, binding, await accessorOf(req));
      const sent = (res.locals.appNameSent as string | undefined) ?? filename;
      res.json(success(config.nodeId, { binding: skills.length ? binding : `app:${owner}/${sent}`, skills }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  /* ── Expose current link records without resolution (cheap; used by UIs) ── */
  router.get('/v1/agents/:name/skills/links', requireAuth(), requireScope('memory:read'), async (req, res) => {
    try {
      if (isAnonymous(req)) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Authentication required'));
        return;
      }
      const agentName = req.params.name as string;
      const owner = req.auth!.owner as string;
      const links = await getAgentSkillLinks(storage, config, owner, agentName);
      res.json(success(config.nodeId, { agent: agentName, links }));
    } catch (err) {
      sendSkillError(res, err);
    }
  });

  return router;
}
