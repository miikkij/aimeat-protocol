/**
 * @file public/views/profile/workflows/templates.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ready-made workspace workflows a person installs from the Workflows page: an
 *   approval chain, a weekly digest and the handling of incoming rows. Installing one opens the
 *   form with the template's steps, in the workspace the page lists; the person names who does each
 *   step and saves it as a draft, which a manager publishes. A template names no doer and writes
 *   only into the workspace's own workflow data space (shared.workflow-data), which the save
 *   declares when the workspace has none. The questions are written in the language the page is in
 *   when the template is installed, because they become the workflow's own text.
 * @structure workflowTemplates(where) → [{ id, title, body, def }]
 * @usage import { workflowTemplates } from './templates.js';
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial: three templates.
 */
import { c } from './frame.js';

const P = (key, vars) => c('team.tpl.' + key, vars);

/**
 * The templates for one workspace. Their keys are that workspace's own, so they are built for it.
 * @param {{ organism: string, ws: string }} where
 */
export function workflowTemplates(where) {
  const key = (id) => `organism.${where.organism}.w.${where.ws}.shared.workflow-data.${id}`;
  const picked = (k, pick) => ({ kind: 'deterministic', key: key(k), op: 'json_field', path: 'pick', equals: pick });
  const question = (id, after, work, prompt, options, answer, more = {}) => ({
    id, ...(after ? { after: [after] } : {}), description: more.description, required_to_function: 'none', timeout_min: more.timeout || 2880,
    ...(more.when ? { when: more.when } : {}),
    action: { kind: 'human-input', work, question: { prompt, options }, answer_to_key: key(answer), ...(more.about ? { about_key: key(more.about) } : {}) },
  });
  return [
    {
      id: 'hyvaksyntaketju', title: P('approval.title'), body: P('approval.body'),
      def: {
        id: 'hyvaksyntaketju', title: P('approval.title'), description: P('approval.body'), trigger: { kind: 'manual' }, on_step_fail: 'inspect',
        vars: [{ name: 'asia', type: 'string', description: P('approval.var'), default: '' }],
        steps: [
          question('hyvaksynta', null, 'approve', P('approval.q'), [{ id: 'hyvaksy', label: P('approval.yes') }, { id: 'palauta', label: P('approval.back') }, { id: 'hylkaa', label: P('approval.no') }], 'hyvaksynta-{run}', { description: P('approval.step1'), timeout: 5760 }),
          question('toteuta', 'hyvaksynta', 'do', P('approval.doQ'), [{ id: 'tehty', label: P('done') }], 'toteutus-{run}', { description: P('approval.step2'), when: picked('hyvaksynta-{run}', 'hyvaksy') }),
          question('korjaa', 'hyvaksynta', 'do', P('approval.fixQ'), [{ id: 'korjattu', label: P('done') }], 'korjaus-{run}', { description: P('approval.step3'), when: picked('hyvaksynta-{run}', 'palauta') }),
        ],
      },
    },
    {
      id: 'viikkokooste', title: P('digest.title'), body: P('digest.body'),
      def: {
        id: 'viikkokooste', title: P('digest.title'), description: P('digest.body'), trigger: { kind: 'schedule', cron: '0 8 * * 1', timezone: 'Europe/Helsinki' }, on_step_fail: 'inspect',
        vars: [], maxCostUsd: 0.5,
        steps: [
          { id: 'kooste', description: P('digest.step1'), required_to_function: 'none', timeout_min: 15, action: { kind: 'ai', prompt: P('digest.prompt'), result_to_key: key('kooste-{date}') } },
          question('julkaisu', 'kooste', 'approve', P('digest.q'), [{ id: 'julkaise', label: P('digest.yes') }, { id: 'ei', label: P('digest.no') }], 'kooste-paatos-{date}', { description: P('digest.step2'), about: 'kooste-{date}' }),
        ],
      },
    },
    {
      id: 'saapuva-rivi', title: P('rows.title'), body: P('rows.body'),
      def: {
        id: 'saapuva-rivi', title: P('rows.title'), description: P('rows.body'), on_step_fail: 'inspect', vars: [],
        trigger: { kind: 'event', on: 'workspace.rows', match: { organism: where.organism, workspace: where.ws } },
        steps: [
          question('kasittele', null, 'do', P('rows.q'), [{ id: 'tehty', label: P('done') }], 'kasitelty-{event_row_id}', { description: P('rows.step1') }),
        ],
      },
    },
  ];
}
