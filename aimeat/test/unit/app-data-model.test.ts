/**
 * @file test/unit/app-data-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data model an app declares in its page: what is refused, what a change is called,
 *   and which component and code line a change reaches (services/app/data-model*.ts).
 * @version-history
 *   v1.3.0 — 2026-12-25 — What a new record starts with.
 *   v1.2.0 — 2026-12-25 — Who writes a kind, and a bare kind in a list of sources.
 *   v1.1.0 — 2026-12-25 — Conditions, the steps of a choice, and the components that read them.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { parseAppModel, diffModels, type AppModel } from '../../src/services/app-model/data-model.js';
import { modelUse, scanScript } from '../../src/services/app/internal/data-model-use.js';
import { modelReport, fieldUse } from '../../src/services/app/data-model-report.js';
import { mapFromModel } from '../../src/services/data-map/data-map-from-model.js';

const loan = {
    label: { en: 'Loan', fi: 'Laina' }, store: 'mine', why: 'Each person keeps their own loans.', personal: true, title: 'thing',
    fields: {
        thing: { type: 'text', label: 'Thing', required: true },
        who: { type: 'person', label: 'Borrower' },
        due: { type: 'date', label: 'Due' },
        state: { type: 'choice', label: 'State', options: { out: 'Lent', back: 'Returned' } },
    } as Record<string, unknown>,
};
const block = (kinds: unknown = { loan }) => ({ app: 'lent-items', what: 'A list of lent things.', usedFor: 'Getting them back.', kinds });
const CODE = `
const model = AIMEAT.data.model();
const loans = model.loan;
AIMEAT.atelier.records({
  target: '#list', from: loans, // due is not read here
  fields: { title: 'thing', person: { from: 'who', label: 'due soon' }, end: 'due' },
  actions: [{ id: 'back', label: 'Back', when: (r) => r.state === 'out' }],
});
AIMEAT.atelier.form({ from: model.loan, fields: ['thing', 'due'] });
function late(l) { return l.due < today(); } /* l.due */
const s = \`due \${late(x) ? x.due : ''} .due\`;
`;
const page = (model: unknown, code = CODE) =>
    `<!doctype html>\n<script type="application/json" id="aimeat-model">\n${JSON.stringify(model)}\n</script>\n<script src="/x.js"></script>\n<script>${code}</script>`;
const modelOf = (raw: unknown): AppModel => {
    const out = parseAppModel(page(raw));
    if (!out || 'error' in out) throw new Error(out ? out.error : 'none');
    return out.model;
};
const changed = (fields: Record<string, unknown>) => block({ loan: { ...loan, fields } });

describe('the declaration', () => {
    it('takes a default the field can hold, and says what a wrong one should be', () => {
        const fields = (type: string, value: unknown, more = {}) => changed({ ...loan.fields, x: { type, label: 'X', default: value, ...more } });
        const problem = (raw: unknown) => { const out = parseAppModel(page(raw)); return out && 'error' in out ? out.error : ''; };
        const choice = { options: { a: 'A', b: 'B' } };
        for (const [type, value, more] of [['choice', 'a', choice], ['yesno', false], ['number', 0], ['date', 'today'], ['date', '2026-12-31'], ['datetime', 'now'], ['list', ['a']], ['text', 'x']] as const) {
            expect(modelOf(fields(type, value, more)).kinds.loan!.fields.x!.default).toEqual(value);
        }
        for (const [type, value, more] of [['choice', 'c', choice], ['yesno', 'no'], ['money', '5'], ['date', 'tomorrow'], ['datetime', 'today'], ['list', 'a'], ['text', 1]] as const) {
            expect(problem(fields(type, value, more))).toContain('fields.x.default');
        }
        expect(problem(fields('ref', 'l1', { to: 'loan' }))).toContain('fields.x.default');
    });
    it('is null without a block and names what is wrong in a bad one', () => {
        expect(parseAppModel('<p>x</p>')).toBeNull();
        const error = (raw: unknown) => { const o = parseAppModel(page(raw)); return o && 'error' in o ? o.error : ''; };
        expect(error({ ...block(), app: 'Lent items' })).toContain('app is');
        expect(error({ ...block(), usedFor: '' })).toContain('usedFor');
        expect(error({ ...block(), what: { fi: ' ' } })).toContain('what');
        // In each language like every other text of the block; the data map keeps one of them.
        expect(modelOf({ ...block(), what: { en: 'Lent things.', fi: 'Lainatut tavarat.' }, usedFor: { fi: 'Takaisin saaminen.' } })).toMatchObject({ what: 'Lent things.', usedFor: 'Takaisin saaminen.' });
        expect(error(block({ loan: { ...loan, why: '' } }))).toContain('kinds.loan.why');
        expect(error(changed({ thing: { type: 'string', label: 'x' } }))).toContain('fields.thing.type');
        expect(error(changed({ thing: loan.fields.thing, item: { type: 'ref', label: 'x', to: 'nothing' } }))).toContain('.to names');
        expect(error(block({ loan: { ...loan, title: 'nope' } }))).toContain('title');
        expect(error(changed({ ...loan.fields, id: { type: 'text', label: 'x' } }))).toContain('"id"');
        expect(modelOf(block()).kinds.loan!.fields.state!.options).toEqual(['out', 'back']);
    });

    it('takes the reason of a kind in several languages, and the data map gets it as one text', () => {
        const model = modelOf(block({ loan: { ...loan, why: { en: ' Each person keeps their own.', fi: 'Jokaisella on omansa.' } } }));
        expect(model.kinds.loan!.why).toEqual({ en: 'Each person keeps their own.', fi: 'Jokaisella on omansa.' });
        expect(mapFromModel(model, '2026-12-24T00:00:00.000Z').held[0]!.why).toBe('Each person keeps their own.');
        const out = parseAppModel(page(block({ loan: { ...loan, why: { fi: 'x'.repeat(501) } } })));
        expect(out && 'error' in out ? out.error : '').toContain('kinds.loan.why');
    });
});

describe('a kind kept in a row table of a workspace', () => {
    const team = (more: Record<string, unknown>) => block({ loan: { ...loan, store: 'team', ...more } });
    it('says how the table is read, and names what is wrong', () => {
        expect(modelOf(team({ rows: true })).kinds.loan!.rows).toEqual({});
        expect(modelOf(team({ rows: false })).kinds.loan).not.toHaveProperty('rows');
        expect(modelOf(team({ space: 'crm.rows.loan', rows: { by: ['state', 'who'], at: 'due', days: 90 } })).kinds.loan)
            .toMatchObject({ space: 'crm.rows.loan', rows: { by: ['state', 'who'], at: 'due', days: 90 } });
        const error = (raw: unknown) => { const o = parseAppModel(page(raw)); return o && 'error' in o ? o.error : ''; };
        expect(error(block({ loan: { ...loan, rows: true } }))).toContain('kinds.loan.rows is for "store": "team"');
        expect(error(block({ loan: { ...loan, space: 'x' } }))).toContain('kinds.loan.space is for "store": "team"');
        expect(error(team({ space: 'a b' }))).toContain('kinds.loan.space');
        expect(error(team({ rows: { by: ['nope'] } }))).toContain('rows.by');
        expect(error(team({ rows: { by: ['thing', 'who', 'due', 'state'] } }))).toContain('at most 3');
        expect(error(team({ rows: { at: 'who' } }))).toContain('rows.at');
        expect(error(team({ rows: { days: 0 } }))).toContain('rows.days');
        expect(error(team({ rows: { index: ['who'] } }))).toContain('"index"');
        expect(modelOf(team({ rows: { gone: 'deleted_at' } })).kinds.loan!.rows).toEqual({ gone: 'deleted_at' });
        expect(error(team({ rows: { gone: 'who' } }))).toContain('rows.gone');
        expect(modelOf(team({ fields: { ...loan.fields, price: { type: 'money', label: 'Price', minor: true } } })).kinds.loan!.fields.price).toMatchObject({ type: 'money', minor: true });
        expect(error(team({ fields: { ...loan.fields, price: { type: 'number', label: 'Price', minor: true } } }))).toContain('price.minor');
    });

    it('may be the documents of the workspace, which have a title and a text', () => {
        const doc = { title: { type: 'text', label: 'Title' }, markdown: { type: 'markdown', label: 'Text' }, state: { type: 'choice', label: 'State', options: { a: 'A' } } };
        const of = (more: Record<string, unknown>) => parseAppModel(page(block({ note: { ...loan, title: 'title', store: 'team', documents: true, fields: doc, ...more } })));
        const error = (more: Record<string, unknown>) => { const o = of(more); return o && 'error' in o ? o.error : ''; };
        expect(of({})).toMatchObject({ model: { kinds: { note: { documents: true } } } });
        expect(error({ rows: true })).toContain('not both');
        expect(error({ store: 'mine' })).toContain('kinds.note.documents is for');
        expect(error({ fields: { title: doc.title, markdown: { type: 'longtext', label: 'x' } } })).toContain('"markdown"');
    });

    it('is named in the data map, and a move of the table says that the records stay behind', () => {
        const row = mapFromModel(modelOf(team({ space: 'crm.rows.loan', rows: true })), '2026-12-25T00:00:00.000Z').held[0]!;
        expect(row).toMatchObject({ what: 'crm.rows.loan', where: 'organism-rows', shape: 'one-per-thing' });
        const report = modelReport(page(team({})), page(team({ rows: true })))!;
        expect(report.changes[0]).toMatchObject({ what: 'loan', change: 'rows' });
        expect(report.problems.join(' ')).toContain('stay where they were');
        expect(modelReport(page(team({ rows: true })), page(team({ rows: { by: ['who'] } })))!.problems).toEqual([]);
    });
});

describe('a change', () => {
    it('tells a rename from a removal by `was`', () => {
        const { due, ...rest } = loan.fields;
        const next = modelOf(changed({ ...rest, back: { type: 'datetime', label: 'Due', was: 'due' }, note: { type: 'text', label: 'Note' } }));
        expect(diffModels(modelOf(block()), next)).toEqual([
            { what: 'loan.due', change: 'renamed', from: 'due', to: 'back' },
            { what: 'loan.back', change: 'type', from: 'date', to: 'datetime' },
            { what: 'loan.note', change: 'added' },
        ]);
        expect(diffModels(modelOf(block()), modelOf(changed(rest)))).toEqual([{ what: 'loan.due', change: 'removed' }]);
        expect(due).toBeTruthy();
    });
});

describe('where the model is used', () => {
    const use = modelUse(page(block()), modelOf(block()));
    it('finds each bound component, its places and their fields', () => {
        expect(use.components.map((c) => [c.component, c.kind, c.places])).toEqual([
            ['records', 'loan', { title: ['thing'], person: ['who'], end: ['due'], actions: ['state'] }],
            ['form', 'loan', { fields: ['thing', 'due'] }],
        ]);
    });
    it('finds the app\'s own reads, and none in a comment or a text', () => {
        expect(use.readsOf('due').map((r) => r.code)).toEqual([
            'function late(l) { return l.due < today(); } /* l.due */',
            'const s = `due ${late(x) ? x.due : \'\'} .due`;',
        ]);
        const text = page(block());
        expect(text.split('\n')[use.readsOf('due')[0]!.line - 1]).toContain('function late');
    });
    it('names a field a component asks for and the model lacks', () => {
        const code = CODE.replace("title: 'thing'", "title: 'thingy'");
        const out = modelReport(null, page(block(), code));
        expect(out!.problems).toEqual([expect.stringContaining('"title" asks for "thingy", which loan does not have')]);
    });
    it('follows destructuring, and a component without fields uses them all', () => {
        const code = 'const { loan: l } = AIMEAT.data.model();\nA.records({ target: x, from: l });\nA.records({ from: other });';
        const out = modelUse(page(block(), code), modelOf(block()));
        expect(out.components.map((c) => c.places)).toEqual([{ '*': ['thing', 'who', 'due', 'state'] }]);
        expect(fieldUse(page(block(), code), modelOf(block())).loan!.due).toEqual([{ component: 'records', line: expect.any(Number), places: ['*'] }]);
    });
});

describe('who writes a kind', () => {
    const by = (writers: unknown, over = {}) => block({ loan: { ...loan, ...over, writers } });
    const error = (raw: unknown) => { const o = parseAppModel(page(raw)); return o && 'error' in o ? o.error : ''; };
    it('is one of three, takes the name origin from the fields, and a change of it is named', () => {
        expect(modelOf(by(['agent', 'person'])).kinds.loan!.writers).toEqual(['person', 'agent']);
        expect([error(by(['robot'])), error(by([])), error(by('ai'))].every((e) => e.includes('kinds.loan.writers'))).toBe(true);
        expect(error(by(['ai'], { fields: { ...loan.fields, origin: { type: 'text', label: 'x' } } }))).toContain('fields.origin');
        expect(diffModels(modelOf(block()), modelOf(by(['person', 'ai'])))).toEqual([{ what: 'loan', change: 'writers', from: '', to: 'person, ai' }]);
    });
    it('is in the data map', () => {
        const writers = (raw: unknown) => mapFromModel(modelOf(raw), '2026-12-25T00:00:00.000Z').held[0]!.writers;
        expect(writers(block())).toEqual(['person-in-the-ui']);
        expect(writers(by(['person', 'ai', 'agent']))).toEqual(['person-in-the-ui', 'the-app-for-the-person', 'an-agent']);
    });
});

describe('a list of sources', () => {
    it('counts each kind it names, a bare one too', () => {
        const both = { loan, item: { ...loan, label: 'Item' } };
        const code = 'const model = AIMEAT.data.model();\nAIMEAT.atelier.graph({ target: x, from: [model.loan, { from: model.item }] });';
        expect(modelUse(page(block(both), code), modelOf(block(both))).components.map((c) => c.kind).sort()).toEqual(['item', 'loan']);
    });
});

describe('a model that the page hands on', () => {
    it('is followed through a second name, and a record found in a kind is not the kind', () => {
        const kinds = { loan, item: { ...loan, label: 'Item' } };
        const code = "var model = null;\nfunction start() { var mine = AIMEAT.data.model(); model = mine; }\n"
            + "function show(l) { var item = find(model.item, l.item), i = l.item && item; keep(K.records({ target: b, from: model.loan, fields: { title: 'thing' } })); K.list({ items: rows(item, i) }); }";
        expect(modelUse(page(block(kinds), code), modelOf(block(kinds))).components.map((c) => [c.component, c.kind])).toEqual([['records', 'loan']]);
    });
});

describe('a page in several scripts', () => {
    it('finds a component in a script before the one that makes the model, and takes no field from `with`', () => {
        const kinds = { loan, item: { ...loan, label: 'Item', title: 'name', fields: { name: { type: 'text', label: 'Name' }, loan: { type: 'text', label: 'Loan' } } } };
        const code = `var model = null;
function draw() { K.records({ target: a, from: model.item, with: [model.loan], fields: { title: 'name' } }); }
</script><script>
model = AIMEAT.data.model(); draw();`;
        const got = modelUse(page(block(kinds), code), modelOf(block(kinds))).components;
        expect(got.map((c) => [c.component, c.kind, c.places])).toEqual([['records', 'item', { title: ['name'] }]]);
    });
});

describe('the views a list opens', () => {
    it('counts the form and the record view, and the form leaves out what only code sets', () => {
        const kinds = { loan: { ...loan, fields: { ...loan.fields, state: { ...(loan.fields.state as object), readonly: true } } } };
        const code = "const { loan } = AIMEAT.data.model();\nA.records({ from: loan, fields: { title: 'thing' }, onPick: 'open', actions: ['edit'] });\nA.editRecord(loan, null);";
        const shown = fieldUse(page(block(kinds), code), modelOf(block(kinds))).loan!;
        expect(shown.due!.map((u) => u.component)).toEqual(['editRecord', 'openRecord', 'editRecord']);
        expect(shown.state!.map((u) => u.component)).toEqual(['openRecord']);
    });
    it('follows what the kind says its forms ask, both dates of a choice of days, and what an action asks', () => {
        const kinds = { loan: { ...loan, fields: { ...loan.fields, start: { type: 'date', label: 'From' } } } };
        const code = "var model = AIMEAT.data.model();\nmodel.loan.form(['thing', { name: 'start', to: 'due', taken: function (l, v) { return l.thing === v.thing; } }]);\n"
            + "A.records({ from: model.loan, fields: { title: 'thing' }, add: true, actions: [{ id: 'give', fields: ['who', { name: 'note', label: 'Note' }], run: give }] });";
        const got = modelUse(page(block(kinds), code), modelOf(block(kinds)));
        expect(got.components.map((c) => [c.component, c.places, c.unknown])).toEqual([
            ['form', { fields: ['thing', 'start', 'due'] }, []],
            ['records', { title: ['thing'], actions: ['who'] }, []],
            ['editRecord', { '*': ['thing', 'start', 'due'] }, []],
        ].sort((a, b) => got.components.findIndex((c) => c.component === a[0]) - got.components.findIndex((c) => c.component === b[0])));
        expect(modelReport(null, page(block(kinds), code.replace("to: 'due'", "to: 'until'")))!.problems).toEqual([expect.stringContaining('"until"')]);
    });
});

describe('a field that applies only sometimes', () => {
    const withWhen = (when: unknown) => ({ loan: { ...loan, fields: { ...loan.fields, note: { type: 'text', label: 'Note', when } } } });
    it('is read when it names another field and a value it can hold', () => {
        expect(modelOf(block(withWhen({ state: 'back', due: true }))).kinds.loan!.fields.note!.when).toEqual({ state: 'back', due: true });
        expect(modelOf(block(withWhen({ state: ['out', 'back'] }))).kinds.loan!.fields.note!.when).toEqual({ state: ['out', 'back'] });
    });
    it.each([[{ status: 'back' }, 'names "status"'], [{ note: 'x' }, 'names "note"'], [{ state: 'gone' }, 'not one of out, back'], [{}, 'names another field'], [{ state: null }, 'a value, a list of values'], ['state', 'names another field']])('is refused as %j', (when, says) => {
        const out = parseAppModel(page(block(withWhen(when))));
        expect(out && 'error' in out ? out.error : '').toContain(says);
    });
    it('is a change that says what it reaches, and a form of the page counts the field it depends on', () => {
        const code = "var model = AIMEAT.data.model();\nA.form({ from: model.loan, fields: ['note', { name: 'why', label: 'Why', when: { state: 'back' } }, { name: 'who', when: function (v) { return v.due; } }] });";
        const out = modelReport(page(block(withWhen({ state: 'back' })), code), page(block(withWhen({ state: 'out' })), code))!;
        expect(out.changes.map((c) => [c.what, c.change, c.reaches.components.length])).toEqual([['loan.note', 'when', 1]]);
        expect(modelUse(page(block(withWhen({ state: 'back' })), code), modelOf(block(withWhen({ state: 'back' })))).components[0]!.places.fields!.sort()).toEqual(['due', 'note', 'state', 'who']);
    });
});

describe('the answer of a draft write', () => {
    it('says which component and which line a change reaches', () => {
        const { due: _due, ...rest } = loan.fields;
        void _due;
        const out = modelReport(page(block()), page(changed({ ...rest, back: { type: 'date', label: 'Due', was: 'due' } })))!;
        expect(out.changes).toHaveLength(1);
        expect(out.changes[0]!.reaches.components).toEqual([
            expect.stringMatching(/^records, line \d+: end$/), expect.stringMatching(/^form, line \d+/),
        ]);
        expect(out.changes[0]!.reaches.code.map((c) => c.code)).toContainEqual(expect.stringContaining('l.due'));
        expect(out.problems[0]).toContain('"end" asks for "due"');
    });
    it('says it when a finished page reads its model nowhere, and not while the page is still being written', () => {
        const unread = page(block(), 'AIMEAT.data.action("x/y", "state").then(function (s) { AIMEAT.atelier.records({ target: box, items: s.loans }); });');
        expect(modelReport(null, unread + '</body></html>')!.problems[0]).toContain('nothing on it reads the model');
        expect(modelReport(null, unread)!.problems).toEqual([]);
        expect(modelReport(null, page(block(), 'var m = AIMEAT.data.model({ load: load }); draw(m);') + '</body></html>')!.problems).toEqual([]);
    });
    it('is nothing for an app with no model, and warns when a model goes away', () => {
        expect(modelReport('<p></p>', '<p></p>')).toBeNull();
        expect(modelReport(page(block()), '<p></p>')!.problems[0]).toContain('no longer declares');
        expect(modelReport(page(block()), page(block()))!.changes).toEqual([]);
    });
});

describe('the scan', () => {
    it('keeps the length and pairs the brackets around texts, comments and regular expressions', () => {
        const code = "f({ a: ')', b: /[)/]\\/}/g, c: `x${g({ d: 1 })}y)` /* } */ }); // )";
        const { bare, closeOf } = scanScript(code);
        expect(bare).toHaveLength(code.length);
        expect(code[closeOf.get(1)!]).toBe(')');
        expect(closeOf.get(1)).toBe(code.indexOf('); //') );
    });
    // A scan that reads the page once per character needs hours for these; the limit is far above a loaded machine.
    it('reads a large hostile page to its end', { timeout: 120_000 }, () => {
        for (const junk of ['a'.repeat(900_000), '.f({'.repeat(200_000), '{a,'.repeat(250_000), 'a = '.repeat(200_000), '/'.repeat(400_000), '`${'.repeat(250_000)]) {
            expect(modelReport(null, page(block(), junk))!.kinds.loan!.fields).toBe(4);
        }
    });
});


describe('conditions, steps and the components that read them', () => {
    const state = { type: 'choice', label: 'State', options: { out: 'Lent', back: { label: 'Returned', tone: 'ok' } }, moves: [{ label: 'Returned', from: 'out', to: 'back' }] };
    const late = { late: { label: 'Late', tone: 'err', when: { state: 'out', due: { before: 'today' } } } };
    const kind = (over: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => ({ ...loan, conditions: late, ...over, fields: { ...loan.fields, state, ...fields } });
    const error = (k: unknown) => { const o = parseAppModel(page(block({ loan: k }))); return o && 'error' in o ? o.error : ''; };

    it('are read, and a wrong one is named', () => {
        const read = modelOf(block({ loan: kind() })).kinds.loan!;
        expect([Object.keys(read.conditions!), read.fields.state!.moves!.length, read.fields.state!.options]).toEqual([['late'], 1, ['out', 'back']]);
        expect(error(kind({ conditions: { late: { label: 'Late', when: { due: { under: 3 } } } } }))).toContain('.when.due.under');
        expect(error(kind({ conditions: { late: { label: 'Late', when: { ends: { before: 'today' } } } } }))).toContain('"ends"');
        expect(error(kind({ conditions: { late: { label: 'Late', when: { due: { before: 'soon' } } } } }))).toContain('.when.due.before');
        expect(error(kind({}, { state: { ...state, moves: [{ label: 'x', from: 'out', to: 'gone' }] } }))).toContain('.moves[0].to');
        expect(error(kind({}, { who: { type: 'text', label: 'x', moves: state.moves } }))).toContain('.moves');
    });
    it('say whose a step is, what it must be given and a moment counted from now', () => {
        const step = (more: Record<string, unknown>) => ({ state: { ...state, moves: [{ label: 'Returned', from: 'out', to: 'back', ...more }] }, seen: { type: 'datetime', label: 'Seen', default: 'now+1d' } });
        const read = modelOf(block({ loan: kind({ conditions: { late: { label: 'Late', when: { seen: { before: 'now-4h' } } } } }, step({ by: 'person', ask: [{ name: 'who', required: true }] })) })).kinds.loan!;
        expect(read.fields.state!.moves![0]).toMatchObject({ by: 'person', ask: ['who'], must: ['who'] });
        expect(read.fields.seen!.default).toBe('now+1d');
        expect(error(kind({}, step({ by: 'boss' })))).toContain('.by');
        expect(error(kind({}, { seen: { type: 'datetime', label: 'Seen', default: 'now-4x' } }))).toContain('.default');
        expect(error(kind({ tools: ['move'] }, step({ by: 'person' })))).toContain('person');
    });
    it('are named when they change', () => {
        const next = kind({ conditions: { late: { ...late.late, when: { state: 'out', due: { before: 'today+2' } } } } }, { state: { ...state, moves: [{ label: 'Returned', from: 'out', to: 'back' }, { label: 'Again', from: 'back', to: 'out' }] } });
        const changes = diffModels(modelOf(block({ loan: kind() })), modelOf(block({ loan: next })));
        expect(changes.map((c) => c.change).sort()).toEqual(['condition', 'moves']);
    });
    it('are found where a component names them, each variable in its own function', () => {
        const other = { ...loan, title: 'what', fields: { what: { type: 'text', label: 'What' }, paid: { type: 'yesno', label: 'Paid' } } };
        const code = `const { loan, cost } = AIMEAT.data.model();
const views = {
  a(m) { const seen = loan.view(); AIMEAT.atelier.filters({ from: seen, fields: ['who'], conditions: ['late'] }); AIMEAT.atelier.kanban({ target: m, from: seen, by: 'state' }); },
  b(m) { const seen = cost.view(); AIMEAT.atelier.records({ target: m, from: seen, fields: { title: 'what', state: 'paid' } }); },
};
AIMEAT.atelier.statRow({ tiles: [{ from: loan, where: 'late' }, { from: cost, where: { paid: true } }] });
AIMEAT.atelier.chart({ from: loan, by: 'when' });`;
        const both = modelOf({ ...block(), kinds: { loan: kind(), cost: other } });
        const use = modelUse(page({ ...block(), kinds: { loan: kind(), cost: other } }, code), both);
        const of = (name: string) => use.components.filter((c) => c.component === name).map((c) => c.kind);
        expect([of('filters'), of('kanban'), of('records'), of('statRow')]).toEqual([['loan'], ['loan'], ['cost'], ['loan', 'cost']]);
        // A page drawn for whichever kind it is given names none, though another function has a variable of the same name.
        const any = modelUse(page({ ...block(), kinds: { loan: kind(), cost: other } }, `${code}
function page(name) { const seen = views[name] || (views[name] = model[name].view()); AIMEAT.atelier.kanban({ from: seen, by: 'nothing' }); }`), both);
        expect(any.components.filter((c) => c.component === 'kanban').map((c) => c.kind)).toEqual(['loan']);
        const chained = modelUse(page(block(), 'const { loan } = window.model = AIMEAT.data.model(); AIMEAT.atelier.records({ from: loan });'), modelOf(block()));
        expect(chained.components.map((c) => [c.component, c.kind])).toEqual([['records', 'loan']]);
        const report = modelReport(null, page({ ...block(), kinds: { loan: kind(), cost: other } }, code))!;
        expect(report.problems).toHaveLength(1);
        expect(JSON.stringify(report.problems)).toContain('when');
    });
});
