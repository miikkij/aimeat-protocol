/**
 * @file src/services/intake/form-define.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Defining a public intake form, and the check of who manages a workspace's forms, as
 *   functions of a caller that answer a verdict. POST /v1/intake/forms (routes/organisms/intake.ts)
 *   and the MCP tool aimeat_intake_form_define (mcp/intake-forms.ts) both call defineIntakeForm, so an
 *   agent in a chat defines a form with every check the route makes. Moved unchanged from the route's
 *   handler: the same refusals, the same codes, the same stored config.
 *
 *   WHY. The route had no MCP tool and no CLI command, so an agent could not set up an anonymous form
 *   and shipped a signed-in path instead, and a page that gained a field could not have its form
 *   defined again from the chat, so the new field was dropped on every submission (pitfall review
 *   2026-12-29: intake-forms-not-definable-via-mcp, intake-form-drops-fields-its-list-lacks).
 * @structure
 *   IntakeFormConfig · intakeFormKey() · readIntakeFormRecord() · readIntakeForm() · formsOfWorkspace()
 *   intakeFormManager(deps, gate, caller, org, ws) — the caller's identity, or the refusal
 *   mayDefineAgain(stored, org, caller)            — may this manager replace the stored form
 *   defineIntakeForm(deps, gate, caller, body, app?) — store a form or answer why not
 * @usage
 *   const r = await defineIntakeForm({ storage, config }, H, callerOf(req, config.nodeId, storage), req.body);
 *   if (!r.ok) return res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details));
 * @version-history
 *   v1.3.0 — 2026-12-30 — A field list, the texts and the defaults of a form are asked for their kind and size
 *     before the form is stored (submitted-value.ts; security review portion 98, V8-12).
 *   v1.2.0 — 2026-12-30 — One account's person, apps and agents define each other's forms again, and
 *     opening a form asks the node's publish gate (Jouni, 2026-12-30). A caller the gate asks about
 *     replaces an open form only while it is open, and any form that exists is defined again by its id.
 *   v1.1.0 — 2026-12-30 — The answer names the settings that went back to their default, and a manager
 *     defines a form again that the organism holds, one manager at a time. A form whose id the node made
 *     can be defined again (security review portion 97).
 *   v1.0.3 — 2026-12-30 — IntakeGate is declared here, not taken from workspace/operations (check:deps).
 *   v1.0.2 — 2026-12-29 — The CONFLICT of a taken form id says who defines that form again.
 *   v1.0.1 — 2026-12-29 — A form id is checked as a slug and a length; the same ids pass (check:single-entry).
 *   v1.0.0 — 2026-12-29 — Initial: moved out of routes/organisms/intake.ts for the MCP tool.
 */
import { randomUUID, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { memberRoleOf } from '../workspace/share.js';
import { SchemaPatternUndecided, schemaRegExp, type SchemaRegExp } from '../../utils/schema-pattern.js';
import { readPublishSpace } from '../place/undeclared-space.js';
import { readWorkspaceMetaRecord, workspaceMetaReader } from '../place/meta-read.js';
import { fencedFormRefusal } from '../place/fenced-space.js';
import { parseThreadConfig, THREAD_RECORD_FIELDS, SIGNAL_RECORD_FIELDS, type IntakeThreadConfig } from './thread.js';
import { entryOfFormConfig, registerThreadForm } from './thread-retention.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { agentBarred, agentBarredMessage } from '../place/agent-access.js';
import { knownOrganism, ORGANISM_NOT_FOUND } from '../place/known-to.js';
import { formConfigOfRecord } from './form-owner.js';
import { settingsLeftOut } from './internal/form-settings.js';
import { isOrganismNamespace } from '../place/own-namespace.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { fileFormAsk, formOpeningAsk, settleFormRequests } from '../publish-requests/intake-form-ask.js';
import type { PublishNotAsked, PublishRequestedBody } from '../publish-requests/door.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { objectValue } from '../../utils/stored-value.js';
import { formFieldsProblem, formTextProblem, type FormField } from './submitted-value.js';

/** Server-trusted intake-form config, stored at organism.{org}.w.{ws}.meta.intake.{formId}. */
export interface IntakeFormConfig {
  formId: string; orgId: string; ws: string; namespace: string; ownerGhii: string;
  allowedFields: string[]; requiredFields: string[]; defaults: Record<string, unknown>;
  mode: 'publish' | 'draft'; honeypotField: string | null; enabled: boolean; discoverable: boolean;
  maxPerDay: number | null; title: string;
  fields: FormField[];
  successMessage: string; redirectUrl: string | null; createdAt: string; updatedAt: string;
  /** Set on a form that takes a conversation (routes/organisms/intake-thread.ts); absent or null on an ordinary form. */
  thread?: IntakeThreadConfig | null;
}

type Deps = { storage: Storage; config: AimeatConfig };
/** The two registry helpers this file asks. The route and the MCP tool pass the organism gate, which has
 *  both (services/workspace/operations/gate.ts); that folder is for the surfaces, so its type is not imported. */
export interface IntakeGate {
  findWsEntry(id: string, ws: string): Promise<{ createdBy?: string; ownerGaii: string } | null>;
  bareOwner(gaii: string): string;
}
/** A refusal in the shape every route answers with `error(nodeId, code, message, status, details)`. */
export interface IntakeRefusal { ok: false; status: number; code: string; message: string; details?: unknown }

/** A form id an author gives: a slug of 2 to 64 characters. */
const isFormId = (id: string): boolean => id.length >= 2 && id.length <= 64 && /^[a-z0-9][a-z0-9-]*$/.test(id);

/** Before the 12 random bytes of the id the node makes for a form whose author named none. */
const MINTED_PREFIX = 'frm_';

export const intakeFormKey = (org: string, ws: string, formId: string) => `organism.${org}.w.${ws}.meta.intake.${formId}`;

/** A form's config: the copy that counts (services/workspace/meta.ts), because it is what a public
 *  submission obeys, and only the workspace's creator or an organism admin writes it. */
export const readIntakeFormRecord = (deps: Deps, org: string, ws: string, formId: string) =>
  readWorkspaceMetaRecord(deps.storage, org, ws, `meta.intake.${formId}`, deps.config.nodeId);

/** The form's owner is the identity that stored the config record (services/intake/form-owner.ts). */
export async function readIntakeForm(deps: Deps, org: string, ws: string, formId: string): Promise<IntakeFormConfig | null> {
  return usable(formConfigOfRecord<IntakeFormConfig>(await readIntakeFormRecord(deps, org, ws, formId)));
}

/** The lists a submission is built from, as lists: a manager can store the config with a plain memory write too. */
const usable = (form: IntakeFormConfig | null): IntakeFormConfig | null => form && {
  ...form, allowedFields: strList(form.allowedFields), requiredFields: strList(form.requiredFields), defaults: objectValue(form.defaults) ?? {},
};

/** Every form of a workspace, the copy that counts of each. Its id is the key's, which its address and
 *  every call use, whatever a form stored as a plain record names. */
export async function formsOfWorkspace(deps: Deps, org: string, ws: string): Promise<IntakeFormConfig[]> {
  const prefix = intakeFormKey(org, ws, '');
  const { items } = await deps.storage.listAllMemory({ prefix, limit: 500 });
  const reader = workspaceMetaReader(deps.storage, org, deps.config.nodeId);
  const ids = [...new Set(items.map(r => r.key.slice(prefix.length)).filter(Boolean))];
  const forms = await Promise.all(ids.map(async (formId) => {
    const form = formConfigOfRecord<IntakeFormConfig>(await reader.pick(ws, `meta.intake.${formId}`, items));
    return form && { ...form, formId };
  }));
  return forms.filter((f): f is IntakeFormConfig => !!f);
}

const refuse = (status: number, code: string, message: string, details?: unknown): IntakeRefusal =>
  ({ ok: false, status, code, message, ...(details !== undefined ? { details } : {}) });

/** Only the workspace creator (or an org admin) may manage that workspace's intake forms. Answers the
 *  caller's identity (resolveIdentity: the GHII, GAII or GEAI the form is stored under), or the refusal. */
export async function intakeFormManager(
  deps: Deps, gate: IntakeGate, caller: CallerContext, org: string, ws: string,
): Promise<{ ok: true; ownerGhii: string } | IntakeRefusal> {
  const { storage } = deps;
  // A private organism answers a stranger as an id that names nothing (services/place/known-to.ts).
  const organism = await knownOrganism(storage, org, { principal: caller.principal, owner: caller.owner, auth: caller.auth });
  if (!organism) return refuse(404, 'NOT_FOUND', ORGANISM_NOT_FOUND);
  // These routes are not under /v1/organisms/:id, so the listed-agent refusal registered there does
  // not run for them: it is asked here, before the owner's role is (secaudit2026oct22).
  if (agentBarred(organism, caller.principal)) return refuse(403, 'AGENT_NOT_ADMITTED', agentBarredMessage(organism, caller.principal));
  const role = await memberRoleOf(storage, organism, org, { sub: caller.auth.sub, owner: caller.auth.owner });
  if (!role) return refuse(403, 'ACCESS_DENIED', 'Not an active member of this organism');
  const entry = await gate.findWsEntry(org, ws);
  if (!entry) return refuse(404, 'NOT_FOUND', 'Workspace not found');
  const createdBy = entry.createdBy ?? gate.bareOwner(entry.ownerGaii);
  if (createdBy !== caller.owner && role !== 'creator' && role !== 'admin') {
    return refuse(403, 'ACCESS_DENIED', 'Only the workspace creator or an org admin can manage intake forms');
  }
  return { ok: true, ownerGhii: caller.principal };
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
async function namesTheSchemaRefuses(storage: Storage, org: string, ws: string, namespace: string, names: string[]): Promise<string[]> {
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

/** What a stored form answers: the body of POST /v1/intake/forms. */
export interface DefinedIntakeForm {
  form_id: string; submit_url: string; discoverable: boolean; enabled: boolean; mode: 'publish' | 'draft';
  thread: boolean; thread_url?: string;
  /** The settings the form had before this call and the call did not name: each is at its default now. */
  reset_to_default?: string[];
  /** The form is stored switched off, and the owner was asked to open it (publish-requests/intake-form-ask.ts). */
  publish_request?: PublishRequestedBody;
  warnings?: PublishNotAsked[];
}

/**
 * May this caller, who manages the workspace's forms, define the stored form again?
 *   - The identity that stored it may.
 *   - One account's person, hosted apps and agents work on the same forms, so each of them defines
 *     again what another of them defined (Jouni, 2026-12-30). An ecosystem app does so for its own only.
 *   - Any manager may when the organism itself holds the form: its definer was removed or left
 *     (services/workspace/place-held.ts), and no identity could change the form after that.
 */
export function mayDefineAgain(
  stored: Pick<IntakeFormConfig, 'ownerGhii'>, org: string, caller: Pick<CallerContext, 'principal' | 'ownerGhii' | 'kind'>,
): boolean {
  if (stored.ownerGhii === caller.principal || isOrganismNamespace(stored.ownerGhii, org)) return true;
  return (caller.kind === 'owner' || caller.kind === 'app' || caller.kind === 'agent') && ownerGhiiOf(stored.ownerGhii) === caller.ownerGhii;
}

const definedByAnother = (): IntakeRefusal => refuse(409, 'CONFLICT',
  'A form with this id already exists, and another account defined it. That account\'s person or one of their agents '
  + 'defines it again; or use another form_id.');

const definedMeanwhile = (): IntakeRefusal => refuse(409, 'CONFLICT',
  'Another call defined this form at the same moment, and that definition is stored. Read the form '
  + '(aimeat_intake_form_list, GET /v1/intake/forms) and define it again with your change.');

/** Does a copy that another identity stored count as this form when the caller's own is left out? */
async function anotherDefines(deps: Deps, org: string, ws: string, formId: string, callerIdentity: string): Promise<boolean> {
  return !!await readWorkspaceMetaRecord(deps.storage, org, ws, `meta.intake.${formId}`, deps.config.nodeId, { without: callerIdentity });
}

/**
 * Define a form, or define it again under the same `form_id` (the whole config is replaced; the
 * creation time stays). `body` is the request body of POST /v1/intake/forms, in its snake_case names.
 * A setting the body leaves out goes to its default, and `reset_to_default` names those the form had.
 * `app` is the `owner/filename` of an app grant, so a request to the owner names the app that asked.
 */
export async function defineIntakeForm(
  deps: Deps, gate: IntakeGate, caller: CallerContext, body: unknown, app?: string,
): Promise<{ ok: true; data: DefinedIntakeForm } | IntakeRefusal> {
  const { storage, config } = deps;
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const org = typeof b.organism_id === 'string' ? b.organism_id : (typeof b.org === 'string' ? b.org : '');
  const ws = typeof b.ws === 'string' ? b.ws : '';
  const namespace = typeof b.namespace === 'string' ? b.namespace : '';
  if (!org || !ws || !namespace) return refuse(400, 'INVALID_INPUT', 'organism_id, ws and namespace are required');
  if (namespace.startsWith('meta.')) return refuse(400, 'INVALID_INPUT', 'namespace cannot be a meta.* namespace');
  const manager = await intakeFormManager(deps, gate, caller, org, ws);
  if (!manager.ok) return manager;
  const { ownerGhii } = manager;
  // A destination the workspace manifest does not declare would refuse every submission (the
  // developer's decision, 2026-09-13), so the form is refused here, where its owner is the one told.
  const { refusal } = await readPublishSpace(storage, org, ws, namespace);
  if (refusal) return refuse(refusal.status, refusal.code, refusal.message, refusal.details);

  const given = typeof b.form_id === 'string' ? b.form_id.trim() : '';
  let formId = given.toLowerCase();
  if (!formId) {
    formId = MINTED_PREFIX + randomBytes(12).toString('base64url').toLowerCase();
  } else if (given !== formId || !isFormId(formId)) {
    // An id that is no slug (one the node made, one of a form stored as a plain record) names a form
    // that exists, exactly as it is written, so that form can be defined again and switched off, and
    // never a new one.
    if (await readIntakeForm(deps, org, ws, given)) formId = given;
    else if (!isFormId(formId) && (given === formId || !await readIntakeForm(deps, org, ws, formId))) {
      return refuse(400, 'INVALID_INPUT', 'form_id must be a slug of [a-z0-9-], 2-64 chars, or the id of a form that exists in this workspace');
    }
  }
  // A form that takes a conversation (`thread`): the node writes the thread record's own fields,
  // so the form names no field list, and its two other spaces are checked as the destination is.
  let thread: IntakeThreadConfig | null = null;
  if (b.thread !== undefined && b.thread !== null) {
    const parsed = parseThreadConfig(b.thread, namespace);
    if (!parsed.ok) return refuse(400, 'INVALID_INPUT', parsed.message);
    thread = parsed.thread;
    for (const other of [thread.replyNamespace, thread.signalNamespace]) {
      const declared = await readPublishSpace(storage, org, ws, other);
      if (declared.refusal) return refuse(declared.refusal.status, declared.refusal.code, declared.refusal.message, declared.refusal.details);
    }
  }
  // A form's records are written as the identity that defines it, with no session present. A
  // record space that names extensions takes a record from a caller that is not a person only
  // through one of them (services/place/fenced-space.ts), so a form defined by an agent onto such a
  // space would be a write path past the app's own tool: the definition is refused. A person and
  // a hosted app define one as before.
  // The session's scopes are NOT handed over, on purpose: the permission organism:direct is a
  // session's, and a submission holds no session. A form an agent defines is stored under the
  // agent's own identity (intakeFormManager answers resolveIdentity), and every submission to it is
  // decided on that identity's shape, which refuses an agent. Admitting the definition on the
  // word would store a form that takes no message. The person, or their app, defines the form.
  for (const written of [namespace, ...(thread ? [thread.signalNamespace] : [])]) {
    const fenced = await fencedFormRefusal({ storage, config }, ownerGhii, caller.roles, org, ws, written);
    if (fenced) return refuse(fenced.status, fenced.code, fenced.message, fenced.details);
  }
  const allowedFields = strList(b.allowed_fields);
  if (!allowedFields.length && !thread) return refuse(400, 'INVALID_INPUT', 'allowed_fields (non-empty array) is required');
  const unfit = formFieldsProblem(b.fields) ?? formTextProblem(b);
  if (unfit) return refuse(400, 'INVALID_INPUT', unfit);
  const defaults = (b.defaults && typeof b.defaults === 'object') ? b.defaults as Record<string, unknown> : {};

  // Refused before anything is stored: a form whose records the destination cannot hold would take
  // no submission at all, and the only one told would be an anonymous visitor. A conversation
  // form is checked for the fields the node writes into the thread record and the signal record.
  const refusedSignal = thread ? await namesTheSchemaRefuses(storage, org, ws, thread.signalNamespace, [...SIGNAL_RECORD_FIELDS]) : [];
  const checkedNamespace = refusedSignal.length && thread ? thread.signalNamespace : namespace;
  const refused = refusedSignal.length ? refusedSignal
    : await namesTheSchemaRefuses(storage, org, ws, namespace, thread ? [...THREAD_RECORD_FIELDS] : ['id', ...allowedFields, ...Object.keys(defaults)]);
  if (refused.length) {
    const list = refused.map(n => `"${n}"`).join(', ');
    return refuse(422, 'INTAKE_SCHEMA_MISMATCH',
      `Every submission to this form would be refused: the locked schema for "${checkedNamespace}" does not allow additional properties and does not list ${list}. `
      + (thread
        ? 'For a conversation the node writes these properties into each record of that space itself. Add them to the schema\'s properties.'
        : 'The node adds "id" to each record and writes the allowed fields and defaults into it. Add these to the schema\'s properties, or take them out of the form.'),
      {
        missing_properties: refused,
        schema_url: `/v1/memory/${encodeURIComponent(`organism.${org}.w.${ws}.${checkedNamespace}`)}/schema`,
        how_to_fix: `Re-lock the schema in place with the missing properties added: PUT /v1/organisms/${org}/workspace?ws=${ws} with { schemas: { "${checkedNamespace}": <schema> } }, or aimeat_workspace_update { organism_id, ws, schemas }. The workspace does not need to be recreated.`,
      });
  }

  const now = new Date().toISOString();
  const replaced = await readIntakeFormRecord(deps, org, ws, formId);
  const existing = formConfigOfRecord<IntakeFormConfig>(replaced);
  if (existing && !mayDefineAgain(existing, org, caller)) return definedByAnother();
  // Whether opening the form waits for the owner's answer (publish-requests/intake-form-ask.ts). A
  // node whose gate is off, the person, and an agent with publish:public open it at once.
  const publishGate = { caller, ...(app ? { app } : {}) };
  const opening = formOpeningAsk(deps, publishGate, b.enabled !== false, existing);
  if (opening.kind === 'refused') return refuse(opening.status, opening.code, opening.message);
  // Allowed only because the form is open already: the write below then replaces an open form, or
  // nothing. A form that somebody switched off after the read above stays off.
  const onlyWhileOpen = opening.kind === 'allowed' && !!existing?.enabled
    && formOpeningAsk(deps, publishGate, b.enabled !== false, null).kind !== 'allowed';
  const leftOut = existing ? settingsLeftOut(existing, b) : [];
  const cfg: IntakeFormConfig = {
    formId, orgId: org, ws, namespace, ownerGhii, allowedFields,
    requiredFields: strList(b.required_fields),
    defaults,
    mode: b.mode === 'draft' ? 'draft' : 'publish',
    honeypotField: typeof b.honeypot_field === 'string' ? b.honeypot_field : null,
    enabled: b.enabled !== false && opening.kind === 'allowed',
    discoverable: !formId.startsWith(MINTED_PREFIX),
    maxPerDay: typeof b.max_per_day === 'number' && b.max_per_day > 0 ? Math.floor(b.max_per_day) : null,
    title: typeof b.title === 'string' ? b.title : '',
    fields: Array.isArray(b.fields) ? (b.fields as FormField[]) : allowedFields.map(k => ({ key: k })),
    successMessage: typeof b.success_message === 'string' ? b.success_message : '',
    redirectUrl: typeof b.redirect_url === 'string' ? b.redirect_url : null,
    createdAt: existing?.createdAt ?? now, updatedAt: now,
    ...(thread ? { thread } : {}),
  };
  const key = intakeFormKey(org, ws, formId);
  const at = { org, ws, formId };
  if (existing && existing.ownerGhii === ownerGhii) {
    // The caller's own form is replaced while it is still the caller's: another identity of the
    // account that took it over meanwhile keeps it, and no second copy is made beside that one.
    const kept = await updateMemoryRecord(storage, ownerGhii, key, rec => (rec && !(onlyWhileOpen && !(rec.value as IntakeFormConfig).enabled)
      ?{ value: cfg, visibility: 'owner', tags: ['intake-form'], ttlHours: null } : UNCHANGED));
    if (!kept) return definedMeanwhile();
  } else {
    await storage.setMemory({
      key, ownerGaii: ownerGhii, value: cfg as unknown as Record<string, unknown>,
      visibility: 'owner', tags: ['intake-form'], ttlHours: null,
      version: 1, createdAt: cfg.createdAt, updatedAt: now,
    } as MemoryRecord);
    // The caller's copy is stored, so the one it replaces goes: two copies would leave the older one
    // to answer at the public address after this one is deleted. Of two callers at the same moment the
    // one whose delete removes that copy has the form; the other takes its own copy back. A caller that
    // may only replace an open form deletes the version it read, which was open.
    const gone = !replaced || (onlyWhileOpen
      ? await storage.deleteMemoryIfVersion(replaced.ownerGaii, key, replaced.version)
      : await storage.deleteMemory(replaced.ownerGaii, key) || !await anotherDefines(deps, org, ws, formId, ownerGhii));
    if (!gone) {
      await storage.deleteMemory(ownerGhii, key);
      return definedMeanwhile();
    }
  }
  // A definition that asks nothing, or that another identity made, leaves an earlier request about this
  // form with nothing to decide. The request that is filed names the form as it is stored, which is
  // what the approval reads; the same caller's next one goes under the request that waits already.
  if (existing && !existing.enabled && (opening.kind === 'allowed' || existing.ownerGhii !== ownerGhii)) {
    await settleFormRequests(deps, existing.ownerGhii, at, `the earlier definition of the form ${formId}`);
  }
  const asked = opening.kind === 'ask'
    ? await fileFormAsk(deps, publishGate, opening.requester, at, (await storage.getMemory(ownerGhii, key))?.value ?? cfg) : {};
  // A conversation form is registered for the scheduled retention job, which deletes its
  // conversations by date even after the form is switched off or deleted (feature-list audit #64).
  const retention = entryOfFormConfig(org, ws, cfg);
  if (retention) await registerThreadForm(storage, config.nodeId, retention);
  emitChange('organisms');
  return { ok: true, data: {
    form_id: formId, submit_url: `/v1/intake/${org}/${ws}/${formId}`,
    discoverable: cfg.discoverable, enabled: cfg.enabled, mode: cfg.mode,
    // A conversation form: a visitor writes to `thread_url`, never to `submit_url`.
    thread: !!cfg.thread, ...(cfg.thread ? { thread_url: `/v1/intake/${org}/${ws}/${formId}/thread` } : {}),
    ...(leftOut.length ? { reset_to_default: leftOut } : {}),
    ...(asked.publishRequest ? { publish_request: asked.publishRequest } : {}),
    ...(asked.warnings ? { warnings: asked.warnings } : {}),
  } };
}
