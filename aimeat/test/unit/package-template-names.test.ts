/**
 * @file test/unit/package-template-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two app templates under packages/ (workspace-notes, club-board) show a name another
 *   person chose as text and never as markup: a workspace space's name, and an account and its role on the
 *   board's Users panel. The app's own script is run whole against a small page over parse5, so a value is
 *   parsed as a browser parses it. The markup for ordinary names is held word for word: the look of both
 *   templates stays as it was.
 * @structure the page over parse5 · workspace-notes · club-board
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-template-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 9).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { defaultTreeAdapter as tree, html as spec, parseFragment, serialize, type DefaultTreeAdapterTypes as T } from 'parse5';

type Act = (e?: unknown) => unknown;
/** One element of the page: the part of the DOM the two scripts call. */
class El {
  static of = new WeakMap<T.Element, El>();
  onclick?: Act;
  onsubmit?: Act;
  value = '';
  constructor(readonly node: T.Element) { El.of.set(node, this); }
  static make(name: string): El { return new El(tree.createElement(name, spec.NS.HTML, [])); }
  get className(): string { return this.node.attrs.find(a => a.name === 'class')?.value ?? ''; }
  set className(v: string) { this.node.attrs = [...this.node.attrs.filter(a => a.name !== 'class'), { name: 'class', value: v }]; }
  get innerHTML(): string { return serialize(this.node); }
  set innerHTML(html: string) { this.node.childNodes = []; for (const c of parseFragment(html).childNodes) tree.appendChild(this.node, c); }
  get textContent(): string { const words = (n: T.Node): string => ('value' in n ? n.value : 'childNodes' in n ? n.childNodes.map(words).join('') : ''); return words(this.node); }
  set textContent(v: string) { this.node.childNodes = []; tree.insertText(this.node, String(v)); }
  appendChild(child: El): El { tree.appendChild(this.node, child.node); return child; }
  all(name: string): El[] {
    const out: El[] = [];
    const walk = (n: T.ParentNode): void => { for (const c of n.childNodes) if ('tagName' in c) { if (c.tagName === name) out.push(El.of.get(c) ?? new El(c)); walk(c); } };
    walk(this.node);
    return out;
  }
  querySelector(name: string): El | null { return this.all(name)[0] ?? null; }
}

/** Run a template's own script, the last one of the page, against a stubbed node. Answers its `#app`. */
async function openTemplate(file: string, AIMEAT: Record<string, unknown>, hash = ''): Promise<El> {
  const page = readFileSync(new URL(`../../../packages/${file}`, import.meta.url), 'utf8');
  const script = page.slice(page.lastIndexOf('<script>') + 8, page.lastIndexOf('</script>'));
  const byId = new Map<string, El>();
  const get = (id: string): El => { if (!byId.has(id)) byId.set(id, El.make('div')); return byId.get(id)!; };
  const head = { appendChild: (s: { onload?: Act }) => { setImmediate(() => s.onload?.()); } };
  const document = { title: 'T', head, getElementById: get, createElement: (n: string) => (n === 'script' ? {} : El.make(n)) };
  vm.runInNewContext(script, { document, AIMEAT, location: { hash }, console, alert() {}, confirm: () => true, encodeURIComponent, decodeURIComponent });
  for (let i = 0; i < 80; i++) await new Promise(r => { setImmediate(r); });
  return get('app');
}

const MARKUP = '<img src=x onerror=go()>';

describe('workspace-notes', () => {
  const notes = (name: string) => openTemplate('workspace-notes/app-workspace-notes.html', {
    auth: { mountLoginButton() {}, on() {}, login: async () => ({}) },
    organism: { read: async () => ({ manifest: { name: 'Home' }, spaces: [{ name, namespace: 'n', items: [{ title: 'Milk', status: 'published', updatedAt: 1 }] }] }) },
  }, '#aimeat-ws=org-1/ws-1');

  it('shows the name of a space as text', async () => {
    const app = await notes(MARKUP);
    expect(app.all('img')).toEqual([]);
    expect(app.querySelector('h2')!.textContent).toBe(MARKUP);
  });

  it('usage: an ordinary space looks as before', async () => {
    expect((await notes('Shopping & lists')).innerHTML).toBe('<h2 class="text-lg font-bold mb-2">Shopping &amp; lists</h2><div class="card bg-base-200 mb-2 p-3">Milk</div>'
      + '<form class="mt-4 flex gap-2"><input class="input input-bordered flex-1" placeholder="New note…" required=""><button class="btn btn-primary">Add</button></form>');
  });
});

describe('club-board', () => {
  const asked: Array<Record<string, unknown>> = [];
  const board = (state: Record<string, unknown>) => openTemplate('club-board/app-club-board.html', {
    auth: {
      mountLoginButton() {}, on() {}, login: async () => ({}),
      getSession: () => ({ fetch: async (url: string, o: { body: string }) => {
        const body = JSON.parse(o.body) as Record<string, unknown>;
        if (url.endsWith('/admin')) { asked.push(body); return { ok: true, data: { isOwner: true, ...state } }; }
        return { ok: true, data: { allowed: body.command !== 'clear-my-posts', role: 'admin', level: 0 } };
      } }),
    },
    data: { getPublic: async () => null },
  });
  /** The Users panel: the last element of the page. */
  const panelOf = (app: El): El => app.all('div').find(d => d.className === 'mt-6 border-t pt-4')!;

  it('shows an account, a role, its level and a role to choose as text', async () => {
    for (const state of [
      { assignments: { [MARKUP]: 'admin' }, levels: { admin: 0 }, roles: { admin: {} } },
      { assignments: { 'bob@node': MARKUP }, levels: {}, roles: { admin: {} } },
      { assignments: { 'bob@node': 'admin' }, levels: { admin: MARKUP }, roles: { admin: {} } },
      { assignments: {}, levels: {}, roles: { [`</option></select>${MARKUP}`]: {} } },
    ]) {
      const panel = panelOf(await board(state));
      expect(panel.all('img'), JSON.stringify(state)).toEqual([]);
      expect(panel.textContent).toContain(MARKUP);
    }
  });

  it('usage: the panel looks as before, and Revoke and Assign send the account they stand beside', async () => {
    const app = await board({ assignments: { 'bob@node': 'editor' }, levels: { admin: 0, editor: 10 }, roles: { admin: {}, editor: {} } });
    const panel = panelOf(app);
    expect(panel.innerHTML).toBe('<h3 class="font-bold mb-2">Users (owner)</h3>'
      + '<div class="flex items-center gap-2 mb-1 text-sm"><span class="flex-1">bob@node</span><span class="badge">editor · lvl 10</span><button class="btn btn-ghost btn-xs">Revoke</button></div>'
      + '<form class="flex gap-2 mt-2"><input class="input input-bordered input-sm flex-1" placeholder="user@node-id" required="">'
      + '<select class="select select-bordered select-sm"><option>admin</option><option>editor</option></select><button class="btn btn-outline btn-sm">Assign</button></form>');
    asked.length = 0;
    await panel.all('button')[0]!.onclick!();
    panel.querySelector('input')!.value = ' carol@node ';
    panel.querySelector('select')!.value = 'editor';
    await panel.querySelector('form')!.onsubmit!({ preventDefault() {} });
    expect(asked.filter(b => b.op !== 'getState')).toEqual([{ op: 'revoke', ghii: 'bob@node' }, { op: 'assign', ghii: 'carol@node', role: 'editor' }]);
  });
});
