/**
 * @file test/unit/atelier-person-picker.test.ts
 * @description The Atelier kit's personPicker over a stub AIMEAT.organism and AIMEAT.iam: the list
 *   opens with the organism's members and the address book before anything is typed, members first
 *   and one row per person; the people who hold a role are left out; typing narrows by name, account
 *   and email; an email address nobody matches gets an Invite row; a name nobody matches gets the note;
 *   the keyboard picks; a refused source adds nobody and the other still shows; workspaceTeam's invite
 *   tab is the picker and leaves out the workspace's own people. Also AIMEAT.iam's nodePeople keeps an
 *   address-book entry without an account (kind 'mail').
 * @version-history
 *   v1.0.1 - 2026-12-16 - Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 - 2026-12-11 - Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const document: any;
declare const window: any;

let restore: () => void;
let pp: any;
let team: any;
let roster: any;
let members: any[];
let contacts: any[];
let refuseContacts: boolean;

function all(root: any): any[] {
  const out: any[] = [];
  const walk = (n: any) => { out.push(n); for (const c of n.children || []) walk(c); };
  walk(root);
  return out;
}
const part = (root: any, name: string) => all(root).filter((n) => n.attrs && n.attrs['data-ak-part'] === name);
const rows = (root: any) => part(root, 'pick').map((n: any) => n.textContent);
async function settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); }
function mount() { const host = document.createElement('div'); document.body.appendChild(host); return host; }
function type(input: any, text: string) { input.value = text; input.dispatchEvent({ type: 'input', bubbles: true }); }
function key(input: any, k: string) { input.dispatchEvent({ type: 'keydown', key: k, bubbles: true }); }

// Node's own Event locks currentTarget, which the stub's bubbling sets; the picker's `new Event('input')`
// gets a plain one here, as installGlobals gives a runtime that has none.
const NativeEvent = (globalThis as any).Event;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).Event = class { type: string; bubbles: boolean; constructor(t: string, init?: any) { this.type = t; this.bubbles = !!(init && init.bubbles); } };
  (window as any).AIMEAT = {};
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  pp = await import('../../src/static/sdk-libs/atelier/person-picker.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  team = await import('../../src/static/sdk-libs/atelier/workspace-team.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  roster = await import('../../src/static/sdk-libs/iam/node-roster.js');
});
afterAll(() => { (globalThis as any).Event = NativeEvent; restore(); });
afterEach(() => { for (const n of [...document.body.children]) document.body.removeChild(n); });

beforeEach(() => {
  members = [
    { account: 'robin', displayName: 'Robin Aho', role: 'creator' },
    { account: 'sam', displayName: 'Sam Koski', role: 'member' },
    { account: 'alex', role: 'member' },
  ];
  contacts = [
    { account: 'sam', displayName: 'Sam Koski', email: null },
    { account: null, displayName: 'Pia Lind', email: 'pia@example.com' },
  ];
  refuseContacts = false;
  (window as any).AIMEAT = {
    organism: {
      people: async () => members,
      access: async () => ({ members: [{ account: 'robin', role: 'creator' }], requests: [] }),
      grant: async (o: string, w: string, a: string, r: string) => ({ ws: w, grantee: a, role: r }),
      revoke: async () => ({}), decide: async () => ({}),
    },
    iam: { people: async () => { if (refuseContacts) throw new Error('SCOPE_DENIED'); return contacts; } },
    auth: { getSession: () => ({ owner: 'robin' }), on() {}, off() {} },
  };
});

describe('personPicker', () => {
  it('opens with the members first and the address book, one row per person, before anything is typed', async () => {
    const host = mount();
    const p = pp.personPicker({ target: host, org: 'org-1' });
    p.input.focus();
    await settle();
    expect(part(host, 'group').map((n: any) => n.textContent)).toEqual(['Members of this shared place', 'From your address book']);
    // Sam is a member and in the address book: one row, under the members.
    expect(rows(host)).toEqual(['RRobin Ahorobin', 'SSam Koskisam', 'Aalex', 'PPia Lindpia@example.comno account yet']);
    expect(p.input.attrs['aria-expanded']).toBe('true');
  });

  it('leaves out the excluded people and narrows by name, account and email', async () => {
    const host = mount();
    const p = pp.personPicker({ target: host, org: 'org-1', exclude: ['robin'] });
    p.input.focus();
    await settle();
    expect(rows(host).some((t: string) => t.includes('Robin'))).toBe(false);
    type(p.input, 'kosk');
    await settle();
    expect(rows(host)).toEqual(['SSam Koskisam']);
    type(p.input, 'PIA@');
    await settle();
    expect(rows(host)).toEqual(['PPia Lindpia@example.comno account yet']);
  });

  it('offers to invite an email address nobody matches, and says so for a name nobody matches', async () => {
    const host = mount();
    const picked: any[] = [];
    const p = pp.personPicker({ target: host, org: 'org-1', onPick: (x: any) => picked.push(x) });
    p.input.focus();
    await settle();
    type(p.input, 'lee@example.org');
    await settle();
    const invite = part(host, 'invite')[0];
    expect(invite.textContent).toBe('Invite lee@example.org by email');
    invite.dispatchEvent({ type: 'click', bubbles: true });
    expect(picked[0]).toMatchObject({ email: 'lee@example.org', invite: true });
    expect(p.value()).toBe('lee@example.org');
    type(p.input, 'nobody');
    await settle();
    expect(rows(host)).toEqual([]);
    expect(part(host, 'note')[0].textContent).toBe('Nobody matches nobody. Type their email address to invite them.');
  });

  it('picks with the keyboard: Down moves, Enter puts the account in the field and closes the list', async () => {
    const host = mount();
    const seen: string[] = [];
    const p = pp.personPicker({ target: host, org: 'org-1', onInput: (t: string) => seen.push(t) });
    p.input.focus();
    await settle();
    key(p.input, 'ArrowDown');
    key(p.input, 'ArrowDown');
    key(p.input, 'Enter');
    expect(p.value()).toBe('sam');
    expect(part(host, 'suggest')[0].hidden).toBe(true);
    // The host's own input listeners hear the picked value, as if it had been typed.
    expect(seen).toContain('sam');
  });

  it('a refused address book adds nobody, and the organism members still show', async () => {
    refuseContacts = true;
    const host = mount();
    const p = pp.personPicker({ target: host, org: 'org-1' });
    p.input.focus();
    await settle();
    expect(part(host, 'group').map((n: any) => n.textContent)).toEqual(['Members of this shared place']);
    expect(rows(host)).toHaveLength(3);
  });
});

describe('workspaceTeam invite tab', () => {
  it('is the person picker and leaves out the people who hold a role in the workspace', async () => {
    const host = mount();
    team.workspaceTeam({ target: host, org: 'org-1', ws: 'ws-1' });
    await settle();
    all(host).find((n) => n.attrs && n.attrs.role === 'tab' && String(n.textContent).startsWith('Invite'))
      .dispatchEvent({ type: 'click', bubbles: true });
    await settle();
    const input = all(part(host, 'invite')[0]).find((n) => n.tagName === 'INPUT');
    expect(input.attrs.role).toBe('combobox');
    input.focus();
    await settle();
    expect(rows(host).some((t: string) => t.includes('Robin'))).toBe(false);
    expect(rows(host).some((t: string) => t.includes('Sam Koski'))).toBe(true);
  });
});

describe('AIMEAT.iam people (nodePeople)', () => {
  it('keeps an address-book entry without an account, and leaves out agents', async () => {
    const call = async () => ({ data: { contacts: [
      { contact_id: 'sam@node-1', kind: 'ghii', display_name: 'Sam Koski' },
      { contact_id: 'mail:abc', kind: 'mail', display_name: 'Pia Lind', email: 'pia@example.com' },
      { contact_id: 'bot#sam@node-1', kind: 'gaii', display_name: 'bot' },
    ] } });
    const people = await roster.nodePeople(call);
    expect(people).toEqual([
      { account: 'sam', displayName: 'Sam Koski', email: null },
      { account: null, displayName: 'Pia Lind', email: 'pia@example.com' },
    ]);
  });
});
