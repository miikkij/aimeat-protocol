/**
 * @file src/services/matters/act.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One call for every act on a shared matter that exists: which function an action runs,
 *   and the matter as the caller reads it afterwards. POST /v1/matters/{id}/act and the MCP tool
 *   aimeat_matter both call actOnMatter, so an action exists on both or on neither.
 * @structure actOnMatter(deps, caller, id, action, body) · startAndRead
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { CallerContext } from '../caller-context.js';
import { MATTER_ACTS, type MatterAct } from '../../models/matter-schemas.js';
import {
  addPoints, agree, answerPoint, joinMatter, leaveMatter, propose, returnProposal, sendWork, setTaskDone, startMatter, withdrawPoint,
  writeNote,
} from './internal/actions.js';
import { matterView, readMatter } from './view.js';
import { MatterRefusal, type Matter, type MatterDeps } from './types.js';

type Body = Record<string, unknown>;
type Act = (deps: MatterDeps, caller: CallerContext, id: string, body: Body) => Promise<Matter>;

const RUN: Record<MatterAct, Act> = {
  join: joinMatter,
  add: addPoints,
  answer: answerPoint,
  withdraw: withdrawPoint,
  propose,
  send: sendWork,
  agree,
  return: returnProposal,
  task_done: setTaskDone,
  note: writeNote,
  leave: leaveMatter,
};

export async function actOnMatter(deps: MatterDeps, caller: CallerContext, id: string, action: string, body: Body) {
  if (!(MATTER_ACTS as readonly string[]).includes(action)) throw new MatterRefusal(400, 'INVALID_INPUT', `action is one of ${MATTER_ACTS.join(', ')}.`);
  const m = await RUN[action as MatterAct](deps, caller, id, body);
  // Somebody who left or said no reads the matter no more, so the answer is what happened to it.
  if (action === 'leave') return { id: m.id, title: m.title, state: m.state, ended: m.ended };
  return readMatter(deps, caller, id);
}

export async function startAndRead(deps: MatterDeps, caller: CallerContext, body: Body) {
  const m = await startMatter(deps, caller, body);
  return matterView(deps, caller, m, typeof body.note === 'string' ? body.note.trim() : '');
}
