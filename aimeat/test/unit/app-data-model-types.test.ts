/**
 * @file test/unit/app-data-model-types.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node makes of the parts of a data model that hold more than one plain value: the check at
 *   publish (services/app-model/data-model-types.ts), the browser reading of the same block, what a change is called, the
 *   app tools an AI reads and the data map. The two readings agree: every value the check takes as a default is one
 *   the page's own check (sdk-libs/data/model-fields.js) takes in a record.
 * @version-history
 *   v1.1.0 — 2026-12-28 — `plural`, and a tool with a button: `label`, `given`, `when`, and a name that says its kind.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { AppToolsDocSchema } from '../../src/models/app-tool-schemas.js';
import { parseAppModel, modelBlock, diffModels, type AppModel } from '../../src/services/app-model/data-model.js';
import { modelReport } from '../../src/services/app/data-model-report.js';
import { toolsFromModel } from '../../src/services/app-model-tools/internal/tools.js';
import { isModelTool } from '../../src/services/app-model-tools/binding.js';
import { mapFromModel } from '../../src/services/data-map/data-map-from-model.js';
import { checkMap } from '../../src/services/data-map/data-map-check.js';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { fieldsOf, problemOf } from '../../src/static/sdk-libs/data/model-fields.js';

const name = { type: 'text', label: 'Name', languages: ['fi', 'en'] };
const events = { type: 'lines', label: 'Events', title: 'title', fields: { date: { type: 'date', label: 'Date', required: true }, title: { type: 'text', label: 'What' } } };
const cash = { type: 'object', label: 'Cash', fields: { date: { type: 'date', label: 'Day' }, amount: { type: 'money', label: 'Amount', currency: 'EUR' } } };
const days = { type: 'choice', many: true, numbers: true, label: 'Days', options: [{ value: 1, label: 'Mon' }, { value: 0, label: 'Sun' }] };
const plan = { label: 'Plan', store: 'mine', personal: true, domains: [], why: 'To see how the money lasts.', title: 'name', fields: { name, events, cash, days } as Record<string, unknown> };

const block = (kinds: unknown, more: object = {}) => ({ app: 'budget', what: 'Plans of a budget.', usedFor: 'Knowing what is left.', ...more, kinds });
const page = (model: unknown, code = 'AIMEAT.data.model();') => `<!doctype html><script type="application/json" id="aimeat-model">${JSON.stringify(model)}</script><script>${code}</script>`;
const problem = (raw: unknown) => { const out = parseAppModel(page(raw)); return out && 'error' in out ? out.error : ''; };
const modelOf = (raw: unknown): AppModel => { const out = parseAppModel(page(raw)); if (!out || 'error' in out) throw new Error(out ? out.error : 'none'); return out.model; };
const withField = (more: Record<string, unknown>) => block({ plan: { ...plan, fields: { ...plan.fields, ...more } } });
const withKind = (more: Record<string, unknown>, top: object = {}) => block({ plan: { ...plan, ...more } }, top);

describe('the check at publish', () => {
    it('takes the fields that hold more than one value', () => {
        const fields = modelOf(block({ plan })).kinds.plan!.fields;
        expect(fields.name!.languages).toEqual(['fi', 'en']);
        expect(Object.keys(fields.events!.fields!)).toEqual(['date', 'title']);
        expect(fields.days).toMatchObject({ many: true, numbers: true });
    });

    it('names the field, also inside another, and says what it should be', () => {
        const x = (more: object) => ({ x: { label: 'X', ...more } });
        for (const [field, at] of [
            [{ type: 'number', languages: ['fi', 'en'] }, 'fields.x.languages'],
            [{ type: 'text', languages: 'fi' }, 'fields.x.languages'],
            [{ type: 'lines' }, 'fields.x.fields'],
            [{ type: 'lines', fields: { l: events } }, 'fields.x.fields.l'],
            [{ type: 'object', fields: { a: { type: 'nothing', label: 'A' } } }, 'fields.x.fields.a.type'],
            [{ type: 'lines', title: 'gone', fields: { a: { type: 'text', label: 'A' } } }, 'fields.x.title'],
            [{ type: 'text', many: true }, 'fields.x.many'],
            [{ type: 'localtime', zone: 'gone' }, 'fields.x.zone'],
            [{ type: 'localtime', dayAfter: true }, 'fields.x.dayAfter'],
        ] as const) expect(problem(withField(x(field))), JSON.stringify(field)).toContain(at);
    });

    it('takes as a default what the page\'s own check takes in a record, and refuses what it refuses', () => {
        const cases: [Record<string, unknown>, unknown[], unknown[]][] = [
            [{ type: 'time' }, ['09:30', '23:59'], ['9:30', '24:00']],
            [{ type: 'month' }, ['2027-01'], ['2027-13', '2027']],
            [{ type: 'monthday' }, [1, 31], [0, 32, 1.5]],
            [{ type: 'zone' }, ['Europe/Helsinki'], ['Europe/Nowhere']],
            [days, [[1], [1, 0]], [[7]]],
        ];
        for (const [def, right, wrong] of cases) {
            const own = fieldsOf({ x: { label: 'X', ...def } });
            const browser = (v: unknown) => problemOf(own, { id: 'a', x: v });
            const server = (v: unknown) => problem(withField({ x: { label: 'X', ...def, default: v } }));
            for (const v of right) expect([server(v), browser(v)], JSON.stringify(v)).toEqual(['', null]);
            for (const v of wrong) { expect(server(v), JSON.stringify(v)).toContain('fields.x.default'); expect(browser(v), JSON.stringify(v)).toMatchObject({ field: 'x' }); }
        }
    });

    it('holds a kind\'s place to the places of the block', () => {
        const places = { adults: { label: 'The adults', kind: 'family-adults' } };
        const team = { store: 'team', place: 'adults' };
        expect(modelOf(withKind(team, { places })).kinds.plan!.place).toBe('adults');
        expect(problem(withKind(team))).toContain('kinds.plan.place');
        expect(problem(withKind({ store: 'mine', place: 'adults' }, { places }))).toContain('"store": "team"');
        expect(problem(withKind(team, { places: { adults: { label: 'The adults' } } }))).toContain('places.adults');
        expect(problem(withKind(team, { places: { adults: { label: 'x', kind: 'a', choose: true } } }))).toContain('places.adults');
    });

    it('holds a memory key to one kind and away from the apps\' own records', () => {
        expect(modelOf(withKind({ key: 'budget.plans.<id>', tags: ['budget'] })).kinds.plan).toMatchObject({ key: 'budget.plans.<id>', tags: ['budget'] });
        for (const key of ['apps.other.html.<id>', 'plans', 'budget.<id>x', 'budget..a', '<id>.plans']) expect(problem(withKind({ key })), key).toContain('kinds.plan.key');
        expect(problem(withKind({ store: 'team', key: 'budget.plans.<id>' }))).toContain('kinds.plan.key');
        expect(problem(block({ plan: { ...plan, key: 'budget.plans.<id>' }, old: { ...plan, key: 'budget.plans.old' } }))).toContain('budget.plans');
    });
});

describe('a change of the block', () => {
    it('says where a kind moved to, and names an inner field by its path', () => {
        const was = modelOf(withKind({ key: 'budget.plans.<id>' }));
        const now = modelOf(block({ plan: { ...plan, key: 'budget.all.<id>', fields: { ...plan.fields, cash: { ...cash, fields: { amount: cash.fields.amount } } } } }));
        const changes = diffModels(was, now);
        expect(changes).toEqual(expect.arrayContaining([expect.objectContaining({ what: 'plan', change: 'key' }), expect.objectContaining({ what: 'plan.cash.date', change: 'removed' })]));
        const report = modelReport(page(withKind({ key: 'budget.all.<id>' })), page(withKind({ key: 'budget.plans.<id>' })));
        expect(JSON.stringify(report)).toContain('budget.plans.<id>');
    });
});

describe('the app tools and the data map', () => {
    const action = { name: 'book', action: 'ext:budget-booking:book', description: 'Books a free time in the calendar.', input: { type: 'object', properties: { start: { type: 'string' } }, required: ['start'] } };
    const toolsOf = (raw: unknown) => { const html = page(raw); return toolsFromModel('budget.html', modelBlock(html)!, modelOf(raw)); };

    it('describe a value of several parts so that an AI can give it', () => {
        const save = toolsOf(withKind({ tools: ['save'] })).find((t) => t.name === 'plan_save')!;
        const props = (save.inputSchema as any).properties;
        expect(Object.keys(props.name.properties)).toEqual(['fi', 'en']);
        expect(props.events.items.properties).toMatchObject({ id: { type: 'string' }, date: { type: 'string' } });
        expect(props.days).toMatchObject({ type: ['array', 'null'], items: { type: 'number', enum: [1, 0] } });
        expect(Object.keys(props.cash.properties)).toEqual(['date', 'amount']);
    });

    it('take a tool bound to an action of the app\'s own extension, which the next publish can take away', () => {
        const tools = toolsOf(withKind({ tools: ['list', action] }));
        const book = tools.find((t) => t.name === 'plan_book')!;
        expect(book).toMatchObject({ action_id: 'ext:budget-booking:book', description: action.description, inputSchema: action.input });
        expect(isModelTool(book)).toBe(true);
        expect(isModelTool({ name: 'plan_book', action_id: action.action })).toBe(false);
        expect(AppToolsDocSchema.safeParse({ version: 1, tools }).success).toBe(true);
        for (const wrong of [{ ...action, action: 'https://elsewhere.test' }, { ...action, name: 'save' }, { ...action, description: 'Books' }, { ...action, input: { type: 'string' } }]) {
            expect(problem(withKind({ tools: [wrong] })), JSON.stringify(wrong)).toContain('kinds.plan.tools');
        }
    });

    it('make a button of a tool with a label, and refuse what the page could not fill in', () => {
        const button = { ...action, name: 'plan_book', label: { en: 'Book', fi: 'Varaa' }, given: { start: 'id' }, when: { days: [1] } };
        const kind = modelOf(withKind({ tools: [button] })).kinds.plan!;
        // The tool is plan_book, not plan_plan_book.
        expect(kind.actions).toEqual([expect.objectContaining({ name: 'book', label: button.label, given: { start: 'id' } })]);
        expect(toolsOf(withKind({ tools: [button] })).map((t) => t.name)).toEqual(['plan_book']);
        for (const wrong of [{ label: 7 }, { given: { end: 'id' } }, { given: { start: 'nowhere' } }, { given: 'id' }, { tone: 'loud' }, { when: 'late' }, { when: { nowhere: 1 } }]) {
            expect(problem(withKind({ tools: [{ ...button, ...wrong }] })), JSON.stringify(wrong)).toContain('kinds.plan.tools[0]');
        }
    });

    it('take what several records are called', () => {
        expect(modelOf(withKind({ plural: { en: 'Plans', fi: 'Suunnitelmat' } })).kinds.plan!.plural).toEqual({ en: 'Plans', fi: 'Suunnitelmat' });
        expect(problem(withKind({ plural: 3 }))).toContain('kinds.plan.plural');
    });

    it('say in the data map which key a record is under, what is inside a field, and which place holds it', () => {
        const AT = '2026-12-26T12:00:00.000Z';
        const map = mapFromModel(modelOf(withKind({ key: 'budget.plans.<id>', tools: [action] })), AT);
        expect(map.held[0]).toMatchObject({ what: 'budget.plans.<id>', shape: 'one-per-thing' });
        expect(map.held[0]!.holds).toContain('Cash (Day, Amount)');
        expect(map.machinery).toEqual(['extensions']);
        const team = mapFromModel(modelOf(withKind({ store: 'team', place: 'adults' }, { places: { adults: { label: 'The adults', kind: 'family-adults' } } })), AT);
        expect(team.held[0]!.why).toContain('"The adults"');
        expect(checkMap(map, AT).findings.map((f) => f.code).filter((c) => c !== 'DATAMAP_FORM_UNSTATED')).toEqual([]);
    });
});
