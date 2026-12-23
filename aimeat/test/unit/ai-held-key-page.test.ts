/**
 * @file test/unit/ai-held-key-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the AI models page and the home feed say about a key the node does not send since the
 *   provider's address changed (auth.key_held of GET /v1/ai/providers), and what the page asks the node to
 *   do about it: the words of a provider's row, the connection's settings, the allow action, the removal of
 *   a held key with its connection, and the feed's rows of a key or settings change. The words are read from
 *   the real locale files.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-held-key-page.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-22 — A provider of the node, and a key nothing says an address for (round 7).
 *   v1.2.0 — 2026-12-22 — The head of the AI models page, where the focus goes, and a refused AI call's words.
 *   v1.1.0 — 2026-12-22 — The decision providers' section (round 4).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, the pages of F-e3659c17ab and C8).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

type Tree = Record<string, unknown>;
const LOCALES = Object.fromEntries(['en', 'fi', 'es'].map(tag =>
  [tag, JSON.parse(readFileSync(fileURLToPath(new URL(`../../locales/${tag}.json`, import.meta.url)), 'utf8')) as Tree]));
let lang = 'en';
/** A key as the page's t() finds it: a flat key, or a path into the nested part. */
const textOf = (key: string): string => {
  const tree = LOCALES[lang]!;
  const found = tree[key] ?? key.split('.').reduce<unknown>((at, part) => (at as Tree | undefined)?.[part], tree);
  return typeof found === 'string' ? found : key;
};
const t = (key: string, vars: Record<string, unknown> = {}): string =>
  Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), textOf(key));

vi.mock('/js/i18n.js', () => ({
  t: (k: string, v?: Record<string, unknown>) => t(k, v), tOr: (k: string, f: string) => (textOf(k) === k ? f : t(k)),
  tn: (k: string) => t(k), tEn: (k: string) => k, getLocale: () => lang, onLocaleChange: () => () => {},
  localText: (v: unknown) => v,
}));
vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'owner-token' }) }));

// @ts-expect-error a browser module under public/ with no declaration file
const { keyWords, heldWords, providerIdIn, allowKeyId, keyControl, waitsForKey } = await import('../../public/views/profile/ai/held-key.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { renderPage } = await import('../../public/views/profile/ai/page.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { isKeyHeld, refusalMessage, refusalText } = await import('../../public/js/refusal-words.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { api } = await import('../../public/js/api.js');
// @ts-expect-error a browser module under public/ with no declaration file
const conn = await import('../../public/js/services/ai-connection.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { line } = await import('../../public/views/home/feed.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { providerLines, savedWords } = await import('../../public/views/profile/decide-providers.js');

const HELD = { given_for: ['alpha.test'], sends_to: ['a-long-name.inference.beta.test'], own: true, agents: [] as string[], message: '' };
const custom = (auth: Record<string, unknown>) => ({
  id: 'custom', source: 'owner', title: 'Alpha', type: 'openai-compatible', base_url: 'https://a-long-name.inference.beta.test/v1',
  auth: { type: 'key', ...auth }, capabilities: { text: { enabled: true, pool: true, model: 'm' } }, health: {},
});

beforeEach(() => { lang = 'en'; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the words of a provider\'s row', () => {
  it('a held key of the owner\'s own, an agent\'s, and both beside a key that works', () => {
    expect(keyWords(custom({ has_key: false, key_held: HELD }))).toBe('key not used: the address changed');
    const agents = { ...HELD, own: false, agents: ['scout'] };
    expect(keyWords(custom({ has_key: false, key_held: agents }))).toBe('an agent\'s key not used: the address changed');
    expect(keyWords(custom({ has_key: true, key_held: agents }))).toBe(`${textOf('aipage.pv.keySet')} · an agent's key not used: the address changed`);
    expect(keyWords(custom({ has_key: false }))).toBe(textOf('aipage.pv.keyMissing'));
    expect(keyWords(custom({ has_key: true }))).toBe(textOf('aipage.pv.keySet'));
  });

  it('the sentences name both addresses and the agents, and nothing when no key is held', () => {
    const both = heldWords({ ...HELD, agents: ['scout'] });
    expect(both).toContain('saved for alpha.test');
    expect(both).toContain('not sent to a-long-name.inference.beta.test');
    expect(both).toContain('scout');
    expect(heldWords(undefined)).toBe('');
  });

  it('a provider of the node says that an agent\'s key is held, and a key no address is known for says so', () => {
    const agents = { ...HELD, own: false, agents: ['scout'] };
    const ofNode = (auth: Record<string, unknown>) => ({ ...custom(auth), source: 'node' });
    expect(keyWords(ofNode({ has_key: true }))).toBe(textOf('aipage.pv.keyNode'));
    expect(keyWords(ofNode({ has_key: true, key_held: agents }))).toBe(`${textOf('aipage.pv.keyNode')} · an agent's key not used: the address changed`);
    for (const tag of ['en', 'fi', 'es']) {
      lang = tag;
      const words = heldWords({ ...HELD, given_for: [], agents: ['scout'] });
      expect(words).toContain('a-long-name.inference.beta.test');
      expect(words).toContain('scout');
      expect(words).not.toMatch(/[{}]|pv\.|: ,| {2}/);
    }
  });

  it('the allow button has no address in it, in any language', () => {
    for (const tag of ['en', 'fi', 'es']) {
      lang = tag;
      const label = textOf('aipage.pv.allowKey');
      expect(label).not.toMatch(/[{}]/);
      expect(label.length).toBeLessThan(30);
    }
  });

  it('finds the provider a refusal\'s settingsUrl opens', () => {
    expect(providerIdIn('/v1/profile?tab=ai&open=ai-provider-alpha')).toBe('alpha');
    expect(providerIdIn('https://node.test/v1/profile?tab=ai&open=ai-provider-alpha#x')).toBe('alpha');
    expect(providerIdIn('/v1/profile?tab=ai')).toBeNull();
    expect(providerIdIn(undefined)).toBeNull();
  });
});

describe('the Connection section and a held key', () => {
  type Call = { method: string; path: string; body: unknown };
  /** The node: the providers it lists, the agents that keep a key, and every write asked of it. */
  function node(provider: unknown, agentKeys: Tree = {}): Call[] {
    const writes: Call[] = [];
    const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: { method?: string; body?: string } = {}) => {
      const method = init.method ?? 'GET';
      if (method !== 'GET') { writes.push({ method, path, body: init.body ? JSON.parse(init.body) : undefined }); return ok({}); }
      if (path === '/v1/ai/providers') return ok({ providers: [provider] });
      if (path === '/v1/agents') return ok({ agents: [{ name: 'scout' }] });
      if (path === '/v1/agents/scout/ai-keys') return ok({ providers: agentKeys });
      return ok({});
    }));
    return writes;
  }

  it('settingsOf says a held key is not one the node sends, and names it', () => {
    expect(conn.settingsOf(custom({ has_key: false, key_held: HELD }))).toMatchObject({ hasApiKey: false, keyHeld: HELD });
    expect(conn.settingsOf(custom({ has_key: true }))).toMatchObject({ hasApiKey: true, keyHeld: null });
    expect(conn.settingsOf(null)).toMatchObject({ hasApiKey: false, keyHeld: null });
  });

  it('a connection whose key is held is the connection still, before an unused one', () => {
    const held = { ...custom({ has_key: false, key_held: HELD }), capabilities: {} };
    const unused = { ...custom({ has_key: false }), id: 'openrouter', type: 'openrouter', capabilities: {} };
    expect(conn.connectionOf({ providers: [unused, held] })?.id).toBe('custom');
  });

  it('the allow action confirms the address the screen showed', async () => {
    const p = custom({ has_key: false, key_held: HELD });
    const writes = node(p);
    await conn.allowHeldKey(p);
    expect(writes).toEqual([{ method: 'PUT', path: '/v1/ai/providers/custom/key', body: { confirm_hosts: HELD.sends_to } }]);
  });

  it('a switch to OpenRouter and a removal delete the held key when an agent keeps one of its own', async () => {
    const p = custom({ has_key: false, key_held: HELD });
    const keyGone = { method: 'DELETE', path: '/v1/ai/providers/custom/key', body: undefined };
    const removed = node(p, { custom: { set_at: null } });
    await conn.removeConnection(p);
    expect(removed).toContainEqual(keyGone);
    const switched = node(p, { custom: { set_at: null } });
    await conn.saveConnection(p, { provider: 'openrouter' });
    expect(switched).toContainEqual(keyGone);
    // No agent keeps a key: the provider goes, and its key with it.
    const whole = node(p);
    await conn.removeConnection(p);
    expect(whole).toEqual([{ method: 'DELETE', path: '/v1/ai/providers/custom', body: undefined }]);
  });

  it('the form follows the connection, and keeps what the person typed', () => {
    const was = { provider: 'custom', baseUrl: 'https://alpha.test/v1' };
    const now = { provider: 'custom', baseUrl: 'https://beta.test/v1' };
    expect(conn.followDraft({ ...was, apiKey: 'typed' }, was, now)).toEqual({ ...now, apiKey: 'typed' });
    const typed = { provider: 'custom', baseUrl: 'https://carol.test/v1', apiKey: '' };
    expect(conn.followDraft(typed, was, now)).toBe(typed);
  });
});

describe('the decision providers\' section', () => {
  const judge = (auth: Record<string, unknown>) => ({
    id: 'judge', source: 'owner', title: 'Judge', kind: 'local', model: 'judge-1', url: 'http://127.0.0.1:8801/v1/systemone',
    auth: { type: 'key', ...auth }, limits: { max_choice_options: 20, context_tokens: 1000 }, leaves: false,
  });

  it('a row says the saved key is not used, that it is saved, or that it is missing', () => {
    const words = (auth: Record<string, unknown>) => JSON.stringify(providerLines(judge(auth)));
    expect(words({ has_key: false, key_held: HELD })).toContain('key not used: the address changed');
    expect(words({ has_key: false, key_held: HELD })).not.toContain(textOf('decideProviders.keyMissing'));
    expect(words({ has_key: true })).toContain(textOf('decideProviders.keySaved'));
    expect(words({ has_key: false })).toContain(textOf('decideProviders.keyMissing'));
  });

  it('a save says that the saved key waits, only when it does', () => {
    expect(t(savedWords({ data: { provider: judge({ has_key: false, key_held: HELD }) } }))).toContain('not sent to the new address');
    expect(savedWords({ data: { provider: judge({ has_key: true }) } })).toBe('decideProviders.saved');
    expect(savedWords(undefined)).toBe('decideProviders.saved');
  });
});

describe('where a line or a link takes the keyboard', () => {
  /** The page as far as keyControl reads it: elements by id, the key's part with its field. */
  const page = (ids: string[]) => vi.stubGlobal('document', {
    getElementById: (id: string) => (ids.includes(id) ? { id, querySelector: (q: string) => (q === 'input' ? { id: `${id} field` } : null) } : null),
  });

  it('is the button that allows a held key, else the key field, and nothing while neither is drawn', () => {
    page(['ai-key-custom', allowKeyId('custom')]);
    expect(keyControl('custom')).toMatchObject({ id: 'ai-key-allow-custom' });
    page(['ai-key-custom']);
    expect(keyControl('custom')).toMatchObject({ id: 'ai-key-custom field' });
    page([]);
    expect(keyControl('custom')).toBeNull();
  });

  it('a provider opens at its key when the key is held or missing, and at its test otherwise', () => {
    expect(waitsForKey(custom({ has_key: false, key_held: HELD }))).toBe(true);
    expect(waitsForKey(custom({ has_key: true, key_held: { ...HELD, own: false, agents: ['scout'] } }))).toBe(true);
    expect(waitsForKey(custom({ has_key: false }))).toBe(true);
    expect(waitsForKey(custom({ has_key: true }))).toBe(false);
    expect(waitsForKey(custom({ type: 'none' }))).toBe(false);
  });
});

describe('the head of the AI models page', () => {
  const props = (settings: Tree) => {
    const nothing = () => {};
    vi.stubGlobal('window', { location: { hostname: 'node.test', search: '', pathname: '/v1/profile' } });
    const tree = renderPage({
      settings: { provider: 'custom', baseUrl: '', ...settings }, keyed: true, host: 'node.test', folds: {}, conn: { provider: 'custom', baseUrl: '', apiKey: '' },
      pv: { view: null, providers: [], owned: [], off: [], failing: [] }, rl: { view: null, roles: [], waiting: 0 }, toggleFold: nothing, openFold: nothing, navigate: nothing,
    }) as { props: Tree }[] | { props: Tree };
    return (Array.isArray(tree) ? tree : [tree]).find(n => n?.props?.name === 'ai')!.props as { desc: string; strip: { props: { items: { key: string; n: string; label: string; sub: string }[] } } };
  };

  it('says that the own key waits while it is held, in every language, and not that everything runs on it', () => {
    for (const tag of ['en', 'fi', 'es']) {
      lang = tag;
      const held = props({ hasApiKey: false, keyHeld: HELD });
      expect(held.desc).toBe(textOf('aipage.descKeyHeld'));
      expect(held.desc).not.toContain('aipage');
      expect(held.strip.props.items[0]).toMatchObject({ key: 'pays', n: textOf('aipage.stripKeyHeld'), sub: textOf('aipage.stripKeyHeldSub') });
    }
  });

  it('use kept: a key that works is said as before, also beside an agent\'s held one', () => {
    for (const keyHeld of [null, { ...HELD, own: false, agents: ['scout'] }]) {
      const works = props({ hasApiKey: true, keyHeld });
      expect(works.desc).toBe(t('aipage.desc', { host: 'node.test' }));
      expect(works.strip.props.items[0]).toMatchObject({ n: textOf('aipage.stripOwnKey'), label: textOf('aipage.stripPays') });
    }
  });
});

describe('a refused AI call', () => {
  const refused = (code: string, reason?: string) => ({ code, message: 'x', response: { ok: false, error: { code, message: 'The server.', ...(reason ? { details: { reason } } : {}) } } });

  it('is said in the words of a held key, whatever code of a missing key it has', () => {
    for (const tag of ['en', 'fi', 'es']) {
      lang = tag;
      for (const code of ['NO_OPENROUTER_KEY', 'NO_API_KEY', 'AI_CAPABILITY_UNAVAILABLE']) {
        expect(isKeyHeld(refused(code, 'KEY_HELD'))).toBe(true);
        expect(refusalMessage(refused(code, 'KEY_HELD'))).toBe(textOf('refusal.KEY_HELD'));
        expect(refusalText(refused(code, 'KEY_HELD'), 'offers.refusal.ai.', 'offers.refusal.searchFailed')).toBe(textOf('refusal.KEY_HELD'));
      }
    }
  });

  it('use kept: a missing key keeps its words', () => {
    expect(isKeyHeld(refused('NO_OPENROUTER_KEY', 'NO_KEY'))).toBe(false);
    expect(refusalMessage(refused('NO_OPENROUTER_KEY', 'NO_KEY'))).toBe(textOf('refusal.NO_OPENROUTER_KEY'));
    expect(refusalMessage(refused('NO_API_KEY'))).toBe(textOf('refusal.NO_API_KEY'));
  });

  it('api() throws with the words of the held key', async () => {
    const { response } = refused('NO_OPENROUTER_KEY', 'KEY_HELD');
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(response), { status: 400, headers: { 'content-type': 'application/json' } }));
    const e = await api('/v1/librarian/classify', { method: 'POST', body: '{}' }).catch((err: unknown) => err) as { message: string };
    expect(e.message).toBe(textOf('refusal.KEY_HELD'));
    expect(isKeyHeld(e)).toBe(true);
  });
});

describe('the home feed', () => {
  const settings = (data: Tree) => line({ kind: 'ai_settings_changed', data });
  const key = (data: Tree) => line({ kind: 'ai_key_changed', data });
  /** The words AiSettingsChange (settings-trail.ts) and POST /v1/ai/settings write. */
  const NAMES = ['routing', 'model rules', 'roles', 'image rules', 'provider model', 'provider', 'budget', 'models', 'budget and models', 'quotas', 'allowlist'];

  it('names what changed in the person\'s language', () => {
    lang = 'fi';
    expect(settings({ changed: 'provider' })).toBe('Muutit tekoälyasetuksiasi: tekoälyn tarjoaja.');
    expect(settings({ changed: 'model rules' })).toBe('Muutit tekoälyasetuksiasi: mallirajaus.');
    expect(settings({ changed: 'budget, quotas' })).toBe('Muutit tekoälyasetuksiasi: päiväbudjetti, sovellusten päivärajat.');
    expect(settings({ changed: 'model rules', by: 'claude#alice@n' })).toContain('mallirajaus');
    lang = 'es';
    expect(settings({ changed: 'provider' })).toContain('proveedor de IA');
    lang = 'en';
    expect(settings({ changed: 'something newer' })).toBe('You changed your AI settings: something newer.');
  });

  it('has words of its own for every setting, in every language', () => {
    for (const tag of ['en', 'fi', 'es']) {
      const words = (LOCALES[tag]!.home as { feed: { aiChanged: Tree } }).feed.aiChanged;
      expect(Object.keys(words)).toHaveLength(NAMES.length);
    }
    lang = 'fi';
    for (const name of NAMES) expect(settings({ changed: name })).not.toContain(name);
  });

  it('shows the provider\'s title, and the id where a row has none', () => {
    expect(key({ action: 'set', provider: 'alpha', title: 'Alpha Cloud' })).toBe('You saved an AI key for Alpha Cloud.');
    expect(key({ action: 'removed', provider: 'alpha' })).toBe('You removed the AI key for alpha.');
    expect(key({ action: 'set', provider: 'decide:mine', title: 'My decider' })).toContain('My decider (decision model)');
    expect(key({ action: 'set', provider: 'openrouter', agent: 'scout' })).toContain('OpenRouter');
    expect(key({ action: 'set', provider: 'decide' })).toContain('TypeSafe');
  });
});
