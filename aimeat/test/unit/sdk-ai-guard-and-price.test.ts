/**
 * @file test/unit/sdk-ai-guard-and-price.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every paid call of AIMEAT.ai passes the spend guard, and the confirm dialog tells the price
 *   of the model that the call names:
 *     - job.start() and fn() ask when `confirm` is given, and two equal calls at the same moment are one;
 *     - image() and speak() show the price of the named model, and say that the price is not known when it is
 *       not; a call that names nothing shows what it showed;
 *     - a list that arrives after another person signed in is not kept for that person;
 *     - stream() and speak() send `provider` and `fallback`, as complete() does.
 * @version-history
 *   v1.1.0 - 2026-12-26 - stream() and speak() send `provider` and `fallback` (decision of 2026-12-26).
 *     The two tests of the console line that said they were not sent are replaced.
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 56).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Body = Record<string, any>;
const g = globalThis as any;
let calls: Array<{ path: string; body: Body | undefined }>;
let routes: Record<string, () => unknown>;
let session: Body;
let dialogs: any[];
let lang: string;
let heard: Record<string, Array<() => void>>;
let ai: Body;

const person = (ghii: string) => ({ jwt: 'test', ghii, fetch: async (path: string, opts: RequestInit = {}) => {
  calls.push({ path, body: opts.body ? JSON.parse(String(opts.body)) as Body : undefined });
  const answer = routes[path.split('?')[0]!];
  if (!answer) return { ok: false, error: { code: 'NOT_FOUND', message: path } };
  return answer();
} });

/** One element, with the parts of the dialog the library asks for by class. */
function el(): any {
  const parts: Record<string, any> = {};
  const on: Record<string, Array<(e: any) => void>> = {};
  return {
    style: {}, innerHTML: '', className: '', checked: false, disabled: false,
    setAttribute() {}, focus() {}, close() {}, showModal() {}, appendChild() {},
    addEventListener(t: string, fn: any) { (on[t] ??= []).push(fn); },
    click() { for (const fn of on.click ?? []) fn({ target: this }); },
    querySelector(sel: string) { return (parts[sel] ??= el()); },
    remove() { dialogs = dialogs.filter(d => d !== this); },
  };
}

/** The dialog the call opened, or undefined after a pause long enough for every read before it. */
async function dialog(): Promise<any> {
  for (let i = 0; i < 20 && !dialogs.length; i++) await new Promise(r => setTimeout(r, 0));
  return dialogs[0];
}
const press = (d: any, which: 'ok' | 'cancel') => d.querySelector(`.aim-spend-${which}`).click();
/** The text of the price line. */
const priceLine = (d: any) => /aim-spend-meta">(.*?)<\/p>/.exec(d.innerHTML)?.[1]?.replace(/<[^>]+>/g, '') ?? '';

beforeEach(async () => {
  calls = [];
  dialogs = [];
  heard = {};
  lang = 'en';
  session = person('alice@node.test');
  let jobs = 0;
  let runs = 0;
  routes = {
    '/v1/ai/jobs': () => ({ ok: true, data: { job_id: `job-${++jobs}`, state: 'queued', queue_position: 1 } }),
    '/v1/capabilities/aifn%3Abob%2Frate/invoke': () => ({ ok: true, data: { result: { score: ++runs }, function: { version: '1.0.0' } } }),
    '/v1/ai/image': () => ({ ok: true, data: { url: 'https://node.test/p.png' } }),
    '/v1/ai/speak': () => ({ ok: true, data: { storage_key: 'clip' } }),
    '/v1/ai/capabilities': () => ({ ok: true, data: { capabilities: {
      image: { on: true, model: 'openrouter:small', price: { perImage: 0.04 } }, speech: { on: true, price: { speechPerChar: 0.001 } },
    } } }),
    '/v1/ai/models': () => ({ ok: true, data: { models: [
      { ref: 'openrouter:small', type: 'openrouter', id: 'small', price: { perImage: 0.04, speechPerChar: 0.001 } },
      { ref: 'openrouter:large', type: 'openrouter', id: 'large', price: { perImage: 2, speechPerChar: 0.5 } },
      { ref: 'openrouter:twin', type: 'openrouter', id: 'twin', price: { perImage: 1 } },
      { ref: 'openai:twin', type: 'openai', id: 'twin', price: { perImage: 3 } },
      { ref: 'local:free', type: 'local', id: 'free', price: null },
    ] } }),
  };
  g.location = new URL('https://shop.apps.node.test/');
  g.document = {
    readyState: 'complete', documentElement: { ...el(), lang: 'en' }, head: el(),
    body: { ...el(), appendChild(d: any) { dialogs.push(d); } },
    getElementById: () => null, createElement: el, addEventListener() {}, querySelector: () => null,
  };
  g.window = {
    __AIMEAT_SDK_CFG__: { nodeId: 'node.test', baseUrl: 'https://node.test' }, dispatchEvent() {},
    AIMEAT: { auth: { getSession: () => session, getLang: () => lang, on: (n: string, fn: () => void) => { (heard[n] ??= []).push(fn); } } },
  };
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/ai/index.js');
  ai = g.window.AIMEAT.ai;
});
afterEach(() => { vi.restoreAllMocks(); });

const sent = (path: string) => calls.filter(c => c.path.split('?')[0] === path);
const FN = '/v1/capabilities/aifn%3Abob%2Frate/invoke';

describe('job.start() and fn() pass the spend guard', () => {
  const job = { prompt: 'a long report', result_key: 'report.latest', app_id: 'shop' };

  it('two equal calls at the same moment start one job, and run one function', async () => {
    const [a, b] = await Promise.all([ai.job.start(job), ai.job.start({ ...job })]);
    expect([a.job_id, b.job_id]).toEqual(['job-1', 'job-1']);
    expect(sent('/v1/ai/jobs')).toHaveLength(1);
    const [x, y] = await Promise.all([ai.fn('aifn:bob/rate', { text: 'offer' }), ai.fn('aifn:bob/rate', { text: 'offer' })]);
    expect([x.output, y.output]).toEqual([{ score: 1 }, { score: 1 }]);
    expect(sent(FN)).toHaveLength(1);
  });

  it('another result key, another input and allowDuplicate are calls of their own', async () => {
    await Promise.all([ai.job.start(job), ai.job.start({ ...job, result_key: 'report.second' })]);
    await Promise.all([ai.job.start({ ...job, allowDuplicate: true }), ai.job.start({ ...job, allowDuplicate: true })]);
    expect(sent('/v1/ai/jobs')).toHaveLength(4);
    await Promise.all([ai.fn('aifn:bob/rate', { text: 'a' }), ai.fn('aifn:bob/rate', { text: 'b' }), ai.fn('aifn:bob/rate', { text: 'a' }, { version: '1.0.0' })]);
    expect(sent(FN)).toHaveLength(3);
  });

  it('confirm asks first: Cancel sends nothing, Continue sends the call without the guard\'s own fields', async () => {
    const no = ai.job.start({ ...job, confirm: true }).catch((e: any) => e);
    press(await dialog(), 'cancel');
    expect((await no).code).toBe('SPEND_CANCELLED');
    expect(sent('/v1/ai/jobs')).toHaveLength(0);
    const noFn = ai.fn('aifn:bob/rate', { text: 'offer' }, { confirm: true }).catch((e: any) => e);
    press(await dialog(), 'cancel');
    expect((await noFn).code).toBe('SPEND_CANCELLED');
    expect(sent(FN)).toHaveLength(0);

    const yes = ai.job.start({ ...job, confirm: true });
    press(await dialog(), 'ok');
    expect((await yes).job_id).toBe('job-1');
    const yesFn = ai.fn('aifn:bob/rate', { text: 'offer' }, { confirm: true, version: '1.0.0' });
    press(await dialog(), 'ok');
    expect(await yesFn).toEqual({ output: { score: 1 }, version: '1.0.0', cached: false });
    expect(sent('/v1/ai/jobs')[0]!.body).toEqual(job);
    expect(sent(FN)[0]!.body).toEqual({ input: { text: 'offer' }, version: '1.0.0' });
  });

  it('a refused job says why, and can be tried again', async () => {
    routes['/v1/ai/jobs'] = () => ({ ok: false, error: { code: 'AI_JOB_QUEUE_FULL', retry_after_s: 5 } });
    for (let i = 0; i < 2; i++) await expect(ai.job.start(job)).rejects.toMatchObject({ code: 'AI_JOB_QUEUE_FULL', retryAfterSeconds: 5 });
    expect(sent('/v1/ai/jobs')).toHaveLength(2);
  });
});

describe('the price in the confirm dialog', () => {
  /** The price line that a call shows; the person cancels. */
  async function shown(call: () => Promise<any>): Promise<string> {
    const p = call().catch((e: any) => e);
    const d = await dialog();
    const line = priceLine(d);
    press(d, 'cancel');
    expect((await p).code).toBe('SPEND_CANCELLED');
    return line;
  }
  const image = (o: Body) => shown(() => ai.image({ prompt: 'a cat', app_id: 'shop', confirm: true, ...o }));
  const speak = (o: Body) => shown(() => ai.speak({ input: 'Hello!', app_id: 'shop', store: true, confirm: true, ...o }));

  it('a call that names nothing shows the price of the usual model', async () => {
    expect(await image({})).toContain('~$0.04');
    expect(await speak({})).toContain('~$0.0060');
  });

  it('a named model shows its own price, by ref or by id', async () => {
    expect(await image({ model: 'openrouter:large' })).toContain('~$2.00');
    expect(await image({ model: 'large' })).toContain('~$2.00');
    expect(await speak({ model: 'large' })).toContain('~$3.00');
  });

  it('one id at two providers shows a price only when the call names the provider', async () => {
    expect(await image({ model: 'twin' })).toContain('The price is not known.');
    expect(await image({ model: 'twin', provider: 'openai' })).toContain('~$3.00');
  });

  it('a provider or a role alone, a model without a price and an unknown model say that the price is not known', async () => {
    for (const o of [{ provider: 'openai' }, { role: 'artist' }, { model: 'local:free' }, { model: 'nobody:knows' }]) {
      const line = await image(o);
      expect(line, JSON.stringify(o)).toContain('The price is not known.');
      expect(line).not.toContain('$');
    }
    expect(await speak({ role: 'reader' })).toContain('The price is not known.');
    routes['/v1/ai/models'] = () => ({ ok: false, error: { code: 'RATE_LIMITED', message: 'too many' } });
    g.window.AIMEAT.ai.invalidateCache();
    expect(await image({ model: 'large' })).toContain('The price is not known.');
  });

  it('says it in the person\'s language', async () => {
    lang = 'fi';
    expect(await image({ role: 'artist' })).toContain('Hinta ei ole tiedossa.');
    lang = 'es';
    expect(await image({ role: 'artist' })).toContain('No se conoce el precio.');
  });

  it('the app\'s own estimate wins', async () => {
    expect(await image({ model: 'large', confirm: { estimate: 'one credit' } })).toContain('one credit');
  });
});

describe('a list that arrives after the person changed', () => {
  const reads: Array<[string, string, () => Promise<unknown>, (who: string) => unknown]> = [
    ['capabilities()', '/v1/ai/capabilities', () => ai.capabilities({ app_id: 'shop' }), who => ({ capabilities: { of: who } })],
    ['models()', '/v1/ai/models', () => ai.models({ capability: 'image' }), who => ({ models: [{ ref: `openai:${who}` }] })],
  ];
  for (const [name, path, read, data] of reads) {
    it(`${name}: the next person reads their own`, async () => {
      let end: (v: unknown) => void = () => {};
      routes[path] = () => new Promise(r => { end = r; });
      const late = read();
      session = person('bob@node.test');
      for (const fn of heard.login ?? []) fn();
      end({ ok: true, data: data('alice') });
      expect(JSON.stringify(await late), 'the call of the first person gets its answer').toContain('alice');
      routes[path] = () => ({ ok: true, data: data('bob') });
      expect(JSON.stringify(await read())).toContain('bob');
      await read();
      expect(sent(path), 'the answer of the person signed in is kept').toHaveLength(2);
    });
  }

  it('isAvailable(): the next person reads their own', async () => {
    let end: (v: unknown) => void = () => {};
    routes['/v1/ai/available'] = () => new Promise(r => { end = r; });
    const late = ai.isAvailable();
    session = person('bob@node.test');
    for (const fn of heard.login ?? []) fn();
    end({ ok: true, data: { available: true } });
    expect(await late).toBe(true);
    routes['/v1/ai/available'] = () => ({ ok: true, data: { available: false } });
    expect(await ai.isAvailable()).toBe(false);
  });
});

describe('stream() and speak() send provider and fallback', () => {
  /** The bodies the two calls send with these options, in the order stream(), speak(), speak() to a file. */
  async function bodies(o: Body): Promise<Body[]> {
    const streamed: Body[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      streamed.push(JSON.parse(init.body) as Body);
      return new Response('{"type":"text","text":"Hi"}\n{"type":"done"}\n', { status: 200 });
    });
    await ai.stream({ prompt: 'Hello?', app_id: 'shop', ...o });
    await ai.speak({ input: 'Hello!', app_id: 'shop', ...o });
    vi.unstubAllGlobals();
    await ai.speak({ input: 'Hello!', app_id: 'shop', store: true, ...o });
    return [...streamed, sent('/v1/ai/speak').at(-1)!.body!];
  }

  it('each option reaches the request, and nothing is said in the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const o of [{ provider: 'openai', fallback: false }, { fallback: true }, { provider: 'my-own' }]) {
      const all = await bodies(o);
      expect(all).toHaveLength(3);
      for (const body of all) expect({ provider: body.provider, fallback: body.fallback }).toEqual({ provider: undefined, fallback: undefined, ...o });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('a call without them, or with a value that says nothing, sends neither', async () => {
    for (const o of [{}, { provider: '', fallback: null }]) {
      for (const body of await bodies(o)) {
        expect(body).not.toHaveProperty('provider');
        expect(body).not.toHaveProperty('fallback');
      }
    }
  });

  it('the same words to two providers, or with another fallback, are two calls; the same call twice is one', async () => {
    const say = (o: Body) => ai.speak({ input: 'Hello!', store: true, ...o });
    await Promise.all([say({ provider: 'openai' }), say({ provider: 'local' }), say({ provider: 'openai' }), say({}), say({ fallback: false })]);
    expect(sent('/v1/ai/speak')).toHaveLength(4);
    const replies: Body[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => { replies.push(JSON.parse(init.body) as Body); return new Response('{"type":"done"}\n', { status: 200 }); });
    const ask = (o: Body) => ai.stream({ prompt: 'Hello?', ...o });
    await Promise.all([ask({ provider: 'openai' }), ask({ provider: 'local' }), ask({ provider: 'openai' }), ask({}), ask({ fallback: false })]);
    vi.unstubAllGlobals();
    expect(replies).toHaveLength(4);
  });

  it('the confirm dialog of speak() shows the price at the named provider', async () => {
    routes['/v1/ai/models'] = () => ({ ok: true, data: { models: [
      { ref: 'openrouter:twin', type: 'openrouter', id: 'twin', price: { speechPerChar: 0.5 } }, { ref: 'openai:twin', type: 'openai', id: 'twin', price: { speechPerChar: 1 } },
    ] } });
    const call = ai.speak({ input: 'Hello!', store: true, confirm: true, model: 'twin', provider: 'openai' });
    const d = await dialog();
    expect(priceLine(d)).toContain('~$6.00');
    press(d, 'ok');
    await call;
    expect(sent('/v1/ai/speak')[0]!.body).toMatchObject({ model: 'twin', provider: 'openai' });
  });
});
