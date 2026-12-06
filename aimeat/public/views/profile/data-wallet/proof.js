/**
 * @file public/views/profile/data-wallet/proof.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's section "Privacy proof for your customer" (NextGen 2026-12 feature
 *   2): the person chooses a period and the name the proof is shown under, reads what the proof says
 *   for that period, makes it, and gets the address to give their customer; the proofs made before
 *   are listed with their addresses. The reads and the write are /v1/privacy-proof
 *   (routes/owners/privacy-proof.ts); the sentences of the preview are the node's own
 *   (services/privacy-proof/words.ts), drawn by views/proof-document.js, so the person reads before
 *   making exactly what the customer reads after.
 * @structure usePrivacyProof({ federated, toast }) · secProof(ctx, num) · proofCount(p)
 * @usage const proof = usePrivacyProof({ federated, toast }); … ${secProof(ctx, '06')}
 * @version-history
 *   v1.0.1 — 2026-12-06 — The route file is named at its new path (routes/owners/privacy-proof.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback } from 'preact/hooks';
import { t, getLocale } from '/js/i18n.js';
import { date } from '/js/format.js';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Who, When, Doors } from '/components/List.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Code } from '/components/Mark.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { SubHeading } from '/components/SubHeading.js';
import { proofDocumentView } from '../../proof-document.js';
import { foldOf } from './frame.js';

const html = htm.bind(h);
const p = (key, vars) => t('dwpage.proof.' + key, vars);

/** The last whole calendar month, as two UTC days: the period a person most often shows a customer. */
function lastMonth() {
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}

export function usePrivacyProof({ federated, toast }) {
  const [form, setFormState] = useState(() => ({ ...lastMonth(), name: '' }));
  const [list, setList] = useState(null);
  const [preview, setPreview] = useState(null);
  const [made, setMade] = useState(null);
  const [showList, setShowList] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const loadList = useCallback(async () => {
    if (federated) return;
    try {
      const r = await apiGet('/v1/privacy-proof');
      const proofs = r?.data?.proofs || [];
      setList(proofs);
      // The name of the newest proof is the one the person most likely shows the next one under.
      if (proofs[0]) setFormState((f) => (f.name ? f : { ...f, name: proofs[0].in_name_of }));
    } catch (e) { swallowed('data-wallet: proofs', e); setList([]); }
  }, [federated]);
  useEffect(() => { loadList(); }, [loadList]);

  // What the proof says for the chosen period and name, read again when either changes: once the
  // person has stopped typing the name for a moment, so a name is one read and not one per letter.
  useEffect(() => {
    if (federated || !form.from || !form.to || form.from > form.to) { setPreview(null); return undefined; }
    let gone = false;
    const wait = window.setTimeout(() => {
      apiGet(`/v1/privacy-proof/facts?from=${form.from}&to=${form.to}&lang=${getLocale()}&in_name_of=${encodeURIComponent(form.name.trim())}`)
        .then((r) => { if (!gone) setPreview(r?.data?.document || null); })
        .catch((e) => { swallowed('data-wallet: proof preview', e); if (!gone) setPreview(null); });
    }, 400);
    return () => { gone = true; window.clearTimeout(wait); };
  }, [federated, form.from, form.to, form.name]);

  const setForm = (patch) => { setFormState((f) => ({ ...f, ...patch })); setMsg(null); };
  const make = async () => {
    if (!form.from || !form.to || form.from > form.to) { setMsg({ text: p('needPeriod'), error: true }); return; }
    if (!form.name.trim()) { setMsg({ text: p('needName'), error: true }); return; }
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiPost('/v1/privacy-proof', { from: form.from, to: form.to, in_name_of: form.name.trim(), lang: getLocale() });
      if (r?.ok === false) throw r;
      setMade(r?.data || null);
      toast?.(p('madeTitle'));
      await loadList();
    } catch (e) { setMsg({ text: refusalMessage(e, p('failed')), error: true }); }
    setBusy(false);
  };

  return { form, setForm, list, preview, made, showList, toggleList: () => setShowList((s) => !s), busy, msg, make };
}

/** The section's count for the rail: how many proofs the person made. */
export const proofCount = (pr) => (pr?.list ? String(pr.list.length) : '');

const openPage = (url) => window.open(url, '_blank', 'noopener');

function madeBox(pr) {
  const m = pr.made;
  if (!m) return null;
  return html`<${Box} tone="raised" name=${p('madeTitle')}>
    <${Note}>${p('madeLead')}<//>
    <${Actions} tight>
      <${Code}>${m.url}<//>
      <${Action} small copy=${m.url}>${p('copy')}<//>
      <${Action} small soft onClick=${() => openPage(m.url)}>${p('openPage')}<//>
    <//>
  <//>`;
}

function earlier(pr) {
  if (!pr.showList) return null;
  return html`<${List} cols="name-who-when-doors" head=${[p('colPeriod'), p('colName'), p('colMade'), '']}
    empty=${p('none')} rows=${pr.list || []} render=${(it) => html`
      <${Row} key=${it.id}>
        <${Name}>${date(it.from)} – ${date(it.to)}<//>
        <${Who}>${it.in_name_of}<//>
        <${When}>${date(it.made_at)}<//>
        <${Doors}>
          <${Action} small row copy=${it.url}>${p('copy')}<//>
          <${Action} small row onClick=${() => openPage(it.url)}>${p('openPage')}<//>
        <//>
      <//>`} />`;
}

export function secProof(ctx, num2) {
  const pr = ctx.proof;
  const f = pr.form;
  const count = pr.list ? pr.list.length : 0;
  return html`
    <${Section} ...${foldOf(ctx, 'dw-proof')} id="dw-proof" num=${num2} title=${p('title')}
      sub=${pr.list ? (count ? p('earlierCount', { n: count }) : p('noneYet')) : ''}>
      <${Note} kind="lead">${p('lead')}<//>
      <${Fields} cols=${3}>
        <${TextField} type="date" label=${p('from')} value=${f.from} max=${f.to || undefined} onInput=${(v) => pr.setForm({ from: v })} />
        <${TextField} type="date" label=${p('to')} value=${f.to} min=${f.from || undefined} onInput=${(v) => pr.setForm({ to: v })} />
        <${TextField} label=${p('name')} hint=${p('nameHint')} value=${f.name} maxLength=${120} onInput=${(v) => pr.setForm({ name: v })} onEnter=${pr.make} />
      <//>
      <${FormActions}>
        <${Loud} control disabled=${pr.busy} onClick=${pr.make}>${pr.busy ? p('making') : p('make')}<//>
        <${Action} onClick=${pr.toggleList}>${p('earlier')}${count ? ` (${count})` : ''}<//>
        ${pr.msg ? html`<${Note} kind="message" error=${!!pr.msg.error}>${pr.msg.text}<//>` : null}
      <//>
      ${madeBox(pr)}
      ${earlier(pr)}
      <${Note}>${p('sums')} ${p('stay')}<//>
      ${pr.preview ? html`
        <${SubHeading} level=${3} desc=${p('previewLead')}>${p('previewTitle')}<//>
        <${Box}>${proofDocumentView(pr.preview)}<//>` : null}
      <${Note}>${p('who')}<//>
      <${Note}>${p('say')}<//>
    <//>`;
}
