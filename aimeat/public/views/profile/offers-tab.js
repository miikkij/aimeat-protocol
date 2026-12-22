/**
 * @file offers-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile › Offers: a person's own fleet as a shop window. Loads every agent's published
 *   offers and everything the agents delivered, derives the cover's model from them (offers/model.js)
 *   and renders the poster face (offers/cover.js): what came back, what runs on its own, what can
 *   be asked, whose agent is away, what is for sale; an offer and a delivery each as its own page.
 *   The handlers here call the same services the old card called: ask (mode-aware), the AI need
 *   router, the builder, billing, rating, and a delivery's content.
 * @structure default OffersTab({ session, showToast }) — state, loads, handlers, the ctx bag, render
 * @version-history
 *   v2.8.2 -- 2026-12-22 -- The need search says a saved AI key that is held as one, not as a missing key.
 *   v2.8.1 -- 2026-12-12 -- saveBilling passes who may buy (buyersWithoutAccount) and the daily limit for
 *     one such buyer on to setOfferBilling; the selling editor's two new fields were dropped here.
 *   v2.8.0 -- 2026-11-27 -- Ask, build, the need search, the price and visibility, and a rating say a refusal in
 *     the page's language by its code (js/refusal-words.js, offers.refusal.*), each with its own sentence when the
 *     code has none, and as an error; the server's English sentence for an AI is no longer shown. A schedule-born
 *     offer's run that did not happen (busy, stopped, limited, error) is said as one, not as "triggered".
 *   v2.7.0 -- 2026-11-27 -- autoOpen and setAutoOpen in the ctx bag: "what runs on its own" is a row that opens in
 *     place on the cover (offers/cover.js). An effect the confirm names without a word for it shows its own
 *     name, not the locale key.
 *   v2.6.0 -- 2026-11-02 -- The data products moved to "Data you share" (shared-data-tab.js); this tab keeps
 *     the agents' offers, and an old ?product=<name> link opens the product there (WP11).
 *   v2.5.0 -- 2026-11-01 -- The data products: read with the offers and again on every live update
 *     (GET /v1/dataproducts), carried to the pages as ctx.data; ?product=<name> opens one (WP9a).
 *   v2.4.0 -- 2026-10-11 -- saveBilling passes the offer's pacing amount (tollMorsels) and money price, not a morsel price.
 *   v2.3.0 -- 2026-09-26 -- The line while the feed loads is the Note's loading kind; the tab writes no
 *     class (page group G6).
 *   v2.2.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   v2.1.0 -- 2026-09-06 -- Deep link: ?offer=<agent>/<id> opens that offer's page on a cold navigation,
 *     which is what a map tile opens in a new tab (offers/map-page.js).
 *   v2.0.0 -- 2026-08-30 -- The poster face (design canvas "AIMEAT Tarjoaman sivu", direction A). The
 *     Do/Map/Inbox segments, the facet panel and the wall of opened cards are replaced by the cover
 *     and the pages; grouping honours an offer's own `need`. Every service call is unchanged.
 *   v1.5.1 -- 2026-06-16 -- Clickable Mermaid map: a node click opens that offer's card.
 *   v1.5.0 -- 2026-06-16 -- Findability: Do/Map/Inbox segments; facets + group-by + standing sort;
 *     a Mermaid orientation map; crew-forge "build for this need"; the AI need-router.
 *   v1.4.0 -- 2026-06-16 -- Richer card: structured sample, per-offer recent runs, prerequisites, bundles.
 *   v1.3.0 -- 2026-06-13 -- Image deliverables rendered inline via the shared ImageDeliverable renderer.
 *   v1.2.0 -- 2026-06-12 -- Inbox shows the real deliverable (markdown-rendered); "Requested" links to it.
 *   v1.1.0 -- 2026-06-12 -- Billable offers: price/visibility badges + an owner Selling editor.
 *   v1.0.0 -- 2026-06-12 -- Initial v1: Do feed + offer detail + mode-aware Ask + provenance footer.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef, useMemo } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { useConfirm } from '/components/Modal.js';
import { Note } from '/components/Note.js';
import * as offersService from '/js/services/offers.js';
import { swallowed } from '/js/swallowed.js';
import { isKeyHeld, refusalText, runOutcomeWords } from '/js/refusal-words.js';
import { openTabAt } from './landing-page.helpers.js';
import { buildModel } from './offers/model.js';
import { renderOffersView } from './offers/cover.js';

/** The page's words for a refusal by its code; a rating's own words come first (js/refusal-words.js). */
const OFFER_WORDS = 'offers.refusal.';
const RATE_WORDS = ['offers.refusal.rate.', 'offers.refusal.'];

export default function OffersTab({ session, showToast }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [feed, setFeed] = useState(null);           // null = loading
  const [deliverables, setDeliverables] = useState(null);
  const [view, setView] = useState({ kind: 'cover' });
  const [q, setQ] = useState('');
  const [axis, setAxis] = useState('need');
  const [busy, setBusy] = useState(false);
  const [aiOn, setAiOn] = useState(false);
  const [aiResult, setAiResult] = useState(null);  // null | 'loading' | { ranked, noMatch, brief }
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const [sellOpen, setSellOpen] = useState(false);
  const [sellFoldOpen, setSellFoldOpen] = useState(false);
  const [inboxFilter, setInboxFilter] = useState('all');
  const [moreOpen, setMoreOpen] = useState(() => new Set());
  const [askInput, setAskInputAll] = useState({});   // offer key → the request text
  const [askResult, setAskResultAll] = useState({}); // offer key → what the ask returned
  const [contents, setContents] = useState({});      // task id → value | 'loading' | null
  // A deep link to one offer (?offer=<agent>/<id>), which is what a map tile opens in a new tab.
  // Read during the first RENDER, not in an effect: the profile shell replaces the URL with a bare
  // `/v1/profile?tab=<id>` on its own first-mount effect (agents-tab.js reads ?agent= the same way).
  const [urlOffer] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('offer'); }
    // eslint-disable-next-line aimeat/no-silent-catch -- no query string, no deep link
    catch { return null; }
  });
  const urlOfferDone = useRef(false);
  // An old link to a data product (?tab=offers&product=<name>) opens it where the products live now,
  // "Data you share" (WP11). landing-page.js rewrites such an address before this tab mounts; this is
  // the same move for a press inside the profile that reached this tab with the old query.
  useEffect(() => {
    const product = new URLSearchParams(window.location.search).get('product');
    if (product) openTabAt(`/v1/profile?tab=sharedData&product=${encodeURIComponent(product)}`);
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await offersService.listOffers();
      setFeed(r?.data?.agents || []);
    } catch (err) { swallowed('offers-tab', err); setFeed([]); }
    try {
      const r = await offersService.listDeliverables();
      setDeliverables(r?.data?.deliverables || []);
    } catch (err) { swallowed('offers-tab: deliverables', err); setDeliverables([]); }
  }, []);
  useEffect(() => { if (session) load(); }, [session, load]);
  useEffect(() => { if (session) offersService.aiAvailable().then(setAiOn).catch(() => setAiOn(false)); }, [session]);
  const liveRef = useRef(load); liveRef.current = load;
  useEffect(() => {
    const handler = () => liveRef.current();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, []);

  const model = useMemo(() => buildModel({ feed: feed || [], deliverables: deliverables || [], now: new Date() }), [feed, deliverables]);

  // The deep link is consumed once the feed is here, and once only: a later reload of the feed must
  // not drag the person back to the offer they have already left.
  useEffect(() => {
    if (urlOfferDone.current || !urlOffer || feed === null) return;
    urlOfferDone.current = true;
    if (model.byKey.has(urlOffer)) setView({ kind: 'offer', key: urlOffer });
  }, [feed, urlOffer, model]);

  // The builder offer (crew-forge): the "no match → make one" path.
  const builder = model.items.find(it => (it.offer.consequences || []).some(x => x.type === 'creates-agent')) || model.items.find(it => /forge/i.test(it.agent)) || null;

  const pickView = (v) => {
    setView(v);
    setSellFoldOpen(!!v.sell);
    if (v.kind === 'page' && v.id === 'inbox' && v.filter) setInboxFilter(v.filter);
    if (v.kind === 'deliverable') ensureContent(v.taskId);
  };
  const toggleMore = (id) => setMoreOpen(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const openTab = (tabId) => window.dispatchEvent(new CustomEvent('aimeat-open-tab', { detail: { tabId } }));
  const setAskInput = (key, v) => setAskInputAll(prev => ({ ...prev, [key]: v }));

  // A delivery's content is fetched when its page opens; the record itself is already here.
  const ensureContent = (taskId) => {
    const d = (deliverables || []).find(x => x.task_id === taskId);
    if (!d || d.status === 'failed' || !d.agent_gaii || contents[taskId] !== undefined) return;
    setContents(prev => ({ ...prev, [taskId]: 'loading' }));
    offersService.getDeliverableContent({ agentGaii: d.agent_gaii, deliverableKey: d.deliverable_key, taskId: d.task_id })
      .then(v => setContents(prev => ({ ...prev, [taskId]: v ?? null })))
      .catch(err => { swallowed('offers-tab: content', err); setContents(prev => ({ ...prev, [taskId]: null })); });
  };
  const contentOf = (d) => contents[d.task_id];

  // Ask: schedule-born → fired now; a task-runner → a queued task; else a prompt copied for the chat.
  // A refusal in the page's words by its code (js/refusal-words.js), with the action's own sentence
  // when the code has none; the server's sentence is English for an AI.
  /** @type {(e: any, fallbackKey: string, vars?: Record<string, string|number>, prefix?: string|string[]) => void} */
  const refused = (e, fallbackKey, vars, prefix = OFFER_WORDS) => showToast(refusalText(e, prefix, fallbackKey, vars), true);
  const doAsk = async (it) => {
    setBusy(true);
    try {
      const r = await offersService.ask(it.entry, it.offer, askInput[it.key] || '');
      if (r.ok === false) { refused(r, 'offers.refusal.askFailed', { agent: it.agent }); return; }
      // A schedule-born offer's run that did not happen (busy, stopped, limited, error) is said as one.
      if (r.kind === 'triggered' && r.outcome && !['created', 'ran'].includes(r.outcome)) {
        const said = runOutcomeWords(r.outcome);
        showToast(said.text, said.error);
        return;
      }
      setAskResultAll(prev => ({ ...prev, [it.key]: { ...r, at: new Date().toISOString() } }));
      setAskInput(it.key, '');
      if (r.kind === 'prompt') showToast(t('profile.offers.promptCopied'));
      else if (r.kind === 'triggered') showToast(t('profile.offers.triggered'));
      else if (r.kind === 'task') { showToast(t('profile.offers.requested').replace('{agent}', it.agent)); load(); }
    } catch (e) { refused(e, 'offers.refusal.askFailed', { agent: it.agent }); }
    finally { setBusy(false); }
  };
  const ask = (it) => {
    const consequences = it.offer.consequences || [];
    const gated = consequences.some(x => x.persistent || x.requiresApproval || ['external-send', 'mutates-host', 'publishes-public'].includes(x.type));
    // t() answers the key itself when there is no word for an effect, so the effect's own name shows then.
    const effect = (type) => { const k = 'profile.offers.consequence.' + type; const w = t(k); return w === k ? type : w; };
    if (gated) confirm(t('profile.offers.confirmAsk').replace('{effects}', consequences.map(x => effect(x.type)).join(', ')), () => doAsk(it), { danger: true });
    else doAsk(it);
  };
  const buildForNeed = async (brief) => {
    if (!builder) { showToast(t('profile.offers.noBuilder')); return; }
    setBusy(true);
    try {
      const r = await offersService.ask(builder.entry, builder.offer, brief || q || '');
      if (r?.ok === false) refused(r, 'offers.refusal.buildFailed', { agent: builder.agent });
      else if (r.kind === 'triggered' && r.outcome && !['created', 'ran'].includes(r.outcome)) {
        const said = runOutcomeWords(r.outcome);
        showToast(said.text, said.error);
      } else showToast(t('profile.offers.buildRequested').replace('{agent}', builder.agent));
    } catch (e) { refused(e, 'offers.refusal.buildFailed', { agent: builder.agent }); }
    finally { setBusy(false); }
  };
  // The AI need-router: ranks the catalogue against the typed need, on explicit submit only.
  const runNeedSearch = async () => {
    if (!q.trim()) return;
    setAiResult('loading');
    try { setAiResult(await offersService.rankOffersByNeed(q.trim(), model.askable)); }
    catch (e) {
      setAiResult(null);
      const code = e?.code;
      if (code === 'NO_API_KEY' && !isKeyHeld(e)) showToast(t('profile.offers.aiNoKey'), true);
      else if (code === 'QUOTA_EXHAUSTED' || code === 'APP_QUOTA_EXHAUSTED' || code === 'AGENT_QUOTA_EXHAUSTED') showToast(t('profile.offers.aiQuota'), true);
      else refused(e, 'offers.refusal.searchFailed', undefined, 'offers.refusal.ai.');
    }
  };
  const clearAi = () => setAiResult(null);
  const saveBilling = async (it, { tollMorsels, priceMoney, visibility, buyersWithoutAccount, perBuyerDailyLimit }) => {
    try {
      const r = await offersService.setOfferBilling(it.agent, it.offer.id, { tollMorsels, priceMoney, visibility, buyersWithoutAccount, perBuyerDailyLimit });
      if (r?.ok === false) refused(r, 'offers.refusal.billFailed');
      else { showToast(t('profile.offers.billSaved')); load(); }
    } catch (e) { refused(e, 'offers.refusal.billFailed'); }
  };
  const rate = async (d, stars, comment) => {
    try {
      const r = await offersService.rateDeliverable(d.agent, d.task_id, { stars, comment: comment || undefined });
      if (r?.ok === false) refused(r, 'offers.refusal.rateFailed', undefined, RATE_WORDS);
      else { showToast(t('profile.offers.rated')); load(); }
    } catch (e) { refused(e, 'offers.refusal.rateFailed', undefined, RATE_WORDS); }
  };

  if (feed === null) return html`<${Note} kind="loading">…<//>`;

  const ctx = {
    showToast, model, builder, busy, loadingDeliveries: deliverables === null,
    view, pickView, q, setQ: (v) => { setQ(v); if (aiResult) setAiResult(null); }, axis, setAxis, aiOn, aiResult, runNeedSearch, clearAi, buildForNeed,
    offlineOpen, setOfflineOpen, autoOpen, setAutoOpen, sellOpen, setSellOpen, sellFoldOpen, setSellFoldOpen, inboxFilter, setInboxFilter, moreOpen, toggleMore,
    askInput, setAskInput, askResult, ask, saveBilling, rate, contentOf, openTab, confirm, session,
  };
  return html`${renderOffersView(ctx)}<${ConfirmUI} />`;
}
