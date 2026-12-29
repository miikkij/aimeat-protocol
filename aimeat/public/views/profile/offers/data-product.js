/**
 * @file public/views/profile/offers/data-product.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One data product as its own page inside the Offers page (design canvas "Data ulos",
 *   board Tarjoama, the opened product): its version, its schedule and next run, the actions Share,
 *   Sell on EXCHANGE and Withdraw, the figures (rows, versions, shares, reads in seven days), and six
 *   tabs: Data (what the rows are and a search of them), Shares and readers, Versions, Columns, Connection
 *   and Origin. It reads the definition
 *   (GET /v1/dataproducts/{name}), the package (GET /v1/datapackages/{owner}/{name}), its versions and
 *   the owner's parties, whose shares of this package are the readers; it reads them again on every
 *   live update, never on a timer. Made of the component kit: the page passes data, never a class.
 * @structure ProductPage · SharesTab · OwnReaders · VersionsTab · ColumnsTab · OriginTab
 * @usage html`<${ProductPage} ctx=${ctx} name=${name} />`
 * @version-history
 *   v1.6.0 — 2026-12-29 — A history that keeps personal data nobody confirmed is said, with a button that
 *     confirms it. The updates go on meanwhile (Jouni, 2026-12-29).
 *   v1.5.0 — 2026-12-23 — The page opens on the Data tab (./data-search.js): what the rows are, the period
 *     they cover, and a search of them.
 *   v1.4.0 — 2026-12-22 — The Origin tab names the owner's own apps and data products the data comes from.
 *   v1.3.0 — 2026-12-22 — An update stopped because it would change the readers' columns says what would
 *     change, and publishes it after a question that names who reads it; the owner's own apps and data
 *     products that read this one are listed under the shares. A failed update is the page's one notice:
 *     the notice of a late version stands only when no failure explains it.
 *   v1.2.0 — 2026-11-01 — The version notes and the transformations in the page's language; a return to
 *     earlier bytes is its own row and the newest row is the current version; the Origin tab shows the
 *     description (Markdown), the licence as a link to its deed and the attribution; the title is the
 *     reader's language; the tab's body is a tab panel (WP10e A1-A3, B3, B4, B14, B17).
 *   v1.1.1 — 2026-11-01 — ColumnsTab is exported for the public dataset page (WP9b).
 *   v1.1.0 — 2026-11-01 — A product that runs when its source changes says so, with the run after a seen
 *     change; the shares to people on other AIMEAT nodes are readers too; refusals in the page's
 *     language (WP9c).
 *   v1.0.0 — 2026-11-01 — Initial (WP9a, plan doc-mvwxcas3dom3 D3, D5, D6, D9).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { num, ago, date as fmtDate } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import * as dp from '/js/services/dataproducts.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Tabs, TabPanel } from '/components/Tabs.js';
import { Box } from '/components/Box.js';
import { List, Row, Name, Desc, Who, Num, When, Cell, Doors, Group } from '/components/List.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { renderPage } from './frame.js';
import { ConnectSteps } from './data-connect.js';
import { DataTab } from './data-search.js';
import { ShareDialog } from './share-dialog.js';
import { SellDialog } from './sell-dialog.js';
import { Markdown } from '/components/Markdown.js';
import { d, freshWord, scheduleWords, nextRunWords, versionNumber, productTitle, shortHash, audienceWord, errText, changesWords, readerName, shapeRefusalOf, shapeQuestion } from './data-model.js';
import { wordsOf, licenceOf, versionNote, transformWords, purposeWords } from './data-words.js';

const TABS = ['data', 'shares', 'versions', 'columns', 'connect', 'origin'];

/**
 * The live shares of this package: across the owner's parties, each with its party, and the shares to
 * people on other AIMEAT nodes (GET /v1/dataproducts/{name} `visitor_shares`), each as its own reader.
 */
function sharesOf(parties, name, visitorShares = []) {
  const out = [];
  for (const p of parties || []) for (const s of p.shares || []) if (s.package === name && s.status === 'active') out.push({ ...s, party: p });
  for (const s of visitorShares) out.push({ ...s, party: { kind: 'visitor', display_name: s.display_name || s.recipient } });
  return out;
}

/** The owner's own apps (from their data maps) and data products that read this one, each with its columns. */
function OwnReaders({ consumers, onProduct }) {
  if (!consumers?.length) return null;
  return html`<${List} cols="name-who-doors" labels apart head=${[d('product.colReader'), d('product.colReads'), '']} rows=${consumers} render=${(c, i) => html`
    <${Row} key=${c.kind + c.ref + i}>
      <${Name} meta=${[d('product.readerKind.' + c.kind), c.what].filter(Boolean).join(' · ')}>${readerName(c)}<//>
      <${Who}>${c.fields?.length ? c.fields.join(', ') : d('product.readsAll')}<//>
      <${Doors}>${c.kind === 'app'
        ? html`<${Action} small row href=${`/v1/appcat?app=${encodeURIComponent(c.ref)}`}>${d('list.open')}<//>`
        : html`<${Action} small row onClick=${() => onProduct(c.ref)}>${d('list.open')}<//>`}<//>
    <//>`} />`;
}

function SharesTab({ shares, onRevoke, busy }) {
  // The owner's own row closes the list: the owner and their agents read every product.
  return html`<${List} cols="name-who-doors" labels head=${[d('product.colWho'), d('product.colUntil'), '']}
    rows=${[...shares, { owner: true }]} render=${(s) => (s.owner
      ? html`<${Row} key="owner"><${Name} meta=${d('product.owner')}>${d('product.youAndAgents')}<//><${Who} /><${Doors} /><//>`
      : html`<${Row} key=${s.id}>
        <${Name} meta=${[d('party.kind.' + s.party.kind), s.party.kind === 'visitor' ? s.recipient : '', purposeWords(s)].filter(Boolean).join(' · ')}>${s.party.display_name}<//>
        <${Who} sub=${s.last_read_at ? d('product.lastRead', { when: ago(s.last_read_at) }) : d('product.notRead')}>${d('product.until', { date: fmtDate(s.expires) })}<//>
        <${Doors}><${Action} small row tone="danger" disabled=${busy} onClick=${() => onRevoke(s)}>${d('product.revoke')}<//><//>
      <//>`)} />
    ${shares.length ? null : html`<${Note} kind="quiet">${d('product.noShares')}<//>`}`;
}

function VersionsTab({ versions, retention }) {
  return html`<${List} cols="name-desc-count-when-doors" labels
    head=${[d('product.colVersion'), d('product.colChanges'), { label: d('product.colRows'), num: true }, d('product.colWhen'), '']}
    empty=${d('product.noVersions')} rows=${versions} render=${(v) => {
      const use = v.in_use || {};
      const sub = [use.pinned_by_shares?.length ? d('product.pinnedN', { n: use.pinned_by_shares.length }) : null,
        use.party_reads_30d ? d('product.reads30', { n: num(use.party_reads_30d) }) : null,
        use.removed_next ? d('product.removedNext') : null].filter(Boolean).join(' · ');
      return html`<${Row} key=${v.contentHash + v.at} selected=${v.current}>
        <${Name} meta=${shortHash(v.contentHash)} warn=${!!use.removed_next} tag=${v.current ? d('product.current') : null}>${d('product.versionN', { n: versionNumber(versions, v) })}<//>
        <${Desc} sub=${sub || undefined} lines=${2}>${versionNote(v, versions)}<//>
        <${Num}>${num(v.rowCount)}<//>
        <${When}>${ago(v.at)}<//>
        <${Doors}><${Action} small row href=${v.descriptorUrl} newTab>${d('product.descriptor')}<//><//>
      <//>`;
    }} />
    <${Note}>${retention ? d('product.retention.' + (retention.unit || 'versions'), { n: retention.keep }) : d('product.retentionAll')}<//>`;
}

/**
 * The columns of every table, from the Table Schema: also the public dataset page's (views/dataset.js),
 * which names its first column `head` itself (the reader sees a name, not the wizard's "name out").
 */
export function ColumnsTab({ descriptor, head }) {
  const resources = descriptor?.resources || [];
  if (!resources.length) return html`<${Note} kind="quiet">${d('product.noColumns')}<//>`;
  return html`<${List} cols="name-kind-words" head=${head || [d('wizard.colOut'), d('wizard.colType'), d('wizard.colDesc')]}>
    ${resources.map((r) => html`
      <${Group} key=${r.name} title=${r.name} count=${d('list.rows', { n: num(r.rowCount || 0) })}>
        ${(r.schema?.fields || []).map((f) => html`<${Row} key=${r.name + f.name}>
          <${Name} code>${f.name}<//><${Cell} meta>${f.type}<//><${Desc}>${f.description || '–'}<//>
        <//>`)}
      <//>`)}
  <//>`;
}

/** One of the owner's own apps or data products the data comes from, with the sources that come from it. */
function OriginLine({ o, onProduct }) {
  const open = o.kind === 'app' ? { href: `/v1/appcat?app=${encodeURIComponent(o.ref)}` } : { onClick: () => onProduct(o.ref) };
  return html`<${FactLine} sub=${d('origin.fromSource', { ids: o.sources.join(', ') })}><${Action} tone="link" ...${open}>${readerName(o)}<//><//>`;
}

function OriginTab({ def, descriptor, origins, onProduct }) {
  const a = descriptor?.aimeat || {};
  const sources = a.sources || def?.sources || [];
  const licence = licenceOf(descriptor);
  const words = wordsOf(descriptor || def);
  const from = (kind) => {
    const of = (origins || []).filter((o) => o.kind === kind);
    return of.length ? of.map((o) => html`<${OriginLine} key=${o.ref} o=${o} onProduct=${onProduct} />`) : null;
  };
  return html`<${Facts} wide rows=${[
    words.description && { k: d('origin.description'), v: html`<${Markdown} small text=${words.description} />` },
    from('app') && { k: d('origin.fromApp'), v: from('app') },
    from('product') && { k: d('origin.fromProduct'), v: from('product') },
    { k: d('origin.sources'), v: sources.map((s) => html`<${FactLine} key=${s.id} sub=${s.address}>${s.id} · ${d('kind.' + s.kind)}${s.title ? ` · ${s.title}` : ''}<//>`) },
    def?.combine && { k: d('origin.combine'), v: d('combine.' + def.combine.mode) },
    (a.transformations || []).length && { k: d('origin.transformations'), v: a.transformations.map((tr, i) => html`<${FactLine} key=${i}>${transformWords(tr.what)}<//>`) },
    (a.lineage || []).length && { k: d('origin.lineage'), v: a.lineage.join(', '), mono: true },
    { k: d('origin.license'), v: licence ? (licence.url ? html`<${Action} tone="link" href=${licence.url} newTab>${licence.name}<//>` : licence.name) : d('origin.noLicense'), missing: !licence },
    words.attribution && { k: d('origin.attribution'), v: words.attribution },
    a.producedBy && { k: d('origin.producedBy'), v: a.producedBy.gaii, mono: true, sub: ago(a.producedBy.at) },
    a.contentHash && { k: d('origin.hash'), v: a.contentHash, mono: true },
  ]} />`;
}

export function ProductPage({ ctx, name, tab: initialTab, share: openShare }) {
  const owner = ctx.data.owner;
  const [state, setState] = useState(null);   // { def, schedule, pkg, versions, retention, shares, failed }
  const [tab, setTab] = useState(TABS.includes(initialTab) ? initialTab : 'data');
  const [shareOpen, setShareOpen] = useState(!!openShare);
  const [sellOpen, setSellOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const got = await dp.getProduct(name);
      const published = !!got?.package?.content_hash;
      const [pkg, ver, parties] = await Promise.all([
        published ? dp.getPackage(owner, name).catch((err) => { swallowed('data-product: package', err); return null; }) : null,
        published ? dp.listVersions(owner, name).catch((err) => { swallowed('data-product: versions', err); return null; }) : null,
        dp.listParties().catch((err) => { swallowed('data-product: parties', err); return null; }),
      ]);
      setState({ def: got.definition, schedule: got.schedule, nextChange: got.next_change_run_at || null, origins: got.origins || [], consumers: got.consumers || [], pkg, versions: ver?.versions || [], retention: ver?.retention_policy || null, shares: sharesOf(parties?.parties, name, got.visitor_shares) });
    } catch (err) { swallowed('data-product: load', err); setState({ failed: errText(err, 'product.loadFailed') }); }
  }, [name, owner]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  const crumbs = [{ label: d('list.title'), go: () => ctx.pickView({ kind: 'page', id: 'data' }) }];
  if (!state) return renderPage(ctx, { id: 'data', crumbs: [...crumbs, name], title: name, children: html`<${Note} kind="loading" />` });
  if (state.failed) return renderPage(ctx, { id: 'data', crumbs: [...crumbs, name], title: name, children: html`<${Note} kind="message" error>${state.failed}<//>` });

  const { def, schedule, pkg, versions, shares, nextChange } = state;
  const latest = pkg?.latest;
  const withdrawn = latest?.status === 'withdrawn';
  const fresh = pkg?.freshness;
  const current = versions.find((v) => v.current);
  // A run that failed updated nothing: the rows are then as old as the current version.
  const updatedAt = def.lastRun?.ok === false ? current?.at : def.lastRun?.at;
  const rows = (pkg?.descriptor?.resources || []).reduce((n, r) => n + (r.rowCount || 0), 0);
  const title = productTitle({ title: wordsOf(def).title, name });
  const reads7 = shares.reduce((n, s) => n + (s.reads_7d || 0), 0);

  // A run that would change the columns the readers rely on is refused; the person sees what changes
  // and who reads it, and only then may publish it.
  const run = async (acceptShapeChange = false) => {
    setBusy(true);
    try { const out = await dp.runProduct(name, { acceptShapeChange }); ctx.showToast(out?.unchanged ? d('product.unchanged') : d('product.ran')); await load(); ctx.data.reload(); }
    catch (err) {
      const shape = shapeRefusalOf(err);
      if (shape && !acceptShapeChange) {
        ctx.confirm(shapeQuestion(shape), () => run(true), { danger: true, title: d('product.shapePublish'), confirmLabel: d('product.shapePublish') });
        await load();
      } else ctx.showToast(errText(err, 'product.runFailed'));
    }
    setBusy(false);
  };
  // The definition as it is, with the owner's word that its history may keep the personal columns.
  const confirmPersonal = async () => {
    setBusy(true);
    try { await dp.confirmHistoryPersonal(name, def); ctx.showToast(d('product.personalConfirmed')); await load(); }
    catch (err) { ctx.showToast(errText(err, 'product.personalConfirmFailed')); }
    setBusy(false);
  };
  const withdraw = () => ctx.confirm(d('product.withdrawConfirm', { title, n: shares.length }), async () => {
    setBusy(true);
    try { await dp.withdrawPackage(owner, name); ctx.showToast(d('product.withdrawn', { title })); await load(); ctx.data.reload(); }
    catch (err) { ctx.showToast(errText(err, 'product.withdrawFailed')); }
    setBusy(false);
  }, { danger: true, title: d('product.withdraw'), confirmLabel: d('product.withdraw') });
  const revoke = (s) => ctx.confirm(d('product.revokeConfirm', { who: s.party.display_name }), async () => {
    setBusy(true);
    try { await dp.revokeShare(s.id); ctx.showToast(d('product.revoked', { who: s.party.display_name })); await load(); ctx.data.reload(); }
    catch (err) { ctx.showToast(errText(err, 'product.revokeFailed')); }
    setBusy(false);
  }, { danger: true, title: d('product.revoke'), confirmLabel: d('product.revoke') });

  const line = [
    current ? d('product.versionN', { n: versionNumber(versions, current) }) : d('product.notPublished'),
    scheduleWords(schedule || def.schedule),
    schedule?.next_run_at ? d('product.nextRun', { when: nextRunWords(schedule.next_run_at) })
      : nextChange ? d('product.nextChangeRun', { when: nextRunWords(nextChange) }) : null,
  ].filter(Boolean).join(' · ');
  const marks = [
    withdrawn ? { label: d('list.withdrawn'), tone: 'dim' } : fresh ? { label: freshWord(fresh.state), tone: ['late', 'stale'].includes(fresh.state) ? 'coral' : undefined } : null,
    { label: audienceWord(latest?.visibility || def.visibility, ctx.data.orgNames) },
    latest?.exchange?.exchange ? { label: d('product.onSale'), tone: 'sun' } : null,
  ].filter(Boolean);
  const actions = html`
    ${withdrawn ? html`<${Loud} disabled=${busy} onClick=${() => run()}>${d('product.publishAgain')}<//>`
      : current ? html`<${Loud} onClick=${() => setShareOpen(true)}>${d('product.share')}<//>`
        : html`<${Loud} disabled=${busy} onClick=${() => run()}>${d('product.runNow')}<//>`}
    ${current && !withdrawn ? html`
      <${Action} small onClick=${() => setSellOpen(true)}>${latest?.exchange?.exchange ? d('product.sellEdit') : d('product.sell')}<//>
      <${Action} small soft disabled=${busy} onClick=${() => run()}>${d('product.runNow')}<//>
      <${Action} small tone="danger" disabled=${busy} onClick=${withdraw}>${d('product.withdraw')}<//>` : null}`;
  const strip = html`<${FigureStrip} items=${[
    { key: 'rows', n: num(rows), label: d('product.figRows'), sub: updatedAt ? d('product.lastRun', { when: ago(updatedAt) }) : '' },
    { key: 'versions', n: versions.length, label: d('product.figVersions'), sub: fresh ? freshWord(fresh.state) : '' },
    { key: 'shares', n: shares.length, label: d('product.figShares'), sub: '' },
    { key: 'reads', n: num(reads7), label: d('product.figReads'), sub: '' },
  ]} />`;
  const body = {
    data: !current ? html`<${Note} kind="quiet">${d('search.notYet')}<//>`
      : withdrawn ? html`<${Note} kind="quiet">${d('search.withdrawn')}<//>`
        : html`<${DataTab} owner=${owner} name=${name} pkg=${pkg} schedule=${schedule || def.schedule} />`,
    shares: html`<${SharesTab} shares=${shares} onRevoke=${revoke} busy=${busy} />
      <${OwnReaders} consumers=${state.consumers} onProduct=${(n) => ctx.pickView({ kind: 'product', name: n })} />`,
    versions: html`<${VersionsTab} versions=${versions} retention=${state.retention} />`,
    columns: html`<${ColumnsTab} descriptor=${pkg?.descriptor} />`,
    connect: current ? html`<${ConnectSteps} owner=${owner} name=${name} pkg=${pkg} visibility=${latest?.visibility} />` : html`<${Note} kind="quiet">${d('product.notPublishedYet')}<//>`,
    origin: html`<${OriginTab} def=${def} descriptor=${pkg?.descriptor} origins=${state.origins} onProduct=${(n) => ctx.pickView({ kind: 'product', name: n })} />`,
  }[tab];

  return renderPage(ctx, {
    id: 'data', crumbs: [...crumbs, title], label: d('product.label'), title, marks, desc: line, actions, strip,
    after: html`
      <${ShareDialog} open=${shareOpen} onClose=${() => setShareOpen(false)} product=${{ name, title }} versions=${versions}
        showToast=${ctx.showToast} onShared=${() => { load(); ctx.data.reload(); }} />
      <${SellDialog} open=${sellOpen} onClose=${() => setSellOpen(false)} owner=${owner} name=${name} title=${title}
        current=${latest?.exchange} mode=${ctx.data.intermediation} showToast=${ctx.showToast} onSaved=${load} />`,
    children: html`
      ${def.lastRun?.ok === false && def.lastRun.code === 'SHAPE_CHANGED' ? html`
        <${Note} kind="aside" size="small">${d('product.shapeStopped', { when: ago(def.lastRun.at), changes: changesWords(def.lastRun.shape_changes) })}<//>
        <${Actions}><${Action} small disabled=${busy} onClick=${() => run()}>${d('product.shapePublish')}<//><//>`
        : def.lastRun?.ok === false ? html`<${Note} kind="aside" size="small">${d('product.lastRunFailed', { when: ago(def.lastRun.at), error: def.lastRun.error || '' })}<//>` : null}
      ${def.lastRun?.personal_unconfirmed?.length ? html`
        <${Note} kind="aside" size="small">${d('product.personalUnconfirmed', { cols: def.lastRun.personal_unconfirmed.join(', ') })}<//>
        <${Actions}><${Action} small disabled=${busy} onClick=${confirmPersonal}>${d('product.personalConfirm')}<//><//>` : null}
      ${def.lastRun?.ok !== false && fresh && ['late', 'stale'].includes(fresh.state) ? html`<${Note} kind="aside" size="small">${d('fresh.why.' + fresh.state)}<//>` : null}
      <${Tabs} kind="view" label=${d('product.tabsLabel')} value=${tab} onSelect=${setTab}
        items=${TABS.map((tb) => ({ value: tb, label: d('product.tab.' + tb), count: tb === 'shares' ? shares.length : tb === 'versions' ? versions.length : undefined }))} />
      <${Box} tone="tabbed"><${TabPanel} value=${tab} label=${d('product.tab.' + tab)}>${body}<//><//>`,
  });
}
