/**
 * @file src/routes/organisms/intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public Intake — a GENERIC capability for anonymous → owner-space submissions. An owner
 *   defines an "intake form" (server-trusted config in the workspace's own meta namespace) that pins an
 *   exact destination (org/ws/namespace) + an allow-list of fields; anyone may then POST to that form
 *   with NO auth. The node honeypot-screens, per-IP rate-limits, resolves the owner SERVER-SIDE from the
 *   config (never the request), allow-lists fields, validates against the workspace's LOCKED schema, and
 *   writes exactly ONE record (published or draft) — never returning any other record. Reuses the shared
 *   OrganismHelpers machinery (publishDraftsBatch / readConfig / memberRole / findWsEntry). Consumers:
 *   lead forms, feedback, questionnaires, quizzes, RSVP, support intake — the record is a normal
 *   workspace record so apps aggregate stats and agents can triage it downstream. Design: dev-organism
 *   doc-rgmvf8l / roadmap rm-public-intake.
 * @structure
 *   POST   /v1/intake/forms              (auth, ws-creator/admin) — define/update a form; mints formId if omitted
 *   GET    /v1/intake/forms?ws=          (auth)                   — list the owner's forms in a workspace
 *   DELETE /v1/intake/forms?ws=&form_id= (auth)                   — remove a form (kills the public link)
 *   GET    /v1/intake/:org/:ws/:formId   (PUBLIC)                 — public descriptor (title+fields), for any renderer
 *   POST   /v1/intake/:org/:ws/:formId   (PUBLIC, no-auth, rate-limited) — submit → one validated record
 * @version-history
 *   2026-12-27 — A form kept from the public answers its visitor as one that does not exist
 *     (services/intake/form-owner.ts formWithheld; consumer accounts phase 5).
 *   2026-12-26 — The forms of a private organism answer a stranger as those of an organism that is not there
 *     (services/place/known-to.ts; consumer accounts phase 3).
 *   2026-12-23 — A published submission is marked by the publish (`fromOutside`), on the record of whoever
 *     holds it (security review portion 41).
 *   2026-12-17 — namesTheSchemaRefuses counts a field name the pattern engine cannot match in time
 *     (SchemaPatternUndecided) as refused, as the submit's validation refuses it; the engine throws
 *     instead of answering "does not match" (security review portion 25, fix FY4).
 *   2026-12-17 — namesTheSchemaRefuses compiles the lock's patternProperties keys with the validator's
 *     engine, schemaRegExp (secaudit 2026-12, portion 25, coherence review C1).
 *   2026-12-16 — A stored submission's answer names the fields the form did not take
 *     (`ignored_fields`, only when there are some): the node already dropped them, and said nothing
 *     (pitfall review 2026-12-16, appdev pitfall intake-form-drops-fields-its-list-lacks).
 *   2026-12-14 — An ordinary form whose definer named no `max_per_day` takes at most
 *     INTAKE_DEFAULTS.maxPerDay submissions a day (services/intake/daily-count.ts), as a conversation
 *     form has a default; a definer's own `max_per_day` still decides, with no ceiling (F-67d00c2f88).
 *   2026-12-11 — A submission is stored under the form's owner only while the owner may still write
 *     the space, else under the organism itself, and an archived workspace's form takes nothing
 *     (services/intake/form-writer.ts; F-97f573096d). The submission no longer opens the files its text
 *     links to the workspace (publishDraftsBatch bindLinkedFiles: false; F-6c30a43fe7). Unit review
 *     2026-12-10.
 *   2026-11-21 — A submission gets its content risk marks at the intake point (content/risk-intake.ts).
 *   2026-11-08 — A form writes its submissions as the identity that stored its config record, not as
 *     the `ownerGhii` the config value names (services/intake/form-owner.ts): a manager's plain memory
 *     write of a config, and a restored backup of another member's form, named another account there
 *     (secaudit2026nov08b round 15, routes/organisms/intake:form-config-ownerGhii-trusted-from-stored-value).
 *   2026-10-25 — POST, GET and DELETE /v1/intake/forms refuse an agent that an organism with
 *     agentAccess 'listed' does not admit, 403 AGENT_NOT_ADMITTED, as every /v1/organisms/:id route
 *     does (secaudit2026oct22, intake.ts:requireWsOwner:listed-agent-gate-missing).
 *   2026-10-15 — The published submit reads the record's own write result before it answers: a
 *     record the batch did not store is 422 INTAKE_NOT_STORED instead of `ok: true`, and a
 *     submission that is not stored gives its daily slot back (feature-list audit #63). Defining and
 *     deleting a conversation form registers it for the scheduled retention job
 *     (services/intake-thread-retention.ts; feature-list audit #64).
 *   v1.7.1 — 2026-10-13 — A comment only: why defining a form does not hand the session's scopes to
 *     the fenced-space rule, although every other code path does since the permission
 *     organism:direct (ruled 2026-10-13). A submission holds no session, so a form an agent defined
 *     on that word would take no message.
 *   v1.7.0 — 2026-10-13 — The fenced-space rule (services/place/fenced-space.ts): an agent, an ecosystem
 *     app or a visitor defining a form onto a record space that names extensions is refused 403
 *     ACCESS_DENIED, and a submission to a stored form whose owner identity is not a person's is
 *     refused the same way before anything is written. A form writes as whoever defined it, so it
 *     was a write path past the app's own tool (ruled by the developer on 2026-10-13).
 *   v1.6.0 — 2026-10-13 — A form may take a conversation: `thread` in the definition names the reply
 *     space and the signal space and the limits (services/intake-thread.ts). Such a form names no
 *     field list, all three of its spaces are checked when it is defined, its public description
 *     carries `thread`, and an ordinary submit to it is refused (THREAD_FORM). The visitor's routes
 *     are in routes/organisms/intake-thread.ts.
 *   v1.5.0 — 2026-10-13 — The public submit enforces the form's `max_per_day`: past it, 429
 *     INTAKE_DAILY_LIMIT and nothing is written (services/intake-daily-count.ts). The field was
 *     stored from the first version and nothing read it.
 *   v1.2.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): organism:read on GET /v1/intake/forms. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.1.0 — 2026-10-01 — The public form read carries a field's options and length limit, and marks a
 *     field required when the form lists it in required_fields, so a renderer draws what the submit enforces.
 *   v1.0.0 — 2026-07-16 — Initial: generic Public Intake capability (forms CRUD + anon submit).
 *   v1.1.0 — 2026-07-16 — Server-computed default tokens ({{now}}/{{today}}/{{uuid}}) resolved per
 *     submission, so a form can stamp a schema-required created-at/id without the node knowing field names.
 *   v1.3.0 — 2026-09-13 — UNDECLARED_SPACE (the developer's decision): a form whose destination
 *     namespace the workspace manifest does not declare is refused when it is defined, 422, and a
 *     submission to such a form is refused before anything is written, draft or published, with the
 *     public wording that names neither the namespace nor the workspace's spaces. The published
 *     submit ignored what publishDraftsBatch answered; it now answers that refusal too.
 *   v1.2.0 — 2026-09-13 — POST /v1/intake/forms refuses a form its destination cannot hold: 422
 *     INTAKE_SCHEMA_MISMATCH naming every property ("id", an allowed field, a default) the space's
 *     closed schema does not list. The definition used to succeed and every anonymous submission then
 *     failed on the "id" the submit path adds, seen only by the anonymous submitter.
 *   v1.4.0 — 2026-09-24 — A form's config is the copy that counts (services/workspace-meta.ts: the
 *     workspace creator's, then an organism admin's), on the public descriptor and submit, the owner's
 *     list and the delete, instead of the first copy the store returned.
 */
import type { Router, Request, Response } from 'express';
import { randomUUID, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { validateMemoryWrite } from '../../services/schema-validator.js';
import { SchemaPatternUndecided, schemaRegExp, type SchemaRegExp } from '../../utils/schema-pattern.js';
import { readPublishSpace, undeclaredSpaceRefusal } from '../../services/place/undeclared-space.js';
import { readWorkspaceMetaRecord, workspaceMetaReader } from '../../services/place/meta-read.js';
import { fencedFormRefusal, FENCED_FORM_PUBLIC_MESSAGE } from '../../services/place/fenced-space.js';
import { callerOf } from '../../middleware/caller.js';
import { takeDailySlot, releaseDailySlot, forgetDailyCount, INTAKE_DEFAULTS } from '../../services/intake/daily-count.js';
import { parseThreadConfig, THREAD_RECORD_FIELDS, SIGNAL_RECORD_FIELDS, type IntakeThreadConfig } from '../../services/intake/thread.js';
import { entryOfFormConfig, registerThreadForm } from '../../services/intake/thread-retention.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';
import type { OrganismHelpers } from './shared.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { agentBarred, agentBarredMessage } from '../../services/place/agent-access.js';
import { knownOrganism, ORGANISM_NOT_FOUND } from '../../services/place/known-to.js';
import { formConfigOfRecord, formWithheld } from '../../services/intake/form-owner.js';
import { formWriterOf } from '../../services/intake/form-writer.js';
import { contentRiskAfterWrite } from '../../services/content/risk-intake.js';

/** Server-trusted intake-form config, stored at organism.{org}.w.{ws}.meta.intake.{formId}. */
interface IntakeFormConfig {
  formId: string; orgId: string; ws: string; namespace: string; ownerGhii: string;
  allowedFields: string[]; requiredFields: string[]; defaults: Record<string, unknown>;
  mode: 'publish' | 'draft'; honeypotField: string | null; enabled: boolean; discoverable: boolean;
  maxPerDay: number | null; title: string;
  fields: Array<{ key: string; label?: string; type?: string; required?: boolean; options?: unknown[]; maxLength?: number }>;
  successMessage: string; redirectUrl: string | null; createdAt: string; updatedAt: string;
  /** Set on a form that takes a conversation (routes/organisms/intake-thread.ts); absent or null on an ordinary form. */
  thread?: IntakeThreadConfig | null;
}

const FORM_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/; // human slug rules (a token uses the frm_ prefix, also matches)

/** Take the C0 control characters out of a submitted value, keeping tab, newline and return.
 *  A NUL in particular cannot be stored by Postgres at all, so without this it becomes a 500. */
function stripControls(s: string): string {
    // eslint-disable-next-line no-control-regex
    return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}
const MAX_BODY_FIELDS = 60;
const MAX_VALUE_LEN = 8000;

/** Interpolate server-computed tokens in a form's `defaults` at submission time, so a form can stamp a
 *  created-at / id per submission without the node knowing any field names: `{{now}}` → ISO timestamp,
 *  `{{today}}` → YYYY-MM-DD, `{{uuid}}` → a fresh uuid. Generic — feedback / quiz / RSVP forms use it too. */
function resolveDefaultTokens(defaults: Record<string, unknown>): Record<string, unknown> {
  const now = new Date();
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(defaults)) {
    const v = defaults[k];
    if (v === '{{now}}') out[k] = now.toISOString();
    else if (v === '{{today}}') out[k] = now.toISOString().slice(0, 10);
    else if (v === '{{uuid}}') out[k] = randomUUID();
    else out[k] = v;
  }
  return out;
}

export function registerOrganismIntakeRoutes(router: Router, config: AimeatConfig, storage: Storage, H: OrganismHelpers): void {
  const { memberRole, findWsEntry, bareOwner, readConfig, publishDraftsBatch } = H;

  const cfgKey = (org: string, ws: string, formId: string) => `organism.${org}.w.${ws}.meta.intake.${formId}`;
  const cfgPrefix = (org: string, ws: string) => `organism.${org}.w.${ws}.meta.intake.`;

  /** A form's config: the copy that counts (services/workspace/meta.ts), because it is what a public
   *  submission obeys, and only the workspace's creator or an organism admin writes it. */
  const readFormRecord = (org: string, ws: string, formId: string) =>
    readWorkspaceMetaRecord(storage, org, ws, `meta.intake.${formId}`, config.nodeId);
  /** The form's owner is the identity that stored the config record (services/intake/form-owner.ts). */
  async function readForm(org: string, ws: string, formId: string): Promise<IntakeFormConfig | null> {
    return formConfigOfRecord<IntakeFormConfig>(await readFormRecord(org, ws, formId));
  }

  /** Only the workspace creator (or an org admin) may manage that workspace's intake forms. Returns the
   *  caller's owner GHII on success, or null after already sending the error response. */
  async function requireWsOwner(req: Request, res: Response, org: string, ws: string): Promise<string | null> {
    // A private organism answers a stranger as an id that names nothing (services/place/known-to.ts).
    const organism = await knownOrganism(storage, org, { principal: resolveIdentity(req.auth!, config.nodeId), owner: req.auth!.owner, auth: req.auth });
    if (!organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', ORGANISM_NOT_FOUND)); return null; }
    // These routes are not under /v1/organisms/:id, so the listed-agent refusal registered there does
    // not run for them: it is asked here, before the owner's role is (secaudit2026oct22).
    const principal = resolveIdentity(req.auth!, config.nodeId);
    if (agentBarred(organism, principal)) {
      res.status(403).json(error(config.nodeId, 'AGENT_NOT_ADMITTED', agentBarredMessage(organism, principal))); return null;
    }
    const role = await memberRole(req, organism, org);
    if (!role) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism')); return null; }
    const entry = await findWsEntry(org, ws);
    if (!entry) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Workspace not found')); return null; }
    const createdBy = entry.createdBy ?? bareOwner(entry.ownerGaii);
    if (createdBy !== (req.auth!.owner as string) && role !== 'creator' && role !== 'admin') {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the workspace creator or an org admin can manage intake forms')); return null;
    }
    return resolveIdentity(req.auth!, config.nodeId);
  }

  const strList = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

  /**
   * The names a form puts into every record that its destination's locked schema refuses, or [] when
   * the schema can hold them all (or there is no lock).
   *
   * The submit path adds `id`, copies the allowed fields and the defaults, then validates against the
   * space's lock, and a workspace always locks strict, which closes an object schema to every
   * property it does not list. A form naming one such property was accepted here and every anonymous
   * submission to it was then refused with 422, which only the anonymous submitter ever saw. The
   * test is the validator's own rule: listed under `properties`, or matching a `patternProperties` key.
   */
  async function namesTheSchemaRefuses(org: string, ws: string, namespace: string, names: string[]): Promise<string[]> {
    const lock = await storage.findApplicableSchema(`organism.${org}.w.${ws}.${namespace}.${randomUUID()}.latest`);
    if (!lock) return [];
    const schema = lock.schemaJson ?? {};
    const closed = schema.additionalProperties === false || (lock.schemaMode === 'strict' && schema.type === 'object');
    if (!closed) return [];
    const listed = new Set(Object.keys((schema.properties as Record<string, unknown> | undefined) ?? {}));
    const patterns: SchemaRegExp[] = [];
    for (const p of Object.keys((schema.patternProperties as Record<string, unknown> | undefined) ?? {})) {
      // The validator's own engine (utils/schema-pattern.ts), so this answer is the one the submit
      // gets, and a pattern with a shape that can take exponential time runs under a time limit here too.
      // A pattern this engine cannot compile cannot admit a name at submit time either, so it admits none here.
      try { patterns.push(schemaRegExp(p, 'u')); } catch (err) { logger.warn('intake form: uncompilable patternProperties key admits nothing', { namespace, pattern: p, error: String(err) }); }
    }
    // A name the engine cannot match in time (SchemaPatternUndecided) is one the submit's validation
    // would refuse, so it counts as refused here too; anything else thrown keeps its handling.
    const admits = (re: SchemaRegExp, n: string): boolean => {
      try { return re.test(n); } catch (err) { if (err instanceof SchemaPatternUndecided) return false; throw err; }
    };
    return [...new Set(names)].filter(n => !listed.has(n) && !patterns.some(re => admits(re, n)));
  }

  /* ── POST /v1/intake/forms — define/update a public intake form (ws creator / org admin). ── */
  router.post('/v1/intake/forms', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const org = typeof b.organism_id === 'string' ? b.organism_id : (typeof b.org === 'string' ? b.org : '');
    const ws = typeof b.ws === 'string' ? b.ws : '';
    const namespace = typeof b.namespace === 'string' ? b.namespace : '';
    if (!org || !ws || !namespace) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'organism_id, ws and namespace are required')); return; }
    if (namespace.startsWith('meta.')) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'namespace cannot be a meta.* namespace')); return; }
    const ownerGhii = await requireWsOwner(req, res, org, ws);
    if (!ownerGhii) return;
    // A destination the workspace manifest does not declare would refuse every submission (the
    // developer's decision, 2026-09-13), so the form is refused here, where its owner is the one told.
    const { refusal } = await readPublishSpace(storage, org, ws, namespace);
    if (refusal) { res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message, refusal.status, refusal.details)); return; }

    let formId = typeof b.form_id === 'string' ? b.form_id.trim().toLowerCase() : '';
    if (formId) {
      if (!FORM_ID_RE.test(formId)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'form_id must be a slug of [a-z0-9-], 2-64 chars')); return; }
    } else {
      formId = 'frm_' + randomBytes(12).toString('base64url').toLowerCase();
    }
    // A form that takes a conversation (`thread`): the node writes the thread record's own fields,
    // so the form names no field list, and its two other spaces are checked as the destination is.
    let thread: IntakeThreadConfig | null = null;
    if (b.thread !== undefined && b.thread !== null) {
      const parsed = parseThreadConfig(b.thread, namespace);
      if (!parsed.ok) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.message)); return; }
      thread = parsed.thread;
      for (const other of [thread.replyNamespace, thread.signalNamespace]) {
        const declared = await readPublishSpace(storage, org, ws, other);
        if (declared.refusal) { res.status(declared.refusal.status).json(error(config.nodeId, declared.refusal.code, declared.refusal.message, declared.refusal.status, declared.refusal.details)); return; }
      }
    }
    // A form's records are written as the identity that defines it, with no session present. A
    // record space that names extensions takes a record from a caller that is not a person only
    // through one of them (services/place/fenced-space.ts), so a form defined by an agent onto such a
    // space would be a write path past the app's own tool: the definition is refused. A person and
    // a hosted app define one as before.
    // The session's scopes are NOT handed over, on purpose: the permission organism:direct is a
    // session's, and a submission holds no session. A form an agent defines is stored under the
    // agent's own identity (requireWsOwner answers resolveIdentity), and every submission to it is
    // decided on that identity's shape, which refuses an agent. Admitting the definition on the
    // word would store a form that takes no message. The person, or their app, defines the form.
    for (const written of [namespace, ...(thread ? [thread.signalNamespace] : [])]) {
      const fenced = await fencedFormRefusal({ storage, config }, ownerGhii, callerOf(req, config.nodeId, storage).roles, org, ws, written);
      if (fenced) { res.status(fenced.status).json(error(config.nodeId, fenced.code, fenced.message, fenced.status, fenced.details)); return; }
    }
    const allowedFields = strList(b.allowed_fields);
    if (!allowedFields.length && !thread) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'allowed_fields (non-empty array) is required')); return; }
    const defaults = (b.defaults && typeof b.defaults === 'object') ? b.defaults as Record<string, unknown> : {};

    // Refused before anything is stored: a form whose records the destination cannot hold would take
    // no submission at all, and the only one told would be an anonymous visitor. A conversation
    // form is checked for the fields the node writes into the thread record and the signal record.
    const refusedSignal = thread ? await namesTheSchemaRefuses(org, ws, thread.signalNamespace, [...SIGNAL_RECORD_FIELDS]) : [];
    const checkedNamespace = refusedSignal.length && thread ? thread.signalNamespace : namespace;
    const refused = refusedSignal.length ? refusedSignal
      : await namesTheSchemaRefuses(org, ws, namespace, thread ? [...THREAD_RECORD_FIELDS] : ['id', ...allowedFields, ...Object.keys(defaults)]);
    if (refused.length) {
      const list = refused.map(n => `"${n}"`).join(', ');
      res.status(422).json(error(config.nodeId, 'INTAKE_SCHEMA_MISMATCH',
        `Every submission to this form would be refused: the locked schema for "${checkedNamespace}" does not allow additional properties and does not list ${list}. `
        + (thread
          ? 'For a conversation the node writes these properties into each record of that space itself. Add them to the schema\'s properties.'
          : 'The node adds "id" to each record and writes the allowed fields and defaults into it. Add these to the schema\'s properties, or take them out of the form.'),
        422, {
          missing_properties: refused,
          schema_url: `/v1/memory/${encodeURIComponent(`organism.${org}.w.${ws}.${checkedNamespace}`)}/schema`,
          how_to_fix: `Re-lock the schema in place with the missing properties added: PUT /v1/organisms/${org}/workspace?ws=${ws} with { schemas: { "${checkedNamespace}": <schema> } }, or aimeat_workspace_update { organism_id, ws, schemas }. The workspace does not need to be recreated.`,
        }));
      return;
    }

    const now = new Date().toISOString();
    const existing = await readForm(org, ws, formId);
    if (existing && existing.ownerGhii !== ownerGhii) { res.status(409).json(error(config.nodeId, 'CONFLICT', 'A form with this id already exists')); return; }
    const cfg: IntakeFormConfig = {
      formId, orgId: org, ws, namespace, ownerGhii, allowedFields,
      requiredFields: strList(b.required_fields),
      defaults,
      mode: b.mode === 'draft' ? 'draft' : 'publish',
      honeypotField: typeof b.honeypot_field === 'string' ? b.honeypot_field : null,
      enabled: b.enabled !== false,
      discoverable: !formId.startsWith('frm_'),
      maxPerDay: typeof b.max_per_day === 'number' && b.max_per_day > 0 ? Math.floor(b.max_per_day) : null,
      title: typeof b.title === 'string' ? b.title : '',
      fields: Array.isArray(b.fields) ? (b.fields as IntakeFormConfig['fields']) : allowedFields.map(k => ({ key: k })),
      successMessage: typeof b.success_message === 'string' ? b.success_message : '',
      redirectUrl: typeof b.redirect_url === 'string' ? b.redirect_url : null,
      createdAt: existing?.createdAt ?? now, updatedAt: now,
      ...(thread ? { thread } : {}),
    };
    await storage.setMemory({
      key: cfgKey(org, ws, formId), ownerGaii: ownerGhii, value: cfg as unknown as Record<string, unknown>,
      visibility: 'owner', tags: ['intake-form'], ttlHours: null,
      version: 1, createdAt: cfg.createdAt, updatedAt: now,
    } as MemoryRecord);
    // A conversation form is registered for the scheduled retention job, which deletes its
    // conversations by date even after the form is switched off or deleted (feature-list audit #64).
    const retention = entryOfFormConfig(org, ws, cfg);
    if (retention) await registerThreadForm(storage, config.nodeId, retention);
    emitChange('organisms');
    res.json(success(config.nodeId, {
      form_id: formId, submit_url: `/v1/intake/${org}/${ws}/${formId}`,
      discoverable: cfg.discoverable, enabled: cfg.enabled, mode: cfg.mode,
      // A conversation form: a visitor writes to `thread_url`, never to `submit_url`.
      thread: !!cfg.thread, ...(cfg.thread ? { thread_url: `/v1/intake/${org}/${ws}/${formId}/thread` } : {}),
    }, cfg.discoverable ? [{ description: 'This form id is a guessable slug — for a public form, keep the per-IP rate limit and consider a per-form daily cap / captcha.', method: 'POST', url: `/v1/intake/${org}/${ws}/${formId}` }] : undefined));
  });

  /* ── GET /v1/intake/forms?ws= — list the owner's forms in a workspace. ── */
  router.get('/v1/intake/forms', requireAuth(), requireRestScope('organism:read'), async (req, res) => {
    const org = typeof req.query.organism_id === 'string' ? req.query.organism_id : (typeof req.query.org === 'string' ? req.query.org : '');
    const ws = typeof req.query.ws === 'string' ? req.query.ws : '';
    if (!org || !ws) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'organism_id and ws are required')); return; }
    const ownerGhii = await requireWsOwner(req, res, org, ws);
    if (!ownerGhii) return;
    const prefix = cfgPrefix(org, ws);
    const { items } = await storage.listAllMemory({ prefix, limit: 500 });
    // One entry per form, the copy that counts, as the public door reads it.
    const metaReader = workspaceMetaReader(storage, org, config.nodeId);
    const formIds = [...new Set(items.map(r => r.key.slice(prefix.length)).filter(rest => rest && !rest.includes('.')))];
    const counted = await Promise.all(formIds.map(fid => metaReader.pick(ws, `meta.intake.${fid}`, items)));
    const forms = counted
      .map(r => r?.value as IntakeFormConfig | undefined).filter((f): f is IntakeFormConfig => !!f)
      .map(f => ({ form_id: f.formId, namespace: f.namespace, mode: f.mode, enabled: f.enabled, discoverable: f.discoverable, title: f.title, allowed_fields: f.allowedFields, submit_url: `/v1/intake/${org}/${ws}/${f.formId}`, thread: !!f.thread }));
    res.json(success(config.nodeId, { forms }));
  });

  /* ── DELETE /v1/intake/forms?ws=&form_id= — remove a form (the public link stops working). ── */
  router.delete('/v1/intake/forms', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const org = typeof req.query.organism_id === 'string' ? req.query.organism_id : (typeof req.query.org === 'string' ? req.query.org : '');
    const ws = typeof req.query.ws === 'string' ? req.query.ws : '';
    const formId = typeof req.query.form_id === 'string' ? req.query.form_id : '';
    if (!org || !ws || !formId) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'organism_id, ws and form_id are required')); return; }
    const ownerGhii = await requireWsOwner(req, res, org, ws);
    if (!ownerGhii) return;
    const key = cfgKey(org, ws, formId);
    // The copy the public door reads is the one removed, so the link really stops working.
    const rec = await readFormRecord(org, ws, formId);
    // The conversations of a deleted conversation form stay until their date, and the scheduled
    // retention job deletes them then: its registry entry is written before the config goes, so a
    // form defined before the registry existed is covered too (feature-list audit #64).
    const retention = rec ? entryOfFormConfig(org, ws, rec.value as unknown as IntakeFormConfig) : null;
    if (retention) await registerThreadForm(storage, config.nodeId, retention);
    if (rec) await storage.deleteMemory(rec.ownerGaii, key);
    if (rec) await forgetDailyCount(storage, config.nodeId, { org, ws, formId });
    // A conversation form also counts the turns that wake an agent (routes/organisms/intake-thread.ts).
    if (rec) await forgetDailyCount(storage, config.nodeId, { org, ws, formId: `${formId}.turns` });
    emitChange('organisms');
    res.json(success(config.nodeId, { deleted: !!rec }));
  });

  /* ── GET /v1/intake/:org/:ws/:formId — PUBLIC descriptor: what a renderer needs to draw the form.
   *    Never discloses the destination namespace, owner, or any submitted data. ── */
  router.get('/v1/intake/:org/:ws/:formId', async (req, res) => {
    const org = req.params.org as string, ws = req.params.ws as string, formId = req.params.formId as string;
    const cfg = await readForm(org, ws, formId);
    if (!cfg || !cfg.enabled || await formWithheld(storage, org, cfg)) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Form not found')); return; }
    res.json(success(config.nodeId, {
      form_id: cfg.formId, title: cfg.title,
      // The form as a renderer needs it: the choices of a select or radio, the length limit, and a
      // field listed only in required_fields marked required, which the submit enforces anyway.
      fields: (cfg.fields || []).map(f => ({
        key: f.key, label: f.label ?? f.key, type: f.type ?? 'text',
        required: !!f.required || (cfg.requiredFields || []).includes(f.key),
        ...(Array.isArray(f.options) ? { options: f.options.slice(0, 200) } : {}),
        ...(typeof f.maxLength === 'number' && f.maxLength > 0 ? { maxLength: Math.min(8000, Math.floor(f.maxLength)) } : {}),
      })),
      honeypot_field: cfg.honeypotField, success_message: cfg.successMessage, redirect_url: cfg.redirectUrl,
      // A form that takes a conversation says so, with the two limits a page needs before it sends.
      ...(cfg.thread ? { thread: { max_turns: cfg.thread.maxTurns, max_chars: cfg.thread.maxChars } } : {}),
    }));
  });

  /* ── POST /v1/intake/:org/:ws/:formId — PUBLIC submit. No auth. Per-IP rate-limited. All guards below. ── */
  router.post('/v1/intake/:org/:ws/:formId',
    rateLimit({ windowMs: 15 * 60_000, max: 20, keyBy: 'ip' }),
    async (req, res) => {
      const org = req.params.org as string, ws = req.params.ws as string, formId = req.params.formId as string;
      const cfg = await readForm(org, ws, formId);
      if (!cfg || !cfg.enabled || await formWithheld(storage, org, cfg)) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Form not found')); return; }
      // A conversation form's records are written by its own routes, in the thread record's shape.
      if (cfg.thread) {
        res.status(400).json(error(config.nodeId, 'THREAD_FORM', 'This form takes a conversation, not a single submission. Send the message to the conversation address of the form.',
          400, { thread_url: `/v1/intake/${org}/${ws}/${formId}/thread` }));
        return;
      }
      // Whose name the submission is stored under, decided now (services/intake/form-writer.ts): the
      // form's owner while they may still write the space, else the organism itself, and nothing
      // into an archived workspace, which answers as a form that is not there.
      const writer = await formWriterOf({ storage, config }, org, ws, cfg.namespace, cfg.ownerGhii);
      if (!writer.ok) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Form not found')); return; }
      const publisher = writer.publisher;
      const body = (req.body ?? {}) as Record<string, unknown>;

      // Honeypot: a filled hidden field is a bot → accept silently but write nothing.
      if (cfg.honeypotField && String(body[cfg.honeypotField] ?? '').trim() !== '') {
        res.json(success(config.nodeId, { ok: true, id: null })); return;
      }
      if (Object.keys(body).length > MAX_BODY_FIELDS) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Too many fields')); return; }

      // A form defined before its destination stopped being declared (or before the 2026-09-13
      // decision) is refused before anything is written. The submitter is anonymous, so the refusal
      // names neither the namespace nor the workspace's spaces.
      const undeclared = (await readPublishSpace(storage, org, ws, cfg.namespace, { audience: 'public' })).refusal;
      if (undeclared) { res.status(undeclared.status).json(error(config.nodeId, undeclared.code, undeclared.message, undeclared.status, undeclared.details)); return; }
      // The record is written as the identity the form stores, so the fenced-space rule is asked
      // for THAT identity (services/place/fenced-space.ts): a form stored under an agent's identity,
      // from before the definition refused it, writes nothing into a space that names extensions.
      // A form a person defined returns from the rule before the manifest is read.
      const fenced = await fencedFormRefusal({ storage, config }, publisher, undefined, org, ws, cfg.namespace);
      // The visitor is told that the form takes nothing, in words that name neither the space nor
      // the extension: an extension's name holds the account name of whoever installed it.
      if (fenced) { res.status(fenced.status).json(error(config.nodeId, fenced.code, FENCED_FORM_PUBLIC_MESSAGE)); return; }

      // Build the record from the ALLOW-LIST only (defaults first — with server tokens resolved — then
      // the permitted submitter values).
      const record: Record<string, unknown> = { ...resolveDefaultTokens(cfg.defaults) };
      for (const f of cfg.allowedFields) {
        if (Object.prototype.hasOwnProperty.call(body, f) && body[f] != null) {
          const val = body[f];
          if (typeof val === 'string' && val.length > MAX_VALUE_LEN) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `Field '${f}' is too long`)); return; }
          // A NUL byte cannot be stored in a Postgres text/jsonb value, so it reached the write and
          // came back as a 500 to an anonymous caller — measured against the live form. Nothing was
          // ever written, but a public endpoint answering "unexpected error" to crafted input is a
          // gap in its own right: the caller cannot tell a bug from a rejection, and the log fills
          // with noise anyone can generate. The other C0 controls go with it: none of them belong
          // in a form field, and stripping is friendlier than refusing a paste that carried one.
          record[f] = typeof val === 'string' ? stripControls(val) : val;
        }
      }
      for (const rf of cfg.requiredFields) {
        if (record[rf] == null || record[rf] === '') { res.status(400).json(error(config.nodeId, 'MISSING_FIELD', `Missing required field: ${rf}`)); return; }
      }
      const id = randomUUID();
      record.id = id;

      // Validate against the workspace's LOCKED schema (strict → additionalProperties:false). This
      // enforces the field allow-list a second time and rejects any type/enum violation → 400.
      const destLatest = `organism.${org}.w.${ws}.${cfg.namespace}.${id}.latest`;
      const vres = await validateMemoryWrite(destLatest, record, storage);
      if (!vres.valid) { res.status(422).json(error(config.nodeId, 'SCHEMA_VALIDATION_FAILED', 'Submission does not match the form schema', 422, vres.errors)); return; }

      // The form's own cap for a day, after every refusal that writes nothing and before the write:
      // a submission the form would not have stored uses none of the count. The per-IP limit above
      // bounds one sender; this bounds the form, whoever sends. A form whose definer named no cap has
      // the node's default, as a conversation form has (F-67d00c2f88).
      if (!(await takeDailySlot(storage, config.nodeId, { org, ws, formId }, cfg.maxPerDay ?? INTAKE_DEFAULTS.maxPerDay))) {
        res.status(429).json(error(config.nodeId, 'INTAKE_DAILY_LIMIT', 'This form has taken all the submissions it takes in one day. Try again tomorrow.')); return;
      }
      // A submission that is then not stored gives its slot back, so a failed write spends none of
      // the form's day (feature-list audit #63).
      const giveSlotBack = async (): Promise<void> => {
        await releaseDailySlot(storage, config.nodeId, { org, ws, formId })
          .catch((err) => logger.warn('intake submit: the daily slot was not given back', { org, ws, form: formId, error: String(err) }));
      };

      // Respect the workspace publish-review gate: if it's on, a submission can only become a draft.
      const orgCfg = await readConfig(org);
      const gateOn = ((orgCfg?.gates as Record<string, { enabled?: boolean }> | undefined)?.publish?.enabled) === true;
      const mode: 'publish' | 'draft' = gateOn ? 'draft' : cfg.mode;
      const now = new Date().toISOString();

      // The record is owned by the FORM OWNER (server-trusted from config), NEVER the anonymous caller.
      if (mode === 'draft') {
        try {
          await storage.setMemory({
            key: `organism.${org}.w.${ws}.${cfg.namespace}.${id}.draft`, ownerGaii: publisher,
            value: record, visibility: 'owner', tags: ['public-intake'], ttlHours: null,
            version: 1, createdAt: now, updatedAt: now,
          } as MemoryRecord);
        } catch (err) {
          await giveSlotBack();
          throw err;
        }
      } else {
        // The batch reads the manifest again and refuses by itself if the space went undeclared
        // since the check above. Answering success then would tell the submitter something false,
        // and its own refusal is worded for a member, so the anonymous caller gets the public one.
        let out: Awaited<ReturnType<typeof publishDraftsBatch>>;
        try {
          // bindLinkedFiles: false — the value is a visitor's text, so a link in it must not open the
          // publisher's files to the workspace (unit review 2026-12-10, F-6c30a43fe7). fromOutside: the
          // publish marks the submission at the intake point, on the record of whoever holds it.
          out = await publishDraftsBatch(org, ws, cfg.namespace, [id], publisher, undefined, { [id]: { value: record, visibility: 'owner' } }, { bindLinkedFiles: false, fromOutside: true });
        } catch (err) {
          await giveSlotBack();
          throw err;
        }
        if (out.refusal) {
          await giveSlotBack();
          const pub = undeclaredSpaceRefusal(cfg.namespace, [], { organismId: org, ws, audience: 'public' }) ?? out.refusal;
          res.status(pub.status).json(error(config.nodeId, pub.code, pub.message, pub.status, pub.details)); return;
        }
        // The record's own result: the space's write guard or the schema can still refuse the one
        // record without refusing the batch. Until 2026-10-15 the answer was `ok: true` here whatever
        // the result said, and nothing had been stored (feature-list audit #63).
        const result = out.results[0];
        if (!result?.ok) {
          await giveSlotBack();
          logger.warn('intake submit: the record was not stored', { event: 'intake.submit_refused', org, ws, form: formId, code: result?.code });
          res.status(422).json(error(config.nodeId, 'INTAKE_NOT_STORED', 'This form could not store your submission. Try again later.',
            422, { reason: result?.code ?? 'NO_RESULT' }));
          return;
        }
      }
      emitChange('organisms');
      // A visitor's submission is content from outside: its risk marks are written beside it. The publish
      // above marked a published one; a draft is held by the account it was stored under.
      if (mode === 'draft') {
        contentRiskAfterWrite({ storage, config },
          { kind: 'memory', owner: publisher, key: `organism.${org}.w.${ws}.${cfg.namespace}.${id}.draft` }, { point: 'intake' });
      }
      // Write-only: return only the new id. NEVER any other record. The fields the visitor sent that
      // the form does not take are named, so an app whose form lost a question finds out from the
      // answer and not from the missing records (a survey app's two added questions were stored for
      // nobody, 2026-11-12). Only names the caller sent itself; the honeypot field is never named.
      const ignored = Object.keys(body).filter((k) => k !== cfg.honeypotField && !cfg.allowedFields.includes(k));
      res.json(success(config.nodeId, { ok: true, id, mode, ...(ignored.length ? { ignored_fields: ignored } : {}) }));
    });
}
