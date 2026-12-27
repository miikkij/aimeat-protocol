/**
 * @file src/services/workflow/internal/team-consent-details.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a consent request shows of the step itself: the instruction the member's agent or AI
 *   account runs, the instruction it had in the version installed before when the new one changed it, and how
 *   many times a failed step is tried again. A consent is asked again when the instruction changes
 *   (team-rules.ts stepFingerprint), so the member reads what changed before they answer. The number of
 *   tries is stated and is no part of the consent: a change of it alone asks nobody.
 *   The instruction shown is the text the agent's task or the model then gets, by the engine's own rules
 *   (engine-steps.ts dispatchStep, engine-ai-step.ts): an agent gets the workflow's description too.
 *   The sentences are written in the member's own language when the request is filed, and the notice's text
 *   takes them as one variable, `details`.
 * @structure instructionOf() · consentDetails() · SHOWN_CHARS
 * @usage const details = consentDetails(createT(locale), def, step, before);
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import type { TFunction } from '../../../i18n.js';
import { fillNotifTemplate } from '../../notifications/recipient-words.js';
import type { WorkflowDef, WorkflowStep } from '../../../models/workflow-schemas.js';
import { loc } from '../../workflow-authority/engine-util.js';
import { consentKindOf } from '../team-rules.js';

/** The workflow a step is in, as far as its instruction reads it. */
type StepsHome = Pick<WorkflowDef, 'steps' | 'description'>;

/** The most characters of one instruction a request shows. The workflow's own page shows all of it. */
export const SHOWN_CHARS = 1200;

/** What the step tells the model or the agent to do. */
export function instructionOf(def: StepsHome, step: WorkflowStep): string {
  const said = loc(step.description).trim();
  if (consentKindOf(step) === 'agent') return [said, loc(def.description).trim()].filter(Boolean).join('\n');
  const action = step.action?.kind === 'ai' ? step.action : undefined;
  // The prompt can be the text of a record of the workspace, which the model gets even when the step has a prompt
  // too: the request then names the record.
  if (action?.prompt_key) return `${said} (${action.prompt_key})`.trim();
  return action?.prompt?.trim() || said;
}

const shown = (text: string): string => (text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS).trimEnd()}…` : text);

/** The sentences about the step, each with a space after it; `before` is the workflow as it was installed until now. */
export function consentDetails(t: TFunction, def: StepsHome, step: WorkflowStep, before?: StepsHome | null): string {
  const text = instructionOf(def, step);
  const old = before?.steps.find(s => s.id === step.id);
  const was = before && old ? instructionOf(before, old) : '';
  const say = (key: string, vars: Record<string, string | number>): string => fillNotifTemplate(t(`notiftext.approval_workflow_step.${key}`), vars);
  const parts = [
    was && was !== text ? say('instruction_changed', { text: shown(text), before: shown(was) })
      : text ? say('instruction', { text: shown(text) }) : '',
    step.retry?.max ? say('retries', { n: step.retry.max }) : '',
  ];
  return parts.filter(Boolean).map(s => `${s} `).join('');
}
