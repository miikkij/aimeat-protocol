/**
 * @file test/unit/atelier-workspace-picker-open.test.ts
 * @description workspacePicker's `open` option (appdev pitfall
 *   atelier/workspace-picker-onready-on-mount-switches-workspace). An app that opens a workspace from
 *   its own address and also mounts the picker was switched to the remembered workspace the moment
 *   the picker mounted, because the mount called onReady with it. With `open` the mount keeps the
 *   open workspace in use and does not call onReady; the person's own pick still calls it, and
 *   without the option the mount calls onReady as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-workspace-picker-open.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-29 - Initial (atelier 0.87.0).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: () => void;
let picker: any;
let calls: Array<{ op: string; args: any[] }>;
let recalled: any;
let recalledList: any;
let events: any[];

function all(root: any): any[] {
  const out: any[] = [];
  const walk = (n: any) => { out.push(n); for (const c of n.children || []) walk(c); };
  walk(root);
  return out;
}
const part = (root: any, name: string) => all(root).filter((n) => n.attrs && n.attrs['data-ak-part'] === name);
const click = (n: any) => n.dispatchEvent({ type: 'click', bubbles: true });
const ops = () => calls.map((c) => c.op);
async function settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); }
// The browser globals come from installGlobals (phaser-stub.mjs), not from a DOM lib in the test types.
const g = globalThis as any;
function mount() { const host = g.document.createElement('div'); g.document.body.appendChild(host); return host; }

function stubOrganism() {
  const rec = (op: string, value: any) => async (...args: any[]) => { calls.push({ op, args }); return typeof value === 'function' ? value(...args) : value; };
  return {
    organisms: rec('organisms', () => [{ id: 'org-1', name: 'Lab team', role: 'owner' }, { id: 'org-2', name: 'Night shift', role: 'member' }]),
    findOrCreateWorkspace: rec('findOrCreateWorkspace', (o: any) => ({ orgId: o.org, wsId: 'ws-new', name: o.name, created: true, orgCreated: false })),
    remember: rec('remember', (app: string, c: any) => c),
    recall: rec('recall', () => recalled),
    workspaces: rec('workspaces', () => [{ id: 'ws-a', name: 'Lab A' }, { id: 'ws-b', name: 'Lab B' }]),
    rememberList: rec('rememberList', (app: string, list: any[], current: any) => ({ list, current })),
    recallList: rec('recallList', () => recalledList),
  };
}

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  g.window.AIMEAT = {};
  picker = await import(new URL('../../src/static/sdk-libs/atelier/workspace-picker.js', import.meta.url).href);
  g.window.addEventListener('aimeat-workspace-change', (e: any) => events.push(e.detail));
});
afterAll(() => restore());
afterEach(() => { for (const n of [...g.document.body.children]) g.document.body.removeChild(n); });

beforeEach(() => {
  calls = [];
  recalled = null;
  recalledList = null;
  events = [];
  g.window.AIMEAT = {
    organism: stubOrganism(),
    auth: { getSession: () => ({ owner: 'alice' }), on: () => {}, off: () => {} },
  };
});

describe('workspacePicker open: the workspace the app has open', () => {
  it('a remembered other workspace does not reach onReady, and the open one is in use', async () => {
    recalled = { orgId: 'org-1', wsId: 'ws-b' };
    const ready: any[] = [];
    const host = mount();
    const p = picker.workspacePicker({ target: host, app: 'lab-open-1', name: 'Lab', open: { orgId: 'org-1', wsId: 'ws-a' }, onReady: (c: any) => ready.push(c) });
    await settle();
    expect(ready).toEqual([]);
    expect(p.choice()).toMatchObject({ orgId: 'org-1', wsId: 'ws-a', recalled: false });
    expect(part(host, 'using')[0].textContent).toContain('Lab A');
    // The blocks that follow the app's choice hear the open workspace, never the remembered one.
    expect(events.filter((e) => e.app === 'lab-open-1').map((e) => e.wsId)).toEqual(['ws-a']);
    // Nothing is written: the remembered choice stays as it was.
    expect(ops()).not.toContain('remember');
  });

  it('the person\'s own pick after Change still calls onReady', async () => {
    recalled = { orgId: 'org-1', wsId: 'ws-b' };
    const ready: any[] = [];
    const host = mount();
    picker.workspacePicker({ target: host, app: 'lab-open-2', name: 'Lab', open: { orgId: 'org-1', wsId: 'ws-a' }, onReady: (c: any) => ready.push(c) });
    await settle();
    click(part(host, 'change')[0]);
    await settle();
    click(part(host, 'use')[1]);
    await settle();
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ orgId: 'org-2', wsId: 'ws-new' });
  });

  it('a remembered private choice does not reach onReady while a workspace is open', async () => {
    recalled = { private: true };
    const ready: any[] = [];
    const host = mount();
    const p = picker.workspacePicker({ target: host, app: 'lab-open-3', name: 'Lab', allowPrivate: true, open: { orgId: 'org-1', wsId: 'ws-a' }, onReady: (c: any) => ready.push(c) });
    await settle();
    expect(ready).toEqual([]);
    expect(p.isPrivate()).toBe(false);
    expect(p.choice()).toMatchObject({ wsId: 'ws-a' });
  });

  it('multiple: a kept list whose current entry is another workspace keeps the open one in use', async () => {
    recalledList = { list: [{ orgId: 'org-1', wsId: 'ws-a' }, { orgId: 'org-1', wsId: 'ws-b' }], current: { orgId: 'org-1', wsId: 'ws-b' }, private: false };
    const ready: any[] = [];
    const host = mount();
    const p = picker.workspacePicker({ target: host, app: 'lab-open-4', name: 'Lab', multiple: true, open: { orgId: 'org-1', wsId: 'ws-a' }, onReady: (l: any, c: any) => ready.push([l, c]) });
    await settle();
    expect(ready).toEqual([]);
    expect(p.list()).toHaveLength(2);
    expect(p.choice()).toMatchObject({ wsId: 'ws-a' });
    const current = part(host, 'entry').filter((n) => n.attrs['data-ak-current'] === 'true');
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toContain('Lab A');
  });

  it('a remembered choice that IS the open workspace reaches onReady, as without the option', async () => {
    recalled = { orgId: 'org-1', wsId: 'ws-a' };
    const ready: any[] = [];
    const host = mount();
    picker.workspacePicker({ target: host, app: 'lab-open-5', name: 'Lab', open: { orgId: 'org-1', wsId: 'ws-a' }, onReady: (c: any) => ready.push(c) });
    await settle();
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ orgId: 'org-1', wsId: 'ws-a', recalled: true });
  });

  it('without open, a remembered other workspace reaches onReady at mount, exactly as before', async () => {
    recalled = { orgId: 'org-1', wsId: 'ws-b' };
    const ready: any[] = [];
    const host = mount();
    picker.workspacePicker({ target: host, app: 'lab-open-6', name: 'Lab', onReady: (c: any) => ready.push(c) });
    await settle();
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ orgId: 'org-1', wsId: 'ws-b', recalled: true });
  });

  it('nothing remembered: the choose screen, as without the option', async () => {
    const ready: any[] = [];
    const host = mount();
    picker.workspacePicker({ target: host, app: 'lab-open-7', name: 'Lab', open: { orgId: 'org-1', wsId: 'ws-a' }, onReady: (c: any) => ready.push(c) });
    await settle();
    expect(ready).toEqual([]);
    expect(part(host, 'use').length).toBe(2);
    expect(ops()).toEqual(['recall', 'organisms']);
  });

  it('an open value without both ids is no option at all', async () => {
    recalled = { orgId: 'org-1', wsId: 'ws-b' };
    const ready: any[] = [];
    const host = mount();
    picker.workspacePicker({ target: host, app: 'lab-open-8', name: 'Lab', open: { orgId: 'org-1' }, onReady: (c: any) => ready.push(c) });
    await settle();
    expect(ready).toHaveLength(1);
  });

  it('refresh() after the mount recalls as before: the option is for the mount', async () => {
    recalled = { orgId: 'org-1', wsId: 'ws-b' };
    const ready: any[] = [];
    const host = mount();
    const p = picker.workspacePicker({ target: host, app: 'lab-open-9', name: 'Lab', open: { orgId: 'org-1', wsId: 'ws-a' }, onReady: (c: any) => ready.push(c) });
    await settle();
    expect(ready).toEqual([]);
    await p.refresh();
    await settle();
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ wsId: 'ws-b' });
  });
});
