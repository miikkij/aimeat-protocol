/**
 * @file public/views/profile/ai/app-list.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of apps that may use the person's AI (`app_allowlist` of the AI settings), read
 *   and changed in the budget section of the AI models page: every app, or only the ones ticked. The
 *   rows are the names that used the AI in the last 30 days and the names on the stored list, because
 *   AIMEAT's own features use the AI under names of their own (the chat and the agents as `llm-proxy`)
 *   and a list that leaves one out stops it. The save names the version of the settings it was made
 *   from, and a list saved elsewhere meanwhile is read again with the person's own changes kept.
 * @structure AllowedApps({ settings, usedApps, onSaved })
 * @usage html`<${AllowedApps} settings=${ctx.aiSettings} usedApps=${names} onSaved=${ctx.loadUsage} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, decision D3): the page named the list in its
 *     refusals and had no place to see it or change it.
 */
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { refusalCode, refusalMessage } from '/js/refusal-words.js';
import {
  AGENTS_AND_CHAT, appListAfter, appListDraftOf, appListNames, appListValue, appNameOf, settingsSave,
} from '/js/services/ai-app-usage.js';
import { Action, Actions } from '/components/Action.js';
import { Check } from '/components/Check.js';
import { FactLine } from '/components/Facts.js';
import { Field } from '/components/Field.js';
import { Stack } from '/components/Layout.js';
import { Note } from '/components/Note.js';
import { TextField } from '/components/TextField.js';
import { stayAt } from './held-key.js';

const html = htm.bind(h);
const w = (key, vars) => t('aipage.appList.' + key, vars);
const wordOf = (name) => (name === AGENTS_AND_CHAT ? w('agents') : name);
const ID = 'ai-app-list';

/** The stored list in one sentence. */
function stateWords({ only, names }) {
  if (!only) return w('every');
  return names.length ? w('only', { apps: names.map(wordOf).join(', ') }) : w('none');
}

/**
 * @param {{ settings: any, usedApps: string[], onSaved: () => any }} props `settings` is the answer of
 *   GET /v1/ai/settings; `usedApps` the names that used the AI; `onSaved` reads the settings again
 */
export function AllowedApps({ settings, usedApps, onSaved }) {
  const [draft, setDraft] = useState(null);
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  // The settings are read again at every live update: what the person changed in the open form stays.
  const read = useRef(settings);
  useEffect(() => {
    const was = read.current;
    read.current = settings;
    setDraft((d) => (d ? appListAfter(d, was, settings) : d));
  }, [settings]);

  if (!settings) return null;
  const stored = appListDraftOf(settings);

  if (!draft) {
    return html`
      <${Stack} id=${ID} focusLabel=${w('label')}>
        <${FactLine}>${stateWords(stored)}<//>
        <${Actions}><${Action} small soft onClick=${() => { setMessage(null); setDraft(stored); }}>${w('change')}<//><//>
        ${message ? html`<${Note} kind="message" error=${message.error}>${message.text}<//>` : null}
      <//>`;
  }

  const names = appListNames(draft, stored, usedApps);
  const close = () => { setDraft(null); setAdding(''); stayAt(ID); };
  // A list made for the first time starts with everything that uses the AI now, so it stops nothing by surprise.
  const only = () => setDraft((d) => ({ only: true, names: d.names.length || stored.only ? d.names : appListNames(d, stored, usedApps) }));
  const tick = (name, on) => setDraft((d) => ({ ...d, names: on ? [...d.names, name] : d.names.filter((n) => n !== name) }));
  const add = () => {
    const name = appNameOf(adding);
    if (!name) return;
    setDraft((d) => (d.names.some((n) => appNameOf(n) === name) ? d : { ...d, names: [...d.names, name] }));
    setAdding('');
  };

  async function save() {
    // A name still in the field was meant to be on the list.
    const typed = appNameOf(adding);
    const next = draft.only && typed && !draft.names.some((n) => appNameOf(n) === typed)
      ? { ...draft, names: [...draft.names, typed] } : draft;
    setBusy(true);
    setMessage(null);
    try {
      const r = await apiPost('/v1/ai/settings', settingsSave({ app_allowlist: appListValue(next) }, settings));
      if (r?.ok === false) throw r;
      setMessage({ text: w(!next.only ? 'savedEvery' : next.names.length ? 'savedOnly' : 'savedNone') });
      await onSaved?.();
      close();
    } catch (e) {
      const changed = refusalCode(e) === 'VERSION_CONFLICT';
      setMessage({ text: changed ? w('changed') : refusalMessage(e, t('aipage.saveFailed')), error: true });
      if (changed) await onSaved?.();
    }
    setBusy(false);
  }

  return html`
    <${Stack} id=${ID} focusLabel=${w('label')}>
      <${Check} radio name="ai-app-list" checked=${!draft.only} onChange=${() => setDraft((d) => ({ ...d, only: false }))}>${w('modeEvery')}<//>
      <${Check} radio name="ai-app-list" checked=${draft.only} onChange=${only}>${w('modeOnly')}<//>
      ${draft.only ? html`
        <${Field} group label=${w('listLabel')} hint=${w('hint')}>
          ${names.map((name) => html`<${Check} key=${name} checked=${draft.names.includes(name)} onChange=${(on) => tick(name, on)}>${wordOf(name)}<//>`)}
        <//>
        <${TextField} box noManager label=${w('add')} hint=${w('addHint')} placeholder="notes" maxLength=${300} value=${adding}
          onInput=${(v) => setAdding(v)} onEnter=${add}
          actions=${html`<${Action} small disabled=${!appNameOf(adding)} onClick=${add}>${w('addDo')}<//>`} />
        ${draft.names.length || appNameOf(adding) ? null : html`<${Note} kind="message" error>${w('emptyWarn')}<//>`}` : null}
      <${Actions}>
        <${Action} small disabled=${busy} onClick=${save}>${t('aipage.save')}<//>
        <${Action} small soft onClick=${() => { setMessage(null); close(); }}>${t('aipage.cancel')}<//>
      <//>
      ${message ? html`<${Note} kind="message" error=${message.error}>${message.text}<//>` : null}
    <//>`;
}
