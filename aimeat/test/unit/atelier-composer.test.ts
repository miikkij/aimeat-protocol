/**
 * @file test/unit/atelier-composer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing a message to records (atelier/composer.js) and its merge fields (merge-text.js): what
 *   each recipient gets, who lacks something, templates, links, the actions with their refusals, the draft.
 * @version-history
 *   v1.1.0 — 2026-12-26 — The draft of a guest who signs in (security review portion 84).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeNode, installGlobals } from './phaser-stub.mjs';

declare const document: any, localStorage: any, navigator: any;

let restore: () => void;
let composer: any, merge: any, linkAddress: any, i18n: any;
let open: any[] = [];

const BLOCK = { app: 'letters', what: 'x', usedFor: 'y', kinds: {
  contact: { label: 'Contact', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' }, first: { type: 'text', label: 'First' } } },
} };
const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const part = (root: any, name: string) => all(root).find((n) => n.attrs?.['data-ak-part'] === name);
const act = (root: any, id: string) => all(root).find((n) => n.attrs?.['data-ak-act'] === id);
const field = (root: any, name: string) => all(root).find((n) => n.attrs?.['data-ak-field'] === name);
const control = (root: any, name: string) => part(field(root, name), 'input');
const type = (root: any, name: string, value: string) => { const c = control(root, name); c.value = value; c.dispatchEvent({ type: 'input', bubbles: true }); };
const choose = (box: any, value: string) => { const c = part(box, 'input'); c.value = value; c.dispatchEvent({ type: 'change', bubbles: true }); };
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const settle = async () => { for (let i = 0; i < 10; i++) await wait(); };
const tick = () => wait(330);
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
const make = (spec: any) => { const c = composer({ target: host(), ...spec }); open.push(c); return c; };
const line = (c: any) => all(part(c.el, 'summary')).find((n) => n.attrs?.class === 'ak-composer__line');
const PEOPLE = [{ id: 'a', name: 'Alice', first_name: 'Alice', email: 'alice@example.org' }, { id: 'b', name: 'Bob', first_name: '', email: '' }, { id: 'c', name: 'Carol', first_name: 'Carol', email: 'carol@example.org' }];
const MERGE = [{ name: 'first_name', label: 'First name' }];

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
  // The stub writes on its events, which the runtime's own Event refuses.
  vi.stubGlobal('Event', class { type: string; bubbles: boolean; constructor(type: string, o?: any) { this.type = type; this.bubbles = !!o?.bubbles; } });
  // What a browser's text field has and the stub does not.
  (FakeNode.prototype as any).setRangeText = function (text: string, from: number, to: number) {
    this.value = this.value.slice(0, from) + text + this.value.slice(to);
    this.selectionStart = this.selectionEnd = from + text.length;
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ composer } = await import('../../src/static/sdk-libs/atelier/composer.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  merge = await import('../../src/static/sdk-libs/atelier/merge-text.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ linkAddress } = await import('../../src/static/sdk-libs/atelier/composer-links.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ i18n } = await import('../../src/static/sdk-libs/atelier/i18n.js'));
});
afterAll(() => { delete (FakeNode.prototype as any).setRangeText; vi.unstubAllGlobals(); restore(); });
beforeEach(() => { localStorage.clear(); i18n.setLang('en'); });
afterEach(() => { open.forEach((c) => c.destroy()); open = []; delete (globalThis as any).AIMEAT; });

describe('mergeText', () => {
  it('fills the fields, with spaces inside, and names each missing one once', () => {
    expect(merge.mergeText('Hi {{first}}, {{ first }} of {{ org }}. {{org}}', { first: 'Alice' })).toEqual({ text: 'Hi Alice, Alice of {{ org }}. {{org}}', missing: ['org'] });
    expect(merge.mergeNames('{{a}} {{ b }} {{a}} {{}} {{ }} {{c')).toEqual(['a', 'b']);
  });
  it('reads the text once: a value is never a merge field', () => {
    expect(merge.mergeText('{{a}}{{b}}', { a: '{{b}}', b: '$& x' })).toEqual({ text: '{{b}}$& x', missing: [] });
  });
  it('takes 0 as a value, an empty one as missing, and nothing the object inherits', () => {
    expect(merge.mergeText('{{n}} {{e}} {{constructor}}', { n: 0, e: ' ' })).toEqual({ text: '0 {{e}} {{constructor}}', missing: ['e', 'constructor'] });
    expect(merge.mergeText(null, null)).toEqual({ text: '', missing: [] });
  });
  it('reads a long text of open braces in one pass: a search that starts over at each brace never ends here', () => {
    expect(merge.mergeNames('{{'.repeat(100000) + '{{a'.repeat(100000))).toEqual([]);
  });
});

describe('writing', () => {
  it('answers the values, and leaves the subject out when asked', () => {
    const c = make({ values: { subject: 'S', body: 'B' }, fields: [{ name: 'from', label: 'From', value: 'Mill Oy' }] });
    expect(c.values()).toEqual({ subject: 'S', body: 'B', from: 'Mill Oy', links: [] });
    const d = make({ subject: false, values: { body: 'B' } });
    expect(control(d.el, 'body').value).toBe('B');
    expect(field(d.el, 'subject')).toBeUndefined();
    expect(d.values().subject).toBe('');
  });

  it('puts a merge field at the cursor of the field last used, and at the end before any use', () => {
    const seen: any[] = [];
    const c = make({ values: { subject: 'Hi !', body: 'Text' }, merge: MERGE, onChange: (v: any) => seen.push(v) });
    const button = all(c.el).find((n) => n.attrs?.['data-ak-merge'] === 'first_name');
    const body = control(c.el, 'body');
    body.selectionStart = body.selectionEnd = 0;
    button.click();
    expect(c.values().body).toBe('Text{{first_name}}');
    const subject = control(c.el, 'subject');
    subject.dispatchEvent({ type: 'focusin', bubbles: true });
    subject.selectionStart = 3; subject.selectionEnd = 4;
    button.click();
    expect(c.values().subject).toBe('Hi {{first_name}}');
    expect(seen.at(-1).subject).toBe('Hi {{first_name}}');
    expect(document.activeElement).toBe(subject);
  });

  it('keeps what is written when the language changes', () => {
    const c = make({ links: true, recipients: PEOPLE });
    type(c.el, 'body', 'Mine');
    i18n.setLang('fi');
    expect(c.values().body).toBe('Mine');
    expect(field(c.el, 'body').textContent).toContain('Viesti');
  });
});

describe('templates', () => {
  const templates = [{ id: 't1', name: 'First', subject: 'One', body: 'Body one' }, { id: 't2', name: 'Second', subject: 'Two', body: 'Body two' }];
  const answer = async (id: string) => { all(document.body).filter((n) => n.attrs?.['data-ak-action'] === id).at(-1).click(); await settle(); };

  it('fills the fields, and another template follows without a question', () => {
    const c = make({ templates });
    choose(part(c.el, 'template'), 't1');
    expect(c.values()).toMatchObject({ subject: 'One', body: 'Body one' });
    choose(part(c.el, 'template'), 't2');
    expect(c.values()).toMatchObject({ subject: 'Two', body: 'Body two' });
  });

  it('asks before it replaces the person\'s own text', async () => {
    const c = make({ templates, templateOf: (t: any) => ({ body: t.body }) });
    choose(part(c.el, 'template'), 't1');
    type(c.el, 'body', 'My own');
    choose(part(c.el, 'template'), 't2');
    await answer('cancel');
    expect(c.values().body).toBe('My own');
    expect(part(part(c.el, 'template'), 'input').value).toBe('t1');
    choose(part(c.el, 'template'), 't2');
    await answer('confirm');
    expect(c.values().body).toBe('Body two');
  });
});

describe('a template with more than a text', () => {
  const templates = [{ id: 't1', name: 'First', subject: 'One', body: 'Body one', foot: 'Alice', to: [{ id: 'l1', label: 'Offer', url: 'https://example.org' }] }];
  const spec = { templates, links: true, fields: [{ name: 'name', label: 'Name', first: true }, { name: 'sign', label: 'Signature', type: 'textarea' }],
    templateOf: (t: any) => ({ subject: t.subject, body: t.body, sign: t.foot, links: t.to, other: 'x' }) };

  it('fills the further fields and the links, keeps the id of a link, and says which template it is', () => {
    const seen: any[] = [];
    const c = make({ ...spec, onChange: (v: any) => seen.push(v.template) });
    expect(c.values().template).toBe('');
    choose(part(c.el, 'template'), 't1');
    expect(c.values()).toMatchObject({ template: 't1', subject: 'One', sign: 'Alice', links: [{ id: 'l1', label: 'Offer', url: 'https://example.org' }] });
    expect(c.values()).not.toHaveProperty('other');
    choose(part(c.el, 'template'), '');
    expect(seen.at(-1)).toBe('');
  });

  it('puts a first field before the subject, and the ending under the text', () => {
    const c = make({ ...spec, templates: undefined, recipients: PEOPLE, values: { body: 'Hello', sign: 'Alice' }, ending: (v: any) => v.sign });
    expect(all(c.el).filter((n) => n.attrs?.['data-ak-field']).map((n) => n.attrs['data-ak-field']).slice(0, 4)).toEqual(['name', 'subject', 'body', 'sign']);
    expect(part(c.el, 'text').textContent).toBe('Hello');
    expect(part(c.el, 'ending').textContent).toBe('Alice');
    expect(c.values()).not.toHaveProperty('template');
  });
});

describe('recipients', () => {
  it('leaves the place of a missing value empty when asked, and still says who lacks it', () => {
    const c = make({ recipients: [{ id: 'b', name: 'Bob' }], merge: MERGE, blank: true, values: { body: 'Hi {{first_name}}!' }, valuesOf: () => ({}) });
    expect(part(c.el, 'text').textContent).toBe('Hi !');
    expect(part(c.el, 'summary').textContent).toContain('Bob Missing: First name');
  });

  it('says who lacks what, previews one, and follows the text once in 300 ms', async () => {
    let calls = 0;
    const c = make({ recipients: PEOPLE, merge: MERGE, values: { subject: 'Hi {{first_name}}', body: '<b>x</b>' }, valuesOf: (r: any) => { calls++; return { first_name: r.first_name }; } });
    expect(line(c).textContent).toBe('Something is missing for 1 of 3 recipients.');
    expect(part(c.el, 'summary').textContent).toContain('Bob Missing: First name');
    expect(part(c.el, 'subject').textContent).toBe('Hi Alice');
    expect(part(c.el, 'text').textContent).toBe('<b>x</b>');
    expect(all(c.el).some((n) => n._html)).toBe(false);
    choose(all(c.el).find((n) => n.attrs?.class === 'ak-composer__who'), 'b');
    expect(part(c.el, 'missing').textContent).toBe('Missing: First name');
    calls = 0;
    for (let i = 0; i < 20; i++) type(c.el, 'subject', 'No fields ' + i);
    expect(calls).toBe(0);
    await tick();
    expect(line(c).textContent).toBe('Complete for all recipients (3).');
    expect(part(c.el, 'subject').textContent).toBe('No fields 19');
    expect(calls).toBeLessThanOrEqual(4);
    expect(c.merged(PEOPLE[0])).toEqual({ subject: 'No fields 19', body: '<b>x</b>', missing: [] });
  });

  it('names 50 and counts the rest', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: 'p' + i, name: 'P' + i }));
    const c = make({ recipients: many, values: { body: '{{x}}' } });
    const items = all(part(c.el, 'summary')).filter((n) => n.tagName === 'LI');
    expect(items).toHaveLength(51);
    expect(items[50].textContent).toBe('and 30 more');
  });

  it('waits for Refresh past 500, and again when the text asks for something else', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: 'p' + i, name: 'P' + i, first_name: 'x' }));
    let calls = 0;
    const c = make({ recipients: many, values: { body: '{{first_name}}' }, valuesOf: (r: any) => { calls++; return r; } });
    expect(calls).toBeLessThan(5);
    expect(line(c).textContent).toContain('not yet checked');
    act(c.el, 'refresh').click();
    expect(line(c).textContent).toContain('Complete');
    calls = 0;
    type(c.el, 'body', 'Hello {{first_name}}');
    await tick();
    expect(line(c).textContent).toContain('Complete');
    type(c.el, 'body', '{{other}}');
    await tick();
    expect(line(c).textContent).toContain('not yet checked');
    expect(calls).toBeLessThan(10);
  });

  it('reads a kind of the data model, and follows it', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
    let rows = [{ id: 'a', name: 'Alice', first: 'Alice' }];
    const m = appModel({}, { load: async () => ({ contact: rows }), save: async (_k: string, r: any) => r });
    const c = make({ recipients: m.contact.view(), values: { body: 'Hi {{first}}' } });
    await settle();
    expect(part(c.el, 'text').textContent).toBe('Hi Alice');
    rows = [...rows, { id: 'b', name: 'Bob', first: '' }];
    await m.contact.load();
    await settle();
    expect(line(c).textContent).toBe('Something is missing for 1 of 2 recipients.');
  });
});

describe('links', () => {
  it('takes http, https and mailto alone', () => {
    expect(['https://example.org/a?b=1', 'http://example.org', ' mailto:alice@example.org '].map(linkAddress)).toEqual(['https://example.org/a?b=1', 'http://example.org', 'mailto:alice@example.org']);
    for (const bad of ['', 'example.org', '/path', 'https://', 'javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'mailto:', 'https://a b']) expect(linkAddress(bad), bad).toBeNull();
  });

  it('takes the web alone when asked', () => {
    const c = make({ links: 'web', values: { links: [{ label: 'Mail', url: 'mailto:alice@example.org' }, { label: 'Offer', url: 'https://example.org' }] } });
    expect(c.values().links.map((l: any) => l.label)).toEqual(['Offer']);
  });

  it('says what is wrong and holds the action back until it is right', async () => {
    const run = vi.fn();
    const c = make({ links: true, values: { links: [{ label: 'Offer', url: 'https://example.org' }, { label: 'Bad', url: 'javascript:alert(1)' }] }, actions: [{ id: 'send', label: 'Send', run }] });
    expect(c.values().links).toEqual([{ label: 'Offer', url: 'https://example.org' }]);
    act(c.el, 'send').click();
    await settle();
    expect(run).not.toHaveBeenCalled();
    expect(all(c.el).filter((n) => n.attrs?.['data-ak-part'] === 'link-error').map((n) => n.hidden)).toEqual([true, false]);
    all(c.el).filter((n) => n.attrs?.['data-ak-part'] === 'link-remove')[1].click();
    act(c.el, 'send').click();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('actions', () => {
  it('waits, runs once, says done, and shows an action only when it applies', async () => {
    let end: any;
    const run = vi.fn(() => new Promise((r) => { end = r; }));
    const c = make({ actions: [{ id: 'send', label: 'Send', run }, { id: 'test', label: 'Test', when: (v: any) => !!v.body, run }] });
    expect(act(c.el, 'test').hidden).toBe(true);
    type(c.el, 'body', 'x');
    expect(act(c.el, 'test').hidden).toBe(false);
    act(c.el, 'send').click();
    act(c.el, 'send').click();
    act(c.el, 'test').click();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(act(c.el, 'send').getAttribute('aria-busy')).toBe('true');
    end();
    await settle();
    expect(part(c.el, 'said').textContent).toBe('Done.');
    expect(act(c.el, 'test').disabled).toBe(false);
  });

  it('puts a refusal at its field, or above the buttons', async () => {
    let error: any = Object.assign(new Error('Too long.'), { field: 'subject' });
    const c = make({ actions: [{ id: 'send', label: 'Send', run: () => { throw error; } }] });
    act(c.el, 'send').click();
    await settle();
    expect(part(field(c.el, 'subject'), 'error').textContent).toBe('Too long.');
    expect(part(c.el, 'refusal').hidden).toBe(true);
    error = new Error('Closed today.');
    act(c.el, 'send').click();
    await settle();
    expect([part(c.el, 'refusal').hidden, part(c.el, 'refusal').textContent]).toEqual([false, 'Closed today.']);
    expect(part(field(c.el, 'subject'), 'error').hidden).toBe(true);
    expect(part(c.el, 'said').textContent).toBe('');
  });

  it('copies the message of the chosen recipient', async () => {
    const c = make({ recipients: PEOPLE, values: { subject: 'Hi {{first_name}}', body: 'Text' }, actions: ['copy'] });
    act(c.el, 'copy').click();
    await settle();
    expect(navigator.clipboard.writes.at(-1)).toBe('Hi Alice\n\nText');
    expect(part(c.el, 'said').textContent).toBe('Copied with the details of Alice.');
  });

  it('opens the mail program for the chosen recipient, and says when there is no address', async () => {
    const hrefs: string[] = [];
    const click = FakeNode.prototype.click;
    FakeNode.prototype.click = function (this: any) { if (this.tagName === 'A') hrefs.push(this.href); else click.call(this); };
    try {
      const c = make({ recipients: PEOPLE, values: { subject: 'A & B', body: 'x\ny' }, actions: ['mail'] });
      act(c.el, 'mail').click();
      await settle();
      expect(hrefs).toEqual(['mailto:alice@example.org?subject=A%20%26%20B&body=x%0D%0Ay']);
      choose(all(c.el).find((n) => n.attrs?.class === 'ak-composer__who'), 'b');
      act(c.el, 'mail').click();
      await settle();
      expect(hrefs).toHaveLength(1);
      expect(part(c.el, 'refusal').textContent).toBe('Bob has no email address.');
    } finally { FakeNode.prototype.click = click; }
  });
});

describe('the draft', () => {
  const KEYS = () => [...localStorage.map.keys()].filter((k: string) => k.startsWith('ak.draft.'));

  it('comes back, can be discarded, and is gone after the message is sent', async () => {
    const spec = { draftKey: 'offer', values: { body: 'Start' }, actions: [{ id: 'send', label: 'Send', run: () => undefined }] };
    let c = make(spec);
    expect(KEYS()).toEqual([]);
    type(c.el, 'body', 'Half');
    c.destroy();
    c = make(spec);
    expect(c.values().body).toBe('Half');
    expect(part(c.el, 'draft').hidden).toBe(false);
    act(c.el, 'discard').click();
    expect(c.values().body).toBe('Start');
    await tick();
    expect(KEYS()).toEqual([]);
    type(c.el, 'body', 'Again');
    await tick();
    expect(KEYS()).toHaveLength(1);
    act(c.el, 'send').click();
    await settle();
    expect(KEYS()).toEqual([]);
  });

  it('belongs to the person: another account does not get it, and a sign-out keeps the text', () => {
    let ghii = 'alice@test-node';
    const heard: Record<string, (() => void)[]> = {};
    (globalThis as any).AIMEAT = { auth: { getSession: () => (ghii ? { ghii } : null), on: (t: string, f: any) => { (heard[t] ||= []).push(f); }, off: (t: string, f: any) => { heard[t] = heard[t].filter((x) => x !== f); } } };
    const change = (next: string) => { ghii = next; (heard[next ? 'login' : 'logout'] || []).forEach((f) => f()); };
    const c = make({ draftKey: 'offer' });
    type(c.el, 'body', 'Secret of Alice');
    c.destroy();
    expect(heard.login).toEqual([]);
    const d = make({ draftKey: 'offer' });
    expect(d.values().body).toBe('Secret of Alice');
    change('');
    expect(d.values().body).toBe('Secret of Alice');
    change('bob@test-node');
    expect(d.values().body).toBe('');
    type(d.el, 'body', 'Of Bob');
    d.destroy();
    ghii = 'alice@test-node';
    expect(make({ draftKey: 'offer' }).values().body).toBe('Secret of Alice');
  });

  it('follows a guest who signs in: it leaves the guest key, and a draft the person had stays theirs', () => {
    let ghii = '';
    const heard: Record<string, (() => void)[]> = {};
    (globalThis as any).AIMEAT = { auth: { getSession: () => (ghii ? { ghii } : null), on: (t: string, f: any) => { (heard[t] ||= []).push(f); }, off: () => {} } };
    const change = (next: string) => { ghii = next; (heard[next ? 'login' : 'logout'] || []).forEach((f) => f()); };
    const keys = () => [...localStorage.map.keys()].filter((k: any) => k.startsWith('ak.draft.'));
    const drafted = () => { const c = make({ draftKey: 'offer' }); type(c.el, 'body', 'Written as a guest'); c.destroy(); return make({ draftKey: 'offer' }); };
    const c = drafted();
    expect(c.values().body).toBe('Written as a guest');
    change('alice@test-node');
    expect(c.values().body).toBe('Written as a guest');
    expect(keys()).toEqual(['ak.draft.alice@test-node.offer']);
    c.destroy();
    expect(make({ draftKey: 'offer' }).values().body).toBe('Written as a guest');

    change('');
    const d = drafted();
    localStorage.setItem('ak.draft.bob@test-node.offer', JSON.stringify({ body: 'Of Bob' }));
    change('bob@test-node');
    expect(d.values().body).toBe('Written as a guest');
    expect(keys().sort()).toEqual(['ak.draft.alice@test-node.offer', 'ak.draft.bob@test-node.offer']);
    d.destroy();
    ghii = '';
    expect(make({ draftKey: 'offer' }).values().body).toBe('');
    ghii = 'bob@test-node';
    expect(make({ draftKey: 'offer' }).values().body).toBe('Of Bob');
  });
});

describe('set and destroy', () => {
  it('takes another spec and keeps what is written, and stops at destroy', async () => {
    const onChange = vi.fn();
    const c = make({ onChange });
    type(c.el, 'body', 'Hi {{first_name}}');
    expect(part(c.el, 'preview').hidden).toBe(true);
    c.set({ recipients: PEOPLE, merge: MERGE, actions: ['copy'] });
    expect(part(c.el, 'text').textContent).toBe('Hi Alice');
    c.setValues({ body: 'New' });
    expect(onChange).toHaveBeenCalledTimes(1);
    const h = c.el.parentNode;
    c.destroy();
    await tick();
    expect(h.children).toHaveLength(0);
    i18n.setLang('fi');
  });
});
