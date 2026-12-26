/**
 * @file test/unit/atelier-ai-person.test.ts
 * @description What the four AI blocks of the Atelier kit (aide, aiTask, aiChat, decision) hold when the
 *   signed-in person changes on the open page: nothing of the person who left stays on the screen or goes
 *   into the next call, a call that lands late draws nothing and calls no app function, a person who signs
 *   in where nobody was signed in keeps what is there, and a renewed session changes nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-ai-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: () => void;
let aide: any, aiTask: any, aiChat: any, decision: any;
let ghii = '';
let heard: Record<string, Array<() => void>> = {};
/** Every call that reached a model or the node, by name. */
let sent: Array<{ op: string; args: any; who: string }> = [];
/** The calls that wait: a test answers each when it wants. */
let waiting: Array<{ ok: (v: any) => void; no: (e: any) => void }> = [];
let hold = false;

/** The stub of the browser that installGlobals() sets up: this project has no DOM types for tests. */
const g = globalThis as any;
const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const part = (root: any, name: string) => all(root).filter((n) => n.attrs?.['data-ak-part'] === name);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = g.document.createElement('div'); g.document.body.appendChild(h); return h as any; };
const type = (box: any, text: string) => { box.value = text; box.dispatchEvent({ type: 'input', bubbles: true }); };
const button = (root: any, words: string) => all(root).find((n) => n.tagName === 'BUTTON' && n.textContent === words);

/** Another person, or nobody, is signed in: the events of the auth library, in its order. */
async function become(next: string) {
  const left = ghii;
  if (left && left !== next) { ghii = ''; (heard.logout || []).slice().forEach((f) => f()); }
  ghii = next;
  if (next) (heard.login || []).slice().forEach((f) => f());
  await settle();
}

/** One call: recorded with who was signed in, answered at once or when the test says. */
function call(op: string, args: any, answer: () => any) {
  sent.push({ op, args, who: ghii });
  if (!hold) return Promise.resolve(answer());
  return new Promise((ok, no) => { waiting.push({ ok, no }); });
}

const ANSWER = () => ({
  decision_id: 'dec_1', model: 'jev-1', answers: { urgent: { type: 'noul', value: 0.2 } }, passed: { urgent: false },
  provider: { id: 'typesafe', kind: 'hosted', chosen_by: 'owner' },
});

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  // The stub writes on its events, which the runtime's own Event refuses.
  vi.stubGlobal('Event', class { type: string; bubbles: boolean; constructor(t: string, o?: any) { this.type = t; this.bubbles = !!o?.bubbles; } });
  g.window.AIMEAT = {};
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ aide } = await import('../../src/static/sdk-libs/atelier/aide.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ aiTask } = await import('../../src/static/sdk-libs/atelier/ai-task.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ aiChat } = await import('../../src/static/sdk-libs/atelier/ai-chat.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ decision } = await import('../../src/static/sdk-libs/atelier/decision.js'));
});
afterAll(() => { vi.unstubAllGlobals(); restore(); });

beforeEach(() => {
  ghii = 'alice@test-node';
  heard = {};
  sent = [];
  waiting = [];
  hold = false;
  g.window.AIMEAT = {
    auth: {
      getSession: () => (ghii ? { ghii } : null),
      on: (t: string, f: any) => { (heard[t] ||= []).push(f); },
      off: (t: string, f: any) => { heard[t] = (heard[t] || []).filter((x) => x !== f); },
    },
    ai: {
      isAvailable: async () => true,
      capabilities: async () => ({ capabilities: { text: { on: true } } }),
      invalidateCache: () => {},
      complete: (o: any) => call('complete', o, () => ({ content: 'Answer to ' + ghii, model: 'm' })),
      completeJson: (o: any) => call('completeJson', o, () => ({ data: { parsed: { reply: 'Reply to ' + ghii } } })),
    },
    decide: {
      isAvailable: async () => true,
      settingsUrl: () => 'https://node.test/settings',
      ask: (state: any, questions: any) => call('ask', { state, questions }, ANSWER),
      rule: (id: string) => call('rule', id, () => ({ id, thresholds: {}, ask: (state: any) => call('ruleAsk', { state }, ANSWER) })),
      review: (id: string, outcome: string) => call('review', { id, outcome }, () => ({ ok: true })),
      decisions: (q: any) => call('decisions', q, () => ({ id: q.id, createdAt: '2026-12-01T10:00:00.000Z', record: { answers: ANSWER().answers, subject: 'Read by ' + ghii } })),
    },
  };
});

describe('aiChat', () => {
  const start = async (more?: any) => {
    const h = host();
    const chat = aiChat({ target: h, appId: 'my-app', context: 'The document.', ...more });
    await settle();
    return { h, chat };
  };

  it('starts empty for another person, and does not hand the app an empty conversation', async () => {
    const onTurn = vi.fn();
    const { h, chat } = await start({ onTurn });
    await chat.ask('Private question of Alice');
    expect(onTurn).toHaveBeenCalledTimes(1);
    type(part(h, 'input')[0], 'Half a question of Alice');
    await become('');
    expect(h.textContent).not.toContain('Private question of Alice');
    await become('bob@test-node');
    expect(h.textContent).not.toContain('Alice');
    expect(part(h, 'input')[0].value).toBe('');
    expect(onTurn).toHaveBeenCalledTimes(1);
    await chat.ask('Question of Bob');
    expect(sent[sent.length - 1].args.prompt).not.toContain('Alice');
    expect(onTurn.mock.calls[1][0]).toHaveLength(2);
    chat.destroy();
  });

  it('draws nothing and calls no app function when the call of the person who left lands, or fails', async () => {
    const onTurn = vi.fn();
    const { h, chat } = await start({ onTurn });
    for (const end of [(w: any) => w.ok({ content: 'Late answer' }), (w: any) => w.no(new Error('late failure'))]) {
      ghii = 'alice@test-node';
      (heard.login || []).slice().forEach((f) => f());
      await settle();
      hold = true;
      const asked = chat.ask('Private question of Alice');
      await settle();
      await become('bob@test-node');
      expect(part(h, 'send')[0].classList.contains('ak-busy')).toBe(false);
      end(waiting.pop());
      expect(await asked).toBeNull();
      await settle();
      expect(h.textContent).not.toMatch(/Late answer|late failure|Alice/);
      expect(part(h, 'input')[0].value).toBe('');
    }
    expect(onTurn).not.toHaveBeenCalled();
    hold = false;
    await chat.ask('Question of Bob');
    expect(onTurn).toHaveBeenCalledTimes(1);
    chat.destroy();
  });

  it('keeps the conversation over a renewed session, and for a guest who signs in', async () => {
    const { h, chat } = await start();
    await chat.ask('Question of Alice');
    (heard.login || []).slice().forEach((f) => f());
    await settle();
    expect(h.textContent).toContain('Question of Alice');
    chat.destroy();
    ghii = '';
    const kept = await start({ history: [{ role: 'user', content: 'Written as a guest' }] });
    await become('bob@test-node');
    expect(kept.h.textContent).toContain('Written as a guest');
    kept.chat.destroy();
    expect(heard.login).toEqual([]);
  });
});

describe('aiTask', () => {
  const start = async (more?: any) => {
    const h = host();
    const task = aiTask({ target: h, appId: 'my-app', prompt: (t: string) => 'P:' + t, ...more });
    await settle();
    return { h, task };
  };

  it('takes the text and the answer away, and a late answer reaches neither the screen nor the app', async () => {
    const onResult = vi.fn();
    const { h, task } = await start({ onResult });
    await task.run('Private text of Alice');
    expect(onResult).toHaveBeenCalledTimes(1);
    hold = true;
    const late = task.run('Private text of Alice');
    await settle();
    await become('bob@test-node');
    expect(part(h, 'input')[0].value).toBe('');
    waiting[0].ok({ content: 'Late answer' });
    expect(await late).toBeNull();
    await settle();
    expect(h.textContent).not.toMatch(/Late answer|Alice/i);
    expect(onResult).toHaveBeenCalledTimes(1);
    hold = false;
    expect((await task.run('Text of Bob')).content).toBe('Answer to bob@test-node');
    expect(sent[sent.length - 1].args.prompt).toBe('P:Text of Bob');
    task.destroy();
  });

  it('keeps the text and the shown result when a guest signs in, and over a renewed session', async () => {
    ghii = '';
    const { h, task } = await start({ copyPrompt: true, result: { content: 'Shown to the guest' } });
    type(part(h, 'input')[0], 'Written as a guest');
    await become('alice@test-node');
    expect(part(h, 'input')[0].value).toBe('Written as a guest');
    expect(h.textContent).toContain('Shown to the guest');
    (heard.login || []).slice().forEach((f) => f());
    await settle();
    expect(h.textContent).toContain('Shown to the guest');
    task.destroy();
  });
});

describe('decision', () => {
  const QUESTIONS = { urgent: { type: 'noul', prompt: 'Urgent?' } };
  const start = async (more?: any) => {
    const h = host();
    const d = decision({ target: h, appId: 'mail', questions: QUESTIONS, ...more });
    await settle();
    return { h, d, state: () => part(h, 'root')[0].attrs['data-ak-state'] };
  };

  it('takes the answer and the text of the person who left away; what the app set stays', async () => {
    const { d, state } = await start();
    await d.ask('Mail of Alice');
    expect(state()).toBe('answered');
    await become('bob@test-node');
    expect(state()).toBe('empty');
    d.destroy();
    const own = await start({ state: 'A text of the app' });
    await own.d.ask('Mail of Bob');
    await become('alice@test-node');
    expect(own.state()).toBe('ready');
    await own.d.ask();
    expect(sent[sent.length - 1].args.state).toBe('A text of the app');
    own.d.destroy();
  });

  it('a late answer reaches neither the screen nor onOutcome, and a rule does not run for the next person', async () => {
    const onOutcome = vi.fn();
    const { d, state } = await start({ onOutcome });
    hold = true;
    const late = d.ask('Mail of Alice');
    await settle();
    await become('bob@test-node');
    waiting[0].ok(ANSWER());
    expect(await late).toBeNull();
    await settle();
    expect(state()).toBe('empty');
    expect(onOutcome).not.toHaveBeenCalled();
    d.destroy();

    const rule = await start({ rule: 'urgent-mail', questions: undefined });
    const asked = rule.d.ask('Mail of Bob');
    await settle();
    await become('carol@test-node');
    hold = false;
    waiting[1].ok({ thresholds: {}, ask: (s: any) => call('ruleAsk', { state: s }, ANSWER) });
    expect(await asked).toBeNull();
    expect(sent.filter((c) => c.op === 'ruleAsk')).toEqual([]);
    rule.d.destroy();
  });

  it('a review that lands late calls no app function', async () => {
    const onOutcome = vi.fn();
    const { h, d } = await start({ onOutcome });
    await d.ask('Mail of Alice');
    expect(onOutcome).toHaveBeenCalledTimes(1);
    hold = true;
    part(h, 'confirm')[0].dispatchEvent({ type: 'click', bubbles: true });
    await settle();
    await become('bob@test-node');
    waiting[0].ok({ ok: true });
    await settle();
    expect(onOutcome).toHaveBeenCalledTimes(1);
    expect(part(h, 'recorded')).toEqual([]);
    d.destroy();
  });

  it('reads a stored decision again as the person who is signed in now', async () => {
    const { h, d } = await start({ decisionId: 'dec_9', questions: undefined });
    expect(h.textContent).toContain('Read by alice@test-node');
    await become('bob@test-node');
    expect(h.textContent).not.toContain('Read by alice@test-node');
    expect(h.textContent).toContain('Read by bob@test-node');
    d.destroy();
  });

  it('keeps the answer over a renewed session', async () => {
    const { d, state } = await start();
    await d.ask('Mail of Alice');
    (heard.login || []).slice().forEach((f) => f());
    await settle();
    expect(state()).toBe('answered');
    d.destroy();
    expect(heard.login).toEqual([]);
  });
});

describe('aide', () => {
  const start = (more?: any) => {
    const h = host();
    return { h, a: aide({ target: h, appName: 'Errands', intro: 'Hello.', ...more }) };
  };
  const ask = async (h: any, text: string) => {
    h.querySelector('textarea').value = text;
    button(h, 'Send').dispatchEvent({ type: 'click', bubbles: true });
    await settle();
  };

  it('starts a new conversation for another person: no earlier turn, and the first call asks about the spend', async () => {
    const { h, a } = start();
    await ask(h, 'Private question of Alice');
    await ask(h, 'Second question of Alice');
    expect(sent.map((c) => c.args.confirm)).toEqual([true, false]);
    expect(sent[1].args.prompt).toContain('Private question of Alice');
    h.querySelector('textarea').value = 'Half a question of Alice';
    await become('bob@test-node');
    expect(h.textContent).not.toMatch(/Alice/i);
    expect(h.textContent).toContain('Hello.');
    expect(h.querySelector('textarea').value).toBe('');
    await ask(h, 'Question of Bob');
    expect(sent[2].args.prompt).not.toMatch(/of Alice/);
    expect(sent[2].args.confirm).toBe(true);
    a.destroy();
    expect(heard.login).toEqual([]);
  });

  it('a late answer draws nothing, and a question whose sources are still read is not sent for the next person', async () => {
    const { h, a } = start();
    hold = true;
    await ask(h, 'Private question of Alice');
    await become('bob@test-node');
    waiting[0].ok({ data: { parsed: { reply: 'Late reply' } } });
    await settle();
    expect(h.textContent).not.toContain('Late reply');
    hold = false;
    await ask(h, 'Question of Bob');
    expect(sent[1].args.confirm).toBe(true);
    expect(sent[1].args.prompt).not.toContain('Late reply');
    a.destroy();

    let read: (v: any) => void = () => {};
    const slow = start({ sources: { notes: () => new Promise((ok) => { read = ok; }) } });
    const before = sent.length;
    await ask(slow.h, 'Question of Bob');
    await become('carol@test-node');
    read([{ id: 1, title: 'Note of Bob' }]);
    await settle();
    expect(sent.length).toBe(before);
    slow.a.destroy();
  });

  it('a proposal of the person who left cannot be run', async () => {
    const run = vi.fn();
    g.window.AIMEAT.ai.completeJson = async () => ({ data: { parsed: { reply: 'I can.', action: { id: 'drop' } } } });
    const { h, a } = start({ actions: [{ id: 'drop', summary: 'Remove it', run }] });
    await ask(h, 'Remove it');
    const press = button(h, 'Run');
    await become('bob@test-node');
    press.dispatchEvent({ type: 'click', bubbles: true });
    await settle();
    expect(run).not.toHaveBeenCalled();
    a.destroy();
  });

  it('keeps the conversation over a renewed session', async () => {
    const { h, a } = start();
    await ask(h, 'Question of Alice');
    (heard.login || []).slice().forEach((f) => f());
    await settle();
    expect(h.textContent).toContain('Question of Alice');
    a.destroy();
  });
});
