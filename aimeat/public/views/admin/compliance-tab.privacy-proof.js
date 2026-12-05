/**
 * @file compliance-tab.privacy-proof.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 15 of the admin Compliance page, the privacy proof (NextGen 2026-12 feature 2):
 *   what this installation can state when one of its people makes a privacy proof for a customer.
 *   Where the database and the files are, the share of regions over every person's AI calls in the
 *   last 30 days, whether the region of a call is recorded and since when, and the calls that carried
 *   confidential stored content to a model outside the server's own machine. The facts are GET
 *   /v1/admin/compliance/privacy-proof (services/privacy-proof/facts.ts nodeFacts), read by the
 *   section itself and again when the node says AI use changed.
 *
 *   THE OPERATOR SEES TOTALS OF THE WHOLE INSTALLATION, never a person's proof and never who made
 *   one. With fewer than five people behind the calls the server leaves the call figures out, and the
 *   section says so.
 *   Made of the component kit: it passes data and never a class.
 * @structure PrivacyProofSection (default)
 * @usage html`<${PrivacyProofSection} switchPage=${switchPage} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { num, date, percent } from '/js/format.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';

const html = htm.bind(h);
const P = (key, vars) => t('privacyProof.admin.' + key, vars);
/** The proof's own words for a region and a place, so this page and a proof name them the same. */
const doc = (key, vars) => t('privacyProof.doc.' + key, vars);
const REGIONS = ['eu', 'us', 'any', 'local', 'none'];

const placeWords = (p) => (p.kind === 'azure' ? doc('place.azure') : p.host ? doc('place.s3host', { host: p.host })
  : p.region ? doc('place.s3aws', { region: p.region }) : doc('place.s3'));

/** Section 15 on the Compliance page. */
export default function PrivacyProofSection({ switchPage }) {
  const [facts, setFacts] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await apiGet('/v1/admin/compliance/privacy-proof');
      setFacts(r?.data || null);
      setFailed(!r?.data);
    } catch (e) { swallowed('compliance: privacy proof', e); setFailed(true); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const ref = useRef(null);
  ref.current = load;
  useEffect(() => onLiveUpdate(['agent-usage', 'ai-usage'], () => ref.current()), []);

  const toHosting = html`<${Action} small soft onClick=${() => switchPage?.('config')}>${P('toSettings')}<//>`;
  const body = () => {
    if (!facts) return failed ? html`<${Note} kind="quiet">${P('failed')}<//>` : html`<${Note} kind="loading" />`;
    const c = facts.calls;
    const hosting = facts.hosting_name || facts.hosting_location
      ? [facts.hosting_name, facts.hosting_location].filter(Boolean).join(', ') : null;
    const files = [
      facts.files_in_database ? html`<${FactLine} key="db">${P('filesDb')}<//>` : null,
      ...facts.file_stores.map((p, i) => html`<${FactLine} key=${i}>${P('filesStore', { where: placeWords(p) })}<//>`),
    ].filter(Boolean);
    const share = (r) => `${doc('region.' + r)} ${percent(c.total ? Math.round((1000 * c.by_region[r]) / c.total) / 10 : 0)}`;
    return html`
      <${Facts} wide rows=${[
        { k: P('kDatabase'), v: hosting || P('hostingNone'), missing: !hosting, sub: hosting ? P('hostingSub') : P('hostingNoneSub') },
        { k: P('kFiles'), v: files.length ? files : P('filesDb'), sub: P('filesSub') },
        { k: P('kServices', { from: date(facts.period.from), to: date(facts.period.to) }),
          v: !c.shown ? P('hidden', { n: c.min_owners }) : c.total ? REGIONS.filter((r) => c.by_region[r] > 0).map(share).join(' · ') : P('callsNone'),
          missing: !c.shown, sub: c.shown ? P('servicesSub', { n: num(c.total), owners: num(c.owners) }) : P('hiddenSub', { owners: num(c.owners) }) },
        { k: P('kRecorded'), v: facts.recording.region_since
          ? html`${P('recordedSince', { date: date(facts.recording.region_since) })} <${Mark} tone="sun">${P('new')}<//>` : P('recordedNotYet'),
          sub: P('recordedSub', { days: num(facts.recording.kept_days) }) },
        c.shown && { k: P('kConf'), warn: c.confidential_outside > 0,
          v: c.confidential_outside ? P('conf', { n: num(c.confidential_outside) }) : P('confNone'), sub: P('confSub') },
      ]} />
      <${Note}>${P('owner')}<//>`;
  };

  return html`
    <${Section} id="adm-cmp-15" num="15" title=${P('title')} doors=${toHosting}>
      <${Note} kind="lead">${P('lead')}<//>
      ${body()}
    <//>`;
}
