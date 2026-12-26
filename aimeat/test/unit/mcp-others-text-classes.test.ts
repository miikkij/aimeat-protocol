/**
 * @file mcp-others-text-classes.test.ts
 * @description The class (`othersText`) of single catalogue entries, read through the wrapper that puts
 *   the notice on an answer: a tool that answers another account's offering, package, question, message or
 *   recording says that the text is data, and the caller's own answer stays without the notice.
 * @structure what each tool answers · part `book` of the handbook · who wrote a workflow step's task
 * @usage pnpm exec vitest run test/unit/mcp-others-text-classes.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { withOthersTextNotice, OTHERS_TEXT_URI } from '../../src/mcp/others-text-notice.js';
import { taskWriter } from '../../src/mcp/others-text-writers.js';

const ALICE = 'alice@node-1';
type Handler = (input: unknown) => Promise<{ content: Array<{ type: string; resource?: { uri: string } }> }>;

/** Whether the answer of this tool carries the notice, for alice. */
async function marked(name: string, payload: unknown, input: Record<string, unknown> = {}): Promise<boolean> {
  let wrapped: Handler | undefined;
  const register = withOthersTextNotice((...args: unknown[]) => { wrapped = args[args.length - 1] as Handler; }, { owner: () => ALICE });
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  register(name, { description: 'x' }, async () => ({ content: [{ type: 'text', text }] }));
  const { content } = await wrapped!(input);
  return content.some(b => b.resource?.uri === OTHERS_TEXT_URI);
}

describe('an answer with another account\'s text carries the notice', () => {
  it.each<[string, unknown]>([
    ['aimeat_exchange_need_post', { need: { id: 'n1', requesterOwner: 'alice' }, matches: [{ providerOwner: 'bob', title: 'x', description: 'x' }] }],
    ['aimeat_package_config_needs', { questions: [{ component: 'shop', fields: { key: { title: 'x', description: 'x' } } }] }],
    ['aimeat_package_pull', { applied: true, name: 'shop', author: 'bob', description: 'x' }],
    // The author is an account of the other node, so a name like the caller's is still another person.
    ['aimeat_package_pull', { applied: true, name: 'shop', author: 'alice', description: 'x' }],
    ['aimeat_csm', { csm: { name: 'invoice', definition: { note: 'x' } } }],
    ['aimeat_docsign_sign', { id: 'r1', title: 'x', message: 'x' }],
    ['aimeat_app_organism', { bindings: [{ app: 'shop', note: 'x' }] }],
    ['aimeat_classification', { label: 'internal', history: [{ reason: 'x' }] }],
    ['aimeat_mcp_list', { servers: [{ name: 'tickets', title: 'x', description: 'x' }] }],
    ['aimeat_ai_transcribe', { text: 'x', model: 'm', seconds: 4 }],
  ])('%s', async (name, payload) => {
    expect(await marked(name, payload)).toBe(true);
  });
});

describe('an answer with nothing from another account does not', () => {
  it.each<[string, unknown]>([
    ['aimeat_exchange_need_post', { need: { id: 'n1', requesterOwner: 'alice', title: 'x' }, matches: [] }],
    ['aimeat_mcp_list', { servers: [], registry_only: false }],
    ['aimeat_ai_job_get', { id: 'j1', owner: ALICE, state: 'done', result_key: 'notes.talk' }],
  ])('%s', async (name, payload) => {
    expect(await marked(name, payload)).toBe(false);
  });
});

describe('the handbook', () => {
  it.each(['build-app-atelier/book', 'build-app/book'])('%s lists parts other people published', async tier => {
    expect(await marked('aimeat_handbook_get', '## What the Design Book holds', { tier })).toBe(true);
  });

  it.each([{}, { tier: 'build-app-atelier' }, { tier: 'build-app-atelier/libraries' }, { tier: 'tier1' }, { tier: 'features' }, { module: 'tasks' }])(
    '%j is the node\'s own text', async input => {
      expect(await marked('aimeat_handbook_get', '# Handbook', input)).toBe(false);
      expect(await marked('aimeat_handbook_get', { id: 'tier-1', name: 'Tier 1', content: '# Handbook' }, input)).toBe(false);
    });
});

describe('who wrote a workflow step\'s task', () => {
  const step = [{ name: 'workflow-run', value: 'wf/r1', type: 'text' as const }, { name: 'var.topic', value: 'text', type: 'text' as const }];

  it('a step of a workspace workflow can carry another member\'s words, also for the member who holds the run', () => {
    const holder = (value: string) => [...step, { name: 'workflow-holder', value, type: 'text' as const }];
    expect(taskWriter({ ownerGaii: 'bob@node-1', scope: holder(ALICE) })).toBeNull();
    expect(taskWriter({ ownerGaii: ALICE, scope: holder(ALICE) })).toBeNull();
  });

  it('a step of a person\'s own workflow is theirs, and a task someone ordered is that person\'s', () => {
    expect(taskWriter({ ownerGaii: ALICE, scope: step })).toBe(ALICE);
    expect(taskWriter({ ownerGaii: ALICE, createdBy: 'bob@node-1', scope: step })).toBe('bob@node-1');
  });
});
