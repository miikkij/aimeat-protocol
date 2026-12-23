/**
 * @file views/profile/agents/allow-always-section.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Allow always, for all my AIs": the permissions every one of the person's AIs holds
 *   without the person answering each time (GET and PUT /v1/ai-standing, services/ai-standing/).
 *   Mounted as a section of the Agents page. A permission notice and an agent's publish request link
 *   here with `section=allow-always&word=<words>`: the section opens scrolled into view with those
 *   words picked out, so one more tick and Save answers "always" (Jouni, 2026-11-20).
 *
 *   What the page shows: each permission in plain words, ticked when it is on, with who set it and
 *   when; the money and the delete permissions only when the node lets them stand, otherwise as a
 *   line that says the node's operator decides. Every act an AI does on one of these is written to the
 *   person's feed, and the section says so before Save.
 * @structure AllowAlwaysFold({ showToast, num, open, setOpen }) · AllowAlwaysSection({ showToast })
 * @usage html`<${AllowAlwaysFold} showToast=${showToast} num="03" open=${o} setOpen=${setO} />`
 * @version-history
 *   2026-12-23 -- With the setting off on this server, what the person had ticked is still listed, so it can
 *     be taken out; Save names the agents that could not be changed (security review portion 38).
 *   v1.1.0 -- 2026-11-27 -- AllowAlwaysFold: the section is one closed row (FoldSection) that says how
 *     many permissions are on, or that the node has the setting off; it reads the permissions while
 *     closed, so the row can say so, and a notice (section=allow-always) opens it. AllowAlwaysSection
 *     is the open body, unchanged.
 *   v1.0.0 — 2026-11-20 — Initial (wish-ai-toimii-itsen-isesti-omistajan-asetuksella-salli-aina-ja-k).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useMemo } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn, getLocale, onLocaleChange } from '/js/i18n.js';
import { apiGet, apiPut } from '/js/api.js';
import { date } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { useLoadState, LoadFailed } from '/js/load-state.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Note } from '/components/Note.js';
import { Check } from '/components/Check.js';
import { Fields, FormActions } from '/components/Field.js';
import { Loud } from '/components/Action.js';
import { SubHeading } from '/components/SubHeading.js';
import { scrollToSection } from '/components/Rail.js';
import { Section } from '/components/Section.js';

const at = (iso) => date(iso);

/** The page's query: the words a notice asked to pick out (`?word=a,b`) and whether it opened this section. */
function fromUrl() {
  const q = new URLSearchParams(location.search);
  return {
    words: (q.get('word') || '').split(',').map((w) => w.trim()).filter(Boolean),
    section: q.get('section') === 'allow-always',
  };
}

/**
 * The section as one closed row that states its state: how many permissions every AI holds, or that
 * the node has the setting off. The body is AllowAlwaysSection, drawn only while the row is open; a
 * notice that links here with section=allow-always opens it.
 */
export function AllowAlwaysFold({ showToast, num, open, setOpen }) {
  const [state, setState] = useState(null);   // { enabled, on } from GET /v1/ai-standing
  const query = useMemo(fromUrl, []);
  const read = useCallback(async () => {
    try {
      const resp = await apiGet(`/v1/ai-standing?lang=${encodeURIComponent(getLocale())}`);
      const v = resp?.data ?? null;
      setState(v ? { enabled: !!v.enabled, on: (v.words ?? []).filter((w) => w.on).length } : null);
    } catch (err) { swallowed('allow-always: state', err); }
  }, []);
  useEffect(() => { read(); }, [read]);
  useEffect(() => onLiveUpdate(['agents'], () => { read(); }), [read]);
  useEffect(() => { if (query.section) setOpen(true); }, []);   // eslint-disable-line react-hooks/exhaustive-deps -- once, on arrival
  const sub = !state ? null : !state.enabled ? t('profile.agents.always.subOff') : tn('profile.agents.always.subOn', state.on);
  return html`
    <${Section} fold id="agp-always" num=${num} title=${t('profile.agents.always.title')} sub=${sub}
      open=${open} onToggle=${() => setOpen(!open)}>
      <${AllowAlwaysSection} showToast=${(m, e) => { showToast(m, e); read(); }} />
    <//>`;
}

export function AllowAlwaysSection({ showToast }) {
  const [view, setView] = useState(null);
  const [picked, setPicked] = useState(null);   // Set of words ticked on the form, null until loaded
  const [saving, setSaving] = useState(false);
  const load = useLoadState(false);
  const { ok: loadOk, fail: loadFail } = load;
  const query = useMemo(fromUrl, []);
  const asked = query.words;

  // keepPicked: a language switch asks only for the names again, and what the person ticked and has
  // not saved yet stays ticked.
  const read = useCallback(async ({ keepPicked = false } = {}) => {
    try {
      const resp = await apiGet(`/v1/ai-standing?lang=${encodeURIComponent(getLocale())}`);
      const v = resp?.data ?? null;
      setView(v);
      // A word a notice named is ticked for the person, ready for Save; nothing is saved until they press it.
      const on = new Set((v?.words ?? []).filter((w) => w.on).map((w) => w.scope));
      for (const w of asked) if ((v?.words ?? []).some((x) => x.scope === w && x.allowed)) on.add(w);
      setPicked((cur) => (keepPicked && cur ? cur : on));
      loadOk();
    } catch (err) {
      swallowed('allow-always: read', err);
      loadFail(err);
    }
  }, [asked, loadOk, loadFail]);

  useEffect(() => { read(); }, [read]);
  // The permission names come in the page's language from the server: a language switch asks again.
  useEffect(() => onLocaleChange(() => { read({ keepPicked: true }); }), [read]);
  // Opened from a notice (section=allow-always): the section comes into view once it has its words.
  const fromNotice = query.section;
  useEffect(() => { if (fromNotice && view) requestAnimationFrame(() => scrollToSection('agp-always')); }, [fromNotice, !!view]);   // eslint-disable-line react-hooks/exhaustive-deps -- once, when the words arrive
  // Any agent change rides the 'agents' domain, so a live update keeps what the person ticked too.
  useEffect(() => onLiveUpdate(['agents'], () => { if (!saving) read({ keepPicked: true }); }), [read, saving]);

  const toggle = (scope, on) => setPicked((cur) => {
    const next = new Set(cur ?? []);
    if (on) next.add(scope); else next.delete(scope);
    return next;
  });

  const save = useCallback(async () => {
    if (!picked) return;
    setSaving(true);
    try {
      const resp = await apiPut(`/v1/ai-standing?lang=${encodeURIComponent(getLocale())}`, { scopes: [...picked] });
      setView(resp?.data ?? view);
      const missed = resp?.data?.agents_failed ?? [];
      if (missed.length) showToast(t('profile.agents.always.savedMissed', { names: missed.join(', ') }), true);
      else showToast(tn('profile.agents.always.saved', resp?.data?.agents_changed ?? 0));
    } catch (err) {
      showToast(err?.message || t('profile.agents.always.saveError'), true);
    } finally {
      setSaving(false);
    }
  }, [picked, view, showToast]);

  if (load.failed) return html`<${LoadFailed} onRetry=${() => read()} />`;
  if (!view || !picked) return html`<${Note} kind="quiet">${t('common.loading')}<//>`;
  // Off on this server: the person still takes out what they had ticked, so it does not come back with the switch.
  const left = view.words.filter((w) => w.on);
  if (!view.enabled && !left.length) return html`<${Note} kind="lead">${t('profile.agents.always.off')}<//>`;

  const row = (w) => html`
    <${Check} key=${w.scope} checked=${picked.has(w.scope)} disabled=${!w.allowed && !w.on}
      onChange=${(on) => toggle(w.scope, on)}
      hint=${w.on && w.set_at ? t('profile.agents.always.setOn', { date: at(w.set_at) })
        : asked.includes(w.scope) ? t('profile.agents.always.asked') : undefined}>
      ${w.plain}
    <//>`;

  const saveButton = html`
    <${FormActions}>
      <${Loud} control onClick=${save} disabled=${saving}>${saving ? '...' : t('profile.agents.always.save')}<//>
    <//>`;
  if (!view.enabled) {
    return html`
      <${Note} kind="lead">${t('profile.agents.always.off')}<//>
      <${Fields}>
        <${Note} kind="hint">${t('profile.agents.always.offLeft')}<//>
        ${left.map(row)}
        ${saveButton}
      <//>`;
  }

  const groups = [
    ['other', t('profile.agents.always.groupOther'), null],
    ['money', t('profile.agents.always.groupMoney'), view.money_allowed ? null : t('profile.agents.always.moneyOff')],
    ['delete', t('profile.agents.always.groupDelete'), view.delete_allowed ? null : t('profile.agents.always.deleteOff')],
  ];

  return html`
    <${Note} kind="lead"><${HelpLabel} term="agents.allowAlways" label=${t('profile.agents.always.term')}>${t('profile.agents.always.term')}<//> ${t('profile.agents.always.lede')}<//>
    <${Fields}>
      ${groups.map(([cls, title, closed]) => {
        const words = view.words.filter((w) => w.class === cls);
        if (!words.length) return null;
        return html`
          <${SubHeading} level=${4}>${title}<//>
          ${closed ? html`<${Note} kind="hint">${closed}<//>` : null}
          ${closed && !words.some((w) => w.on) ? null : words.map(row)}`;
      })}
      <${Note} kind="hint">${t('profile.agents.always.logged')}<//>
      ${saveButton}
    <//>
  `;
}

export default AllowAlwaysSection;
