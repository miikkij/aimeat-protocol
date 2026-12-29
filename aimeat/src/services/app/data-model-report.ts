/**
 * @file src/services/app/data-model-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a draft write answers about the app's data model: what the write changed in it,
 *   which component and which code line each change reaches, and what no longer fits together.
 *
 *   The answer goes on every draft write of an app that declares a model, over REST and MCP alike
 *   (modelResponse beside servedMarksResponse), so the AI that changed a field sees its reach in the
 *   same answer and needs no second call. An app without a model gets nothing.
 *   modelView() is the same reading for the structure page: every field, and where it is shown.
 * @structure modelReport(before, after) · fieldUse(html, model) · modelView(html) · modelResponse(result)
 * @usage
 *   const report = modelReport(previousHtml, nextHtml);
 *   res.json(success(nodeId, { ...modelResponse(staged) }));
 * @version-history
 *   2026-12-29 — Calls the reading left out are named among the problems (security review portion 90, E-1).
 *   2026-12-28 — An unread model is told of modelApp().
 *   v1.3.0 — 2026-12-26 — A field inside another field is named by its path (`plan.cash.amount`); a kind whose place or
 *     memory key changed is a problem to act on; the tools bound to the app's own extension are listed.
 *   v1.2.0 — 2026-12-25 — `tools`: the app tools the model offers.
 *   v1.1.0 — 2026-12-25 — A changed condition or step of a choice says which components it reaches.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { parseAppModel, diffModels, type AppModel, type ModelChange, type ModelField, type ModelKind, type ModelText } from '../app-model/data-model.js';
import { modelUse, type ComponentUse, type ModelUse } from './internal/data-model-use.js';

/** Code lines named per change; the count says how many more there are. */
const LINES_SHOWN = 12;

export interface ModelReach {
    /** Component calls that show or ask the field: `records, line 812: title, when`. */
    components: string[];
    /** Lines of the app's own code that read a field of this name. */
    code: { line: number; code: string }[];
    more_code_lines?: number;
}

export interface ModelReport {
    /** Kind → how many fields it has and how many component calls use it. */
    kinds: Record<string, { fields: number; components: number }>;
    changes: (ModelChange & { reaches: ModelReach })[];
    /** The app tools the kinds offer (`tools`), which a publish writes into the app's tool manifest. */
    tools?: string[];
    problems: string[];
    note?: string;
}

/** The part of a component's places that reads one field, or null when none does. */
function placesWith(use: ComponentUse, field: string): string[] | null {
    const at = Object.keys(use.places).filter((p) => use.places[p]!.includes(field) || use.unknown.some((u) => u.place === p && u.field === field));
    for (const u of use.unknown) if (u.field === field && !at.includes(u.place)) at.push(u.place);
    return at.length ? at : null;
}

const says = (use: ComponentUse, places: string[]): string =>
    `${use.component}, line ${use.line}: ${places.map((p) => (p === '*' ? 'all fields' : p)).join(', ')}`;

export interface FieldShown { component: string; line: number; places: string[] }

/** Kind → field → the component calls that use it, for a page that shows a model whole. */
export function fieldUse(html: string, model: AppModel): Record<string, Record<string, FieldShown[]>> {
    const use = modelUse(html, model);
    return Object.fromEntries(Object.entries(model.kinds).map(([kind, k]) => [kind, Object.fromEntries(
        Object.keys(k.fields).map((f) => [f, use.components.filter((c) => c.kind === kind).flatMap((c) => {
            const at = placesWith(c, f);
            return at ? [{ component: c.component, line: c.line, places: at }] : [];
        })]),
    )]));
}

function reachOf(change: ModelChange, use: ModelUse): ModelReach {
    const [kind, field] = change.what.split('.') as [string, string | undefined];
    const names = field ? [...new Set([field, ...(change.change === 'renamed' && change.to ? [change.to] : [])])] : [];
    const components = use.components.filter((c) => c.kind === kind).flatMap((c) => {
        if (!field) return [says(c, Object.keys(c.places))];
        const at = [...new Set(names.flatMap((n) => placesWith(c, n) ?? []))];
        return at.length ? [says(c, at)] : [];
    });
    // A field that is new or only said in other words is read by no line that would now be wrong.
    const reads = field && !['added', 'label', 'required', 'when', 'moves', 'condition'].includes(change.change) ? use.readsOf(field) : [];
    return { components, code: reads.slice(0, LINES_SHOWN), ...(reads.length > LINES_SHOWN ? { more_code_lines: reads.length - LINES_SHOWN } : {}) };
}

/** Said when a whole page declares a model and reads its records some other way. */
const UNREAD = 'The page declares a data model and nothing on it reads the model: AIMEAT.data.model() is not called, so the lists, forms and saves on it are code of your own, and a changed field reaches none of them. '
    + 'AIMEAT.atelier.modelApp({ title }) makes the whole app from it; in a page of your own, read the records through it. When your own extension keeps them: var model = AIMEAT.data.model({ load: () => <the call that answers { <kind>: [records], … }>, save: (kind, rec) => <the call that stores one>, refusals: { <CODE>: { field, message } } }), '
    + 'then records({ from: model.<kind>, … }) and form({ from: model.<kind>, … }). An action that asks something first takes `fields` and `run: (rec, values) => …`.';

/** What the reading left out, so that a field it lists nowhere is not taken for one the page does not use. */
function notRead(unread: ModelUse['unread']): string[] {
    return [
        ...(unread.from === null ? [] : [`This page has more component calls than are counted here: from line ${unread.from} on they are not, so a field may be shown there although nothing here names it.`]),
        ...(unread.long.length ? [`The component call on line ${unread.long.join(', ')} is too long to read here, so the fields it shows are not counted. Move its long part into a variable or a function before the call.`] : []),
    ];
}

/** Whether a finished page leaves its model unread. A page written in parts is not finished before its end tag. */
function isUnread(html: string, use: ModelUse): boolean {
    return use.components.length === 0 && /<\/html\s*>/i.test(html) && !/\bdata\s*\.\s*model\s*\(/.test(html);
}

/**
 * The report for one write. `before` is the page the write replaced (the draft, else the live app),
 * or null for a first draft, whose model is all new and so lists no changes.
 */
export function modelReport(before: string | null, after: string): ModelReport | null {
    const now = parseAppModel(after);
    const old = before === null ? null : parseAppModel(before);
    const oldModel = old && 'model' in old ? old.model : null;
    if (!now) {
        return oldModel ? { kinds: {}, changes: [], problems: ['The page no longer declares its data model (the aimeat-model block). Its collections and every component bound to them stop working.'] } : null;
    }
    if ('error' in now) return { kinds: {}, changes: [], problems: [`The data model cannot be read: ${now.error}.`] };

    const use = modelUse(after, now.model);
    const kinds = Object.fromEntries(Object.entries(now.model.kinds).map(([name, k]) => [name, {
        fields: Object.keys(k.fields).length, components: use.components.filter((c) => c.kind === name).length,
    }]));
    const changes = oldModel ? diffModels(oldModel, now.model).map((c) => ({ ...c, reaches: reachOf(c, use) })) : [];
    const problems = use.components.flatMap((c) => c.unknown.map((u) =>
        `${c.component}, line ${c.line}: "${u.place}" asks for "${u.field}", which ${c.kind} does not have.`));
    problems.push(...notRead(use.unread));
    if (isUnread(after, use)) problems.push(UNREAD);
    for (const c of changes) {
        if (c.change === 'space' || c.change === 'place' || c.change === 'key' || c.change === 'rows' && (c.from === 'null' || c.to === 'null')) {
            problems.push(`${c.what} is kept in another place now (${c.change}: ${c.from} → ${c.to}). The records stored until now stay where they were and the app no longer reads them: move them, or keep the old place.`);
        }
        if (c.change === 'in') problems.push(`${c.what} is read from another part of the record now (${c.from} → ${c.to}). The values stored until now stay where they were and the app no longer shows them: move them, or keep the old place.`);
        if (c.change === 'many' && c.to === 'one') problems.push(`${c.what} takes one value now. A record that holds several keeps them as they are, and the form asks for one: join them first, or keep "many".`);
        if (c.change === 'removed' && c.what.includes('.')) {
            problems.push(`${c.what} was removed. Stored records keep the old value and nothing shows it; if it has a new name, say so in the new field: "was": "${c.what.split('.').at(-1)}".`);
        }
    }
    const tools = Object.entries(now.model.kinds).flatMap(([name, k]) => [...(k.tools ?? []), ...(k.actions ?? []).map((t) => t.name)].map((t) => `${name}_${t}`));
    return {
        kinds, changes, ...(tools.length ? { tools } : {}), problems,
        ...(changes.length ? { note: 'Components bound to the model follow it by themselves. Read the code lines under `reaches`: those are the app\'s own and may need the change too.' } : {}),
    };
}

export interface ModelViewKind extends Pick<ModelKind, 'label' | 'store' | 'why' | 'personal'> {
    name: string;
    fields: { name: string; label: ModelText; type: ModelField['type']; required: boolean; to?: string; shown_in: FieldShown[] }[];
}

/** The page's model with the places each field is shown in, or null when it declares none that reads. */
export function modelView(html: string): { kinds: ModelViewKind[]; problems: string[] } | null {
    const parsed = parseAppModel(html);
    if (!parsed) return null;
    if ('error' in parsed) return { kinds: [], problems: [`The data model cannot be read: ${parsed.error}.`] };
    const { model } = parsed;
    const shown = fieldUse(html, model);
    return {
        kinds: Object.entries(model.kinds).map(([name, k]) => ({
            name, label: k.label, store: k.store, why: k.why, ...(k.personal !== undefined ? { personal: k.personal } : {}),
            fields: Object.entries(k.fields).map(([f, d]) => ({
                name: f, label: d.label, type: d.type, required: !!d.required, ...(d.to ? { to: d.to } : {}), shown_in: shown[name]?.[f] ?? [],
            })),
        })),
        problems: modelReport(null, html)?.problems ?? [],
    };
}

/** The report as a draft write's answer carries it, or nothing. */
export function modelResponse(result: object): { data_model?: ModelReport } {
    const report = 'dataModel' in result ? result.dataModel as ModelReport | null | undefined : undefined;
    return report ? { data_model: report } : {};
}
