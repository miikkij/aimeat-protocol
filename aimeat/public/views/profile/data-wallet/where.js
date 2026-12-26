/**
 * @file public/views/profile/data-wallet/where.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's section "Where your data is" (NextGen 2026-12 feature 2): where this
 *   server keeps the person's records and files, which AI services processed their data in a period
 *   of 7, 30 or 90 days, the calls not sent to the EU, and the calls that carried confidential stored
 *   content to a model outside the server's own machine. One read, GET /v1/privacy-proof/facts, the
 *   facts the privacy proof signs (services/privacy-proof/facts.ts); read again when the node says
 *   the person's AI use or files changed, never on a timer.
 * @structure usePrivacyFacts({ federated }) · secWhere(ctx, num) · whereCount(w) · periodDays(days)
 * @usage const where = usePrivacyFacts({ federated }); … ${secWhere(ctx, '05')}
 * @version-history
 *   v1.1.0 — 2026-12-26 — The confidential count says since when it counts, when classification has been on
 *     only for a part of the period (security review portion 72, F-03084b4f5b).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { t, tn, getLocale } from '/js/i18n.js';
import { num, date } from '/js/format.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { Tabs } from '/components/Tabs.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { foldOf } from './frame.js';

const html = htm.bind(h);
const w = (key, vars) => t('dwpage.where.' + key, vars);
/** The proof's own words for a region and a place, so the page and the proof name them the same. */
const doc = (key, vars) => t('privacyProof.doc.' + key, vars);
const DAYS = [7, 30, 90];

/** A period of whole UTC days that ends today, as the route takes it. */
export function periodDays(days) {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86400000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

export function usePrivacyFacts({ federated }) {
  const [days, setDaysState] = useState(30);
  const [facts, setFacts] = useState(null);
  const [failed, setFailed] = useState(false);
  const [reloading, setReloading] = useState(false);

  const load = useCallback(async (d) => {
    if (federated) return;
    setReloading(true);
    try {
      const p = periodDays(d);
      const r = await apiGet(`/v1/privacy-proof/facts?from=${p.from}&to=${p.to}`);
      setFacts(r?.data?.facts || null);
      setFailed(!r?.data?.facts);
    } catch (e) { swallowed('data-wallet: where', e); setFailed(true); }
    setReloading(false);
  }, [federated]);

  useEffect(() => { load(days); }, [load, days]);
  const ref = useRef(null);
  ref.current = () => load(days);
  useEffect(() => onLiveUpdate(['agent-usage', 'ai-usage', 'files'], () => ref.current()), []);

  return { days, setDays: setDaysState, facts, failed, reloading };
}

/** The section's count for the rail: the calls of the period. */
export const whereCount = (wh) => (wh?.facts ? num(wh.facts.calls.total) : '');

const placeWords = (p) => (p.kind === 'azure' ? doc('place.azure') : p.host ? doc('place.s3host', { host: p.host })
  : p.region ? doc('place.s3aws', { region: p.region }) : doc('place.s3'));

function fileLines(f) {
  if (!f.files.length) return w('vFilesNone');
  return f.files.map((p, i) => html`<${FactLine} key=${i}>${p.place === 'database' ? w('vFilesDb', { n: num(p.files) })
    : w(p.place === 'own-store' ? 'vFilesOwn' : 'vFilesNode', { where: placeWords(p), n: num(p.files) })}<//>`);
}

/** The mark beside a service row whose calls did not go to the EU. */
function regionMark(region) {
  if (region === 'us') return html` <${Mark} tone="coral">${w('markOutside')}<//>`;
  if (region === 'any') return html` <${Mark} tone="coral">${w('markAny')}<//>`;
  return null;
}

function serviceLines(f) {
  if (!f.calls.total) return w('callsNone');
  return f.calls.by_service.map((s, i) => html`<${FactLine} key=${i}>${tn('dwpage.where.service', s.calls, {
    service: s.model_maker ? `${s.service} (${s.model_maker})` : s.service, region: doc('region.' + s.region), n: num(s.calls),
  })}${regionMark(s.region)}<//>`);
}

/** What the confidential count covers: nothing while classification is off, or only the days since it went on
 *  (the same choice and the same words as the proof, services/privacy-proof/words.ts). */
function confWords(f) {
  const c = f.calls;
  if (!c.classification_on) return doc('conf.off', { date: date(f.as_of) });
  if (c.classification_since && c.classification_since > `${f.recording.covers_from}T00:00:00.000Z`) return doc('conf.since', { date: date(c.classification_since) });
  return w('confSub', { label: c.confidential_label[getLocale()] || c.confidential_label.en });
}

export function secWhere(ctx, num2) {
  const wh = ctx.where;
  const f = wh.facts;
  const s = f?.storage;
  const r = f?.calls.by_region;
  const outside = r ? r.us + r.any + r.none : 0;
  const hosting = !s ? '' : s.hosting_name && s.hosting_location ? doc('storage.hosting', { hosting: s.hosting_name, location: s.hosting_location })
    : s.hosting_name ? doc('storage.hostingNoLocation', { hosting: s.hosting_name })
      : s.hosting_location ? doc('storage.locationOnly', { location: s.hosting_location }) : doc('storage.hostingNone');
  return html`
    <${Section} ...${foldOf(ctx, 'dw-where')} id="dw-where" num=${num2} title=${w('title')}
      sub=${f ? w('rowState', { n: num(f.calls.total), days: wh.days }) : ''}>
      <${Note} kind="lead">${w('lead')}<//>
      <${Tabs} tone="filter" label=${w('period')} value=${wh.days} disabled=${wh.reloading} onSelect=${(d) => wh.setDays(d)}
        items=${DAYS.map((d) => ({ value: d, label: w('days', { n: d }) }))} />
      ${!f ? (wh.failed ? html`<${Note} kind="quiet">${w('failed')}<//>` : html`<${Note} kind="loading" />`) : html`
        <${Facts} wide rows=${[
          { k: w('kRecords'), v: w('vRecords', { n: num(s.records) }), sub: hosting },
          { k: w('kFiles'), v: fileLines(f) },
          { k: w('kServices', { from: date(f.period.from), to: date(f.period.to) }), v: serviceLines(f) },
          f.calls.total > 0 && { k: w('kOutside'), warn: outside > 0,
            v: outside ? w('vOutside', { us: num(r.us), any: num(r.any), none: num(r.none) }) : w('vOutsideNone'), sub: w('outsideSub') },
          { k: w('kConf'), warn: f.calls.confidential_outside > 0,
            v: f.calls.confidential_outside ? w('vConf', { n: num(f.calls.confidential_outside) }) : w('vConfNone'),
            sub: confWords(f) },
          f.calls.reported_by_agents > 0 && { k: w('kAgents'), v: w('vAgents', { n: num(f.calls.reported_by_agents) }), sub: w('agentsSub') },
        ]} />
        ${f.recording.region_since && f.recording.region_since > f.period.from
          ? html`<${Note}>${w('since', { date: date(f.recording.region_since) })}<//>` : null}`}
    <//>`;
}
