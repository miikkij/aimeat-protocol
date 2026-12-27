/**
 * @file public/views/home/settings-dialog.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Basic account settings through the shared profile/password forms, then home
 *   appearance and the door to all settings and controls.
 *
 *   It used to carry four tabs of the profile's sections (OpenRouter, access, wallet,
 *   notifications) imported into a modal, from the time the home and the profile were two
 *   alternatives and a person on the home was not expected to visit the other side. Settings and
 *   controls is one click away in the header now, and the same setting reachable in two places is
 *   two places it can disagree, so the dialog shrank to what is the home's own.
 *
 *   One rule survives from the tabbed version: **module-level component identity.** The pieces are
 *   defined here rather than inside HomeView, because HomeView re-renders on every
 *   `aimeat-live-update` and a component whose identity is recreated per render makes Preact
 *   unmount and remount the OPEN dialog, the documented strobe in components/Modal.js.
 * @structure HomeSettingsDialog({ open, onClose, session, showToast, sections, fold }) · ViewSetting · SectionsSetting
 * @usage
 *   import { HomeSettingsDialog } from '/views/home/settings-dialog.js';
 *   html`<${HomeSettingsDialog} open=${open} onClose=${close} />`
 * @version-history
 *   2026-12-26: The view of the home, new or current (home.prefs `view`), first in the dialog.
 *   2026-12-02: Sections of the home: each section open or closed and moved up or down, every section
 *     closed or opened at once, and the node's order back (views/home/home-fold.js, home.prefs
 *     `sections` and `sectionOrder`).
 *   2026-10-31: The switch for the help on a word (HelpHoverToggle, home.prefs.helpOnHover), in the
 *     appearance section (wish-ohje-sanan-p-ll-kysymysmerkkikursori-viiveell-tooltip-ja-kli). Every
 *     setting here writes through writeHomePrefs, which starts from the stored record, so one switch
 *     no longer writes away what another changed while the dialog was open.
 *   2026-09-27: The dialog writes no class: the account's links are the Action component, the
 *     appearance section is SettingsSection, the pattern preview is SwatchPicker `pattern`, the
 *     start page is StartPageSetting `dialog`; the markup is the same (page group G9, a move).
 *   2026-09-23: Composed from library components (SettingsStack, SettingsAccount, SettingsSwitch,
 *     SwatchPicker, SettingsDoor, Hint), which emit the markup this file wrote (UI consolidation
 *     phase 1, a move).
 *   2026-09-23: Composed from the shared parts in css/parts.css and css/parts-steps.css (class names by role, values moved from views/home.css unchanged; UI consolidation slice 1).
 *   2026-09-13: Compose the existing home shapes with shared poster classes.
 *   2026-09-13: The dialog is the site's one dialog at its medium size; its two sections open on the
 *     page's own slab (poster-section-title) and the door out is a row under an ink rule.
 *   2026-09-09: Account actions use the same underlined control as the home header.
 *   2026-09-09: Home journey starts with a connected AI; useful prompts and account settings are within reach.
 *   v2.1.1 — 2026-08-29 — A preview box above the chips shows the chosen figure without leaving the dialog.
 *   v2.1.0 — 2026-08-29 — The margin pattern: off or one of eight figures for the empty margins of the
 *     home, the chat and the settings. Same home.prefs record (marginPattern), applied to the page
 *     the moment it is chosen.
 *   v2.0.0 — 2026-08-27 — Shrunk to the home's own two settings and a door to settings and
 *     controls. The start-page setting (components/StartPageSetting.js) replaces the switch between
 *     "the new home" and "the old profile", which changed the landing page every time somebody used
 *     it to go and look at the other side.
 *   v1.1.0 — 2026-08-08 — The switch is the shared components/HomeUiSwitch.js, mounted here and on
 *     the old profile's Home view, so the two sides cannot say different things.
 *   v1.0.0 — 2026-08-07 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { api, apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { Modal } from '/components/Modal.js';
import { StartPageSetting } from '/components/StartPageSetting.js';
import { EditProfileModal, ChangePasswordModal } from '../profile/landing-page.modals.js';
import { MARGIN_PATTERNS, applyMarginPattern, marginPatternOf } from '/js/margin-pattern.js';
import { helpHoverOf, applyHelpHover } from '/js/help-hover.js';
import { SettingsStack, SettingsSection } from '/components/SettingsStack.js';
import { Action, Actions } from '/components/Action.js';
import { Readings } from '/components/Readings.js';
import { MoveButtons } from '/components/MoveButtons.js';
import { SettingsAccount } from '/components/SettingsAccount.js';
import { SettingsSwitch } from '/components/SettingsSwitch.js';
import { SwatchPicker } from '/components/SwatchPicker.js';
import { SettingsDoor } from '/components/SettingsDoor.js';
import { Hint } from '/components/Hint.js';
import { Choice } from '/components/Choice.js';
import { useHomeState } from '/js/home-state.js';
import { useHomePrefs } from '/js/home-prefs.js';
import { invalidateShared } from '/js/shared-read.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

const PREFS_PATH = '/v1/memory/home.prefs?soft=1';
const prefsOf = (r) => (r?.data?.exists === false ? {} : (r?.data?.value ?? {}));

/**
 * Write one change to the home.prefs record. The record is written whole and each setting in this
 * dialog keeps the copy it read when the dialog opened, so the write starts from what is stored now:
 * a change another switch made a moment ago stays (until 2026-10-31 the next switch wrote it away).
 */
async function writeHomePrefs(patch, fallback) {
  const stored = await apiGet(PREFS_PATH).then(prefsOf)
    .catch((e) => { swallowed('home settings: prefs re-read', e); return fallback; });
  await api('/v1/memory', { method: 'POST', body: JSON.stringify({ key: 'home.prefs', value: { ...stored, ...patch }, visibility: 'private' }) })
    .catch((e) => swallowed('home settings: prefs write', e));
}

/**
 * Which of the two views the person uses: the new one or the current one. Both show the same data.
 * Kept in home.prefs `view`, so it follows the account to every device; the home reads its state
 * again and draws the chosen view at once. Not drawn where the operator decides for everyone
 * (`view.personal_choice`, src/config/home-view.ts).
 */
function ViewSetting() {
  const { view } = useHomeState();
  const { writePrefs } = useHomePrefs();
  const [picked, setPicked] = useState('');
  if (!view?.personal_choice) return null;
  const choose = async (value) => {
    setPicked(value);
    await writePrefs({ view: value });
    // The server says which view is on now; a refused write shows as the old choice again.
    await invalidateShared('home-state', '/v1/home/state');
    // Another page stands behind the dialog now, so it is seen from its start.
    window.scrollTo(0, 0);
    setPicked('');
  };
  return html`
    <${SettingsSection} title=${t('homeView.title')}>
      <${Choice} ariaLabel=${t('homeView.title')} value=${picked || view.active}
        options=${[['focus', t('homeView.new')], ['classic', t('homeView.current')]]} onChange=${choose} />
      <${Hint}>${t('homeView.hint')}<//>
      <${Hint}>${t('homeView.allDevices')}<//>
    <//>`;
}

/**
 * The margin pattern: which figure sits on the empty margins of the home, the chat and the
 * settings, or none. Kept in the same home.prefs record; the page changes the moment the choice
 * is made, and the record follows.
 */
function MarginPatternSetting() {
  const [prefs, setPrefs] = useState(null);
  useEffect(() => {
    apiGet('/v1/memory/home.prefs?soft=1')
      .then((r) => setPrefs(r?.data?.exists === false ? {} : (r?.data?.value ?? {})))
      .catch((e) => { swallowed('home settings: prefs', e); setPrefs({}); });
  }, []);
  if (prefs === null) return null;
  const current = marginPatternOf(prefs);
  const choose = async (value) => {
    setPrefs({ ...prefs, marginPattern: value });
    applyMarginPattern(value);
    await writeHomePrefs({ marginPattern: value }, prefs);
  };
  // The preview: the same variables the page's strips read, so it shows what the margin will show,
  // fading to the right the way the left strip fades toward the middle.
  return html`
    <${SwatchPicker}
      title=${tr('home.settings.pattern', 'Margin pattern')}
      hint=${tr('home.settings.patternHint', 'A figure on the empty margins, fading toward the middle.')}
      pattern=${current}
      emptyLabel=${tr('home.settings.patternOff', 'Off')}
      choices=${[
        { value: '', label: tr('home.settings.patternOff', 'Off'), active: current === '' },
        ...MARGIN_PATTERNS.map((p) => ({ value: p, label: tr('home.settings.patterns.' + p, p.toUpperCase()), active: current === p })),
      ]}
      onChoose=${choose} />`;
}

/**
 * Whether the achievements strip shows on the home. Stored in the home.prefs memory record the
 * home itself reads, so the strip and this switch cannot disagree about where the truth lives.
 */
function AchievementsToggle() {
  const [prefs, setPrefs] = useState(null);
  useEffect(() => {
    apiGet('/v1/memory/home.prefs?soft=1')
      .then((r) => setPrefs(r?.data?.exists === false ? {} : (r?.data?.value ?? {})))
      .catch((e) => { swallowed('home settings: prefs', e); setPrefs({}); });
  }, []);
  if (prefs === null) return null;
  const hidden = !!prefs.hideAchievements;
  const flip = async () => {
    setPrefs({ ...prefs, hideAchievements: !hidden });
    await writeHomePrefs({ hideAchievements: !hidden }, prefs);
    window.dispatchEvent(new Event('aimeat-live-update'));
  };
  return html`
    <${SettingsSwitch} checked=${!hidden} onChange=${flip}>
      ${tr('home.settings.showAch', 'Show achievements on the home')}
    <//>`;
}

/**
 * Whether the help on a word opens while the pointer rests on it (components/HelpTip.js HelpWord).
 * Kept in the same home.prefs record, applied to the page the moment the switch moves; clicking the
 * word opens the explanation either way.
 */
function HelpHoverToggle() {
  const [prefs, setPrefs] = useState(null);
  useEffect(() => {
    apiGet('/v1/memory/home.prefs?soft=1')
      .then((r) => setPrefs(r?.data?.exists === false ? {} : (r?.data?.value ?? {})))
      .catch((e) => { swallowed('home settings: prefs', e); setPrefs({}); });
  }, []);
  if (prefs === null) return null;
  const on = helpHoverOf(prefs);
  const flip = async () => {
    setPrefs({ ...prefs, helpOnHover: !on });
    applyHelpHover(!on);
    await writeHomePrefs({ helpOnHover: !on }, prefs);
  };
  return html`
    <${SettingsSwitch} checked=${on} onChange=${flip}>
      ${tr('home.settings.helpOnHover', 'Show the help when I rest the pointer on a word')}
    <//>`;
}

/**
 * The home's sections in the order they stand: each one open or closed, and moved one place up or
 * down. The choice is the person's home.prefs record (views/home/home-fold.js), the same one the
 * page and the person's own AI read, so the list and the page cannot disagree.
 * @param {{ sections: Array<{ key: string, label: string, shut: boolean }>, fold: any }} props
 */
function SectionsSetting({ sections, fold }) {
  if (!fold || sections.length < 2) return null;
  const shutOf = (s) => (fold.chosen(s.key) ? fold.isShut(s.key, false) : s.shut);
  const keys = sections.map((s) => s.key);
  const move = (i, by) => {
    const next = [...keys];
    const [k] = next.splice(i, 1);
    next.splice(i + by, 0, k);
    fold.setOrder(next);
  };
  return html`
    <${SettingsSection} title=${tr('home.fold.settingsTitle', 'Sections of the home')}>
      <${Hint}>${tr('home.fold.settingsHint', 'A closed section shows one row: what it holds, and how many things are new since you last opened or closed it. Put first what matters most to you.')}<//>
      <${Readings} rows=${sections.map((s, i) => ({
        key: s.key,
        name: s.label,
        mark: html`<${Action} small soft onClick=${() => fold.setShut(s.key, !shutOf(s))}>
          ${shutOf(s) ? tr('home.fold.stateShut', 'Closed') : tr('home.fold.stateOpen', 'Open')}<//>`,
        end: html`<${MoveButtons} across first=${i === 0} last=${i === sections.length - 1}
          onUp=${() => move(i, -1)} onDown=${() => move(i, 1)}
          upLabel=${tr('home.fold.moveUp', 'Move up')} downLabel=${tr('home.fold.moveDown', 'Move down')} />`,
        last: i === sections.length - 1,
      }))} />
      <${Actions}>
        <${Action} small onClick=${() => fold.setAll(keys, true)}>${tr('home.fold.allShut', 'Close every section')}<//>
        <${Action} small onClick=${() => fold.setAll(keys, false)}>${tr('home.fold.allOpen', 'Open every section')}<//>
        ${fold.order.length > 0 && html`<${Action} small onClick=${() => fold.setOrder([])}>${tr('home.fold.resetOrder', 'Back to the node\'s order')}<//>`}
      <//>
    <//>`;
}

export function HomeSettingsDialog({ open, onClose, session, showToast, sections = [], fold = null }) {
  const [panel, setPanel] = useState('settings');
  useEffect(() => { if (!open) setPanel('settings'); }, [open]);
  if (!open) return null;
  if (panel === 'profile') return html`<${EditProfileModal} session=${session}
    onClose=${() => setPanel('settings')} onSaved=${() => setPanel('settings')}
    onChangePassword=${() => setPanel('password')} />`;
  if (panel === 'password') return html`<${ChangePasswordModal}
    onClose=${() => setPanel('settings')}
    onChanged=${() => { setPanel('settings'); showToast?.(t('profile.landing.passwordChanged')); }} />`;
  return html`
    <${Modal} open=${open} onClose=${onClose} size="md"
      title=${tr('home.settings.title', 'Home settings')}>
      <${SettingsStack}>
        <${ViewSetting} />
        ${/* Inside a dialog a section starts the way it does on the page: the slab, a size smaller. */''}
        <${SettingsAccount} title=${t('homeJourney.account')}>
          <${Action} onClick=${() => setPanel('password')}>${t('profile.landing.changePasswordBtn')}<//>
          <${Action} onClick=${() => setPanel('profile')}>${t('homeJourney.profileLanguage')}<//>
          <${Action} href="/v1/profile?tab=access">${t('homeJourney.security')} →<//>
          <${Hint}>${t('homeJourney.securityHint')}<//>
        <//>
        <${SettingsSection} title=${t('homeJourney.appearance')}>
          <${AchievementsToggle} />
          <${HelpHoverToggle} />
          <${MarginPatternSetting} />
          <${StartPageSetting} dialog />
        <//>
        <${SectionsSetting} sections=${sections} fold=${fold} />
        ${/* Everything that is not the home's own. A full page load rather than a router call: the
              dialog is open over the home, and the cleanest way out of a modal into another shell
              is to leave. */''}
        <${SettingsDoor} href="/v1/profile"
          title=${tr('home.settings.allControls', 'All settings and controls') + ' →'}
          hint=${tr('home.settings.allControlsHint', 'Agents, memory, apps, access, billing: all the settings of your AIMEAT.')} />
      <//>
    <//>`;
}
