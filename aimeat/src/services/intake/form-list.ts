/**
 * @file src/services/intake/form-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public intake forms of one workspace, for a caller who may manage them.
 *   GET /v1/intake/forms (routes/organisms/intake.ts) and the MCP tool aimeat_intake_form_list
 *   (mcp/intake-forms.ts) both call listIntakeForms, so a chat reads which forms exist before it
 *   defines one. Moved from the route's handler with the same check, the same refusals and the same
 *   answer, plus `may_define_again`.
 *
 *   `may_define_again` answers for the caller of this request: true when defineIntakeForm would take
 *   the form's id from them, false when it would answer CONFLICT because another account stored the
 *   form (form-define.ts). It names no identity.
 *
 *   A define call replaces the whole form, so each entry also has the settings that are not at their
 *   default (internal/form-settings.ts): the caller sends them again with the change it makes.
 * @structure ListedIntakeForm · listIntakeForms(deps, gate, caller, place)
 * @usage
 *   const r = await listIntakeForms({ storage, config }, H, callerOf(req, config.nodeId, storage), req.query);
 *   if (!r.ok) return res.status(r.status).json(error(config.nodeId, r.code, r.message));
 * @version-history
 *   v1.2.0 — 2026-12-30 — may_define_again is true for a form of the caller's own account, and
 *     `form_id` reads one form.
 *   v1.1.0 — 2026-12-30 — Every setting that is not at its default, and may_define_again is true for a
 *     form the organism holds (security review portion 97).
 *   v1.0.0 — 2026-12-30 — Initial: moved out of routes/organisms/intake.ts for the MCP tool.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { formSettingsOf, type FormSettings } from './internal/form-settings.js';
import { formsOfWorkspace, intakeFormManager, mayDefineAgain, type IntakeGate, type IntakeRefusal } from './form-define.js';

/** One form in the answer of GET /v1/intake/forms, with every setting that is not at its default, so
 *  that a caller can send the whole form again. */
export interface ListedIntakeForm extends FormSettings {
  form_id: string; namespace: string; mode: 'publish' | 'draft'; enabled: boolean; discoverable: boolean;
  title: string; allowed_fields: string[]; submit_url: string; thread: boolean;
  /** Whether THIS caller may define the form again under its id (form-define.ts mayDefineAgain). */
  may_define_again: boolean;
}

/** The forms of a workspace, one entry per form, or only the one `place.form_id` names. `place` is the
 *  request's query or the tool's arguments. */
export async function listIntakeForms(
  deps: { storage: Storage; config: AimeatConfig }, gate: IntakeGate, caller: CallerContext, place: Record<string, unknown>,
): Promise<{ ok: true; data: { forms: ListedIntakeForm[] } } | IntakeRefusal> {
  const org = typeof place.organism_id === 'string' ? place.organism_id : (typeof place.org === 'string' ? place.org : '');
  const ws = typeof place.ws === 'string' ? place.ws : '';
  if (!org || !ws) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'organism_id and ws are required' };
  const manager = await intakeFormManager(deps, gate, caller, org, ws);
  if (!manager.ok) return manager;
  const only = typeof place.form_id === 'string' ? place.form_id : '';
  // One entry per form, the copy that counts, as the public descriptor and the submit read it.
  const forms = (await formsOfWorkspace(deps, org, ws)).filter(f => !only || f.formId === only)
    .map(f => ({
      form_id: f.formId, namespace: f.namespace, mode: f.mode, enabled: f.enabled, discoverable: f.discoverable,
      title: f.title, allowed_fields: f.allowedFields, submit_url: `/v1/intake/${org}/${ws}/${f.formId}`, thread: !!f.thread,
      may_define_again: mayDefineAgain(f, org, caller),
      ...formSettingsOf(f),
    }));
  return { ok: true, data: { forms } };
}
