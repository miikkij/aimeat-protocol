/**
 * @file public/views/profile/offers/data-search.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data tab of a data product's page: what its rows are (current state, time series or
 *   events), the days they cover, how long a collected history is kept, and a search of the rows by
 *   period, conditions and order. The search is the node's own (GET /v1/datapackages/{owner}/{name}/rows/
 *   {table}: from, to, filter, orderby), so the page shows what every other reader gets, and "Copy search
 *   address" is that very request. The table follows each choice at once; a new version is read again when
 *   the page learns of it from the live update. Made of the component kit.
 * @structure periodRange · filterOf · searchOf · contentRows · DataTab
 * @usage html`<${DataTab} owner=${owner} name=${name} pkg=${pkg} schedule=${schedule} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { num, calendar, dateTime, dayKey } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import * as dp from '/js/services/dataproducts.js';
import { Facts } from '/components/Facts.js';
import { Section } from '/components/Section.js';
import { Fields } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Choice } from '/components/Choice.js';
import { DataTable } from '/components/DataTable.js';
import { Note } from '/components/Note.js';
import { Action, Actions } from '/components/Action.js';
import { d, errText, paceOf } from './data-model.js';

const PAGE = 50;
/** How long the page waits after a keystroke before it asks for the rows. */
const TYPING_MS = 300;
const NUMBERS = ['integer', 'number'];
const DATES = ['date', 'datetime'];

/** The conditions a column takes, by its type, each as the filter's operator. */
function opsOf(type) {
  if (NUMBERS.includes(type)) return [['eq', d('cols.op.eq')], ['ne', d('cols.op.ne')], ['gt', d('cols.op.gt')], ['ge', d('cols.op.gte')], ['lt', d('cols.op.lt')], ['le', d('cols.op.lte')]];
  if (DATES.includes(type)) return [['ge', d('search.dateOp.ge')], ['le', d('search.dateOp.le')], ...(type === 'date' ? [['eq', d('cols.op.eq')]] : [])];
  if (type === 'boolean') return [['eq', d('cols.op.eq')]];
  return [['contains', d('cols.op.contains')], ['eq', d('cols.op.eq')], ['ne', d('cols.op.ne')]];
}

const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The days a period choice means. "7 days" and "30 days" end on the last day the rows have, today at the
 * latest, so a product that stopped updating still shows its newest days.
 */
export function periodRange(choice, period, own, today) {
  if (!period || choice === 'all') return {};
  if (choice === 'own') return { from: own.from || undefined, to: own.to || undefined };
  const end = period.to > today && period.from <= today ? today : period.to;
  return { from: addDays(end, 1 - Number(choice)), to: end };
}

/** A column as the filter names it: its own name, or the name the OData metadata gives one with other signs in it. */
const columnRef = (name) => (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ? name : (/^[0-9]/.test(name) ? '_' : '') + name.replace(/[^A-Za-z0-9_]/g, '_'));
const quoted = (v) => `'${String(v).replace(/'/g, "''")}'`;

/** The conditions as one filter; a condition with no value yet asks for nothing. */
export function filterOf(conditions, fields) {
  return conditions.map(({ column, op, value }) => {
    const f = fields.find((x) => x.name === column);
    const v = String(value ?? '').trim();
    if (!f || v === '' || (NUMBERS.includes(f.type) && !Number.isFinite(Number(v)))) return null;
    const col = columnRef(column);
    // Letter case makes no difference to a person who looks for a word.
    if (op === 'contains') return `contains(tolower(${col}),${quoted(v.toLowerCase())})`;
    if (NUMBERS.includes(f.type) || f.type === 'boolean' || f.type === 'date') return `${col} ${op} ${v}`;
    // The day as the reader's clock has it: the table shows the times in that clock too.
    if (f.type === 'datetime') return `${col} ${op} ${new Date(`${v}T${op === 'le' ? '23:59:59' : '00:00:00'}`).toISOString()}`;
    return `${col} ${op} ${quoted(v)}`;
  }).filter(Boolean).join(' and ');
}

/** The search as the options of the rows address. */
export function searchOf({ choice, own, conditions, sort }, table, today) {
  return {
    ...periodRange(choice, table.period, own, today),
    filter: filterOf(conditions, table.schema?.fields || []),
    orderby: sort ? `${columnRef(sort.column)}${sort.desc ? ' desc' : ''}` : '',
  };
}

/** What the rows are, the days they cover and how long they are kept, for a Facts list. */
export function contentRows(content, period, schedule) {
  const kept = content?.history;
  return [
    content && { k: d('content.title'), v: d('content.kind.' + content.kind), sub: kept ? d('content.pace.' + paceOf(schedule)) : undefined },
    period && { k: d('content.period'), v: period.from === period.to ? calendar(period.from) : `${calendar(period.from)}–${calendar(period.to)}`, sub: d('content.days', { n: num(period.days) }) },
    kept && { k: d('content.keep'), v: d('content.months', { n: kept.keepMonths }) },
  ].filter(Boolean);
}

/** One cell as a person reads it. An integer stays as written: it can be a year or a number of an item. */
function cellWords(v, type) {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'date') return calendar(v);
  if (type === 'datetime') return dateTime(v);
  if (type === 'boolean') return v === true || v === 'true' ? t('common.yes') : t('common.no');
  if (type === 'number' && typeof v === 'number') return num(v, { maximumFractionDigits: 6 });
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > 120 ? { text: `${s.slice(0, 119)}…`, title: s } : s;
}

function Condition({ fields, value, onChange }) {
  const type = fields.find((f) => f.name === value.column)?.type;
  const pick = (column) => {
    const next = fields.find((f) => f.name === column)?.type;
    onChange({ column, op: opsOf(next)[0][0], value: next === 'boolean' ? 'true' : '' });
  };
  return html`<${Fields} cols=${3}>
    <${Select} label=${d('cols.filterColumn')} value=${value.column} options=${fields.map((f) => [f.name, f.name])} onChange=${pick} />
    <${Select} label=${d('cols.filterOp')} value=${value.op} options=${opsOf(type)} onChange=${(op) => onChange({ ...value, op })} />
    ${type === 'boolean'
      ? html`<${Select} label=${d('cols.filterValue')} value=${value.value} options=${[['true', t('common.yes')], ['false', t('common.no')]]} onChange=${(v) => onChange({ ...value, value: v })} />`
      : html`<${TextField} label=${d('cols.filterValue')} type=${NUMBERS.includes(type) ? 'number' : DATES.includes(type) ? 'date' : 'text'} step=${type === 'number' ? 'any' : undefined}
        value=${value.value} onInput=${(v) => onChange({ ...value, value: v })} />`}
  <//>`;
}

/** The search of one table; a new table starts it again (the caller gives it the table's name as key). */
function TableSearch({ owner, name, table, content, version, tables, onTable }) {
  const fields = table.schema?.fields || [];
  const timeColumn = table.period ? content?.timeColumn : undefined;
  const [q, setQ] = useState({ choice: '30', own: { from: table.period?.from || '', to: table.period?.to || '' }, conditions: [], sort: timeColumn ? { column: timeColumn, desc: true } : null });
  const [limit, setLimit] = useState(PAGE);
  const [found, setFound] = useState(null);   // { rows, total } | { failed }
  const patch = (p) => { setLimit(PAGE); setQ((cur) => ({ ...cur, ...p })); };
  const address = dp.rowsAddress(owner, name, table.name, searchOf(q, table, dayKey(new Date())));
  const first = useRef(true);
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const out = await dp.searchRows(address, limit);
        if (live) setFound({ rows: out?.rows || [], total: out?.total || 0 });
      } catch (err) { swallowed('data-search: rows', err); if (live) setFound({ failed: errText(err, 'search.failed') }); }
    };
    const timer = setTimeout(read, first.current ? 0 : TYPING_MS);
    first.current = false;
    return () => { live = false; clearTimeout(timer); };
  }, [address, limit, version]);

  const sortBy = (column) => patch({ sort: { column, desc: q.sort?.column === column ? !q.sort.desc : column === timeColumn } });
  const setCondition = (i, c) => patch({ conditions: q.conditions.map((x, j) => (j === i ? c : x)) });
  const addCondition = () => {
    const f = fields.find((x) => x.name !== timeColumn) || fields[0];
    patch({ conditions: [...q.conditions, { column: f.name, op: opsOf(f.type)[0][0], value: f.type === 'boolean' ? 'true' : '' }] });
  };
  const head = fields.map((f) => ({ label: f.name, sorted: q.sort?.column === f.name ? (q.sort.desc ? 'desc' : 'asc') : false, onSort: () => sortBy(f.name) }));
  const left = found && !found.failed ? found.total - found.rows.length : 0;
  return html`<${Section} id="dp-search" title=${d('search.title')} count=${found && !found.failed ? d('list.rows', { n: num(found.total) }) : null}>
    <${Fields}>
      ${tables.length > 1 ? html`<${Fields} cols=${3}><${Select} label=${d('search.table')} value=${table.name} options=${tables.map((r) => [r.name, r.name])} onChange=${onTable} /><//>` : null}
      ${timeColumn ? html`<${Choice} label=${d('content.period')} value=${q.choice} onChange=${(choice) => patch({ choice })}
        options=${[['7', d('content.days', { n: 7 })], ['30', d('content.days', { n: 30 })], ['all', d('search.all')], ['own', d('search.own')]]} />` : null}
      ${timeColumn && q.choice === 'own' ? html`<${Fields} cols=${3}>
        <${TextField} label=${d('search.from')} type="date" value=${q.own.from} max=${q.own.to || undefined} onInput=${(from) => patch({ own: { ...q.own, from } })} />
        <${TextField} label=${d('search.to')} type="date" value=${q.own.to} min=${q.own.from || undefined} onInput=${(to) => patch({ own: { ...q.own, to } })} />
      <//>` : null}
      ${q.conditions.map((c, i) => html`<${Condition} key=${i} fields=${fields} value=${c} onChange=${(next) => setCondition(i, next)} />`)}
      <${Actions}>
        <${Action} small soft onClick=${addCondition}>${d('search.add')}<//>
        ${q.conditions.length ? html`<${Action} small soft onClick=${() => patch({ conditions: q.conditions.slice(0, -1) })}>${d('search.remove')}<//>` : null}
      <//>
      ${!found ? html`<${Note} kind="loading" />`
        : found.failed ? html`<${Note} kind="message" error>${found.failed}<//>`
          : found.rows.length ? html`<${DataTable} scroll nowrap headers=${head} rows=${found.rows.map((r) => fields.map((f) => cellWords(r[f.name], f.type)))} />`
            : html`<${Note} kind="quiet">${d('search.none')}<//>`}
      <${Actions}>
        ${left > 0 ? html`<${Action} small onClick=${() => setLimit(limit + PAGE)}>${d('search.more', { n: Math.min(PAGE, left) })}<//>` : null}
        <${Action} small copy=${window.location.origin + address}>${d('search.copy')}<//>
      <//>
    <//>
  <//>`;
}

/** The Data tab. `pkg` is GET /v1/datapackages/{owner}/{name}; `schedule` is the product's own. */
export function DataTab({ owner, name, pkg, schedule }) {
  const tables = pkg?.descriptor?.resources || [];
  const [picked, setPicked] = useState('');
  const table = tables.find((r) => r.name === picked) || tables[0];
  if (!table) return html`<${Note} kind="quiet">${d('search.notYet')}<//>`;
  const content = pkg.descriptor.aimeat?.content;
  const facts = contentRows(content, table.period, schedule);
  return html`${facts.length ? html`<${Facts} wide rows=${facts} />` : null}
    <${TableSearch} key=${table.name} owner=${owner} name=${name} table=${table} content=${content}
      version=${pkg.descriptor.aimeat?.contentHash} tables=${tables} onTable=${setPicked} />`;
}
