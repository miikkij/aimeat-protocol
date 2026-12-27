/**
 * @file public/views/appcat/focus-detail.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's own page starts with in the new view. detail.js draws it first in its
 *   layer, and draws the current page (its head, its numbers and every section) under it when the
 *   person asks for it here or an address names a section.
 *
 *   The person's own app, or one they build for somebody else: the name, one or two sentences on who
 *   can open it now (access-words.js), Share and Open; where the app stores data (AppDataAnswer, drawn
 *   by its own component and absent while there is no answer); the box where a wish is written and
 *   copied as a prompt; and one line of links to the feedback, the versions, the laws and Maintenance.
 *
 *   Somebody else's app: the picture, the name, what it does, who it is for when the app says it,
 *   Share, Make your own and Open; the data answer; and one link to everything else.
 *
 *   The prompt is the create dialog's connected prompt (dialogs/generate-prompt.js) with the app's
 *   address added. It asks an AI that is connected to this server to read and publish the app, so a
 *   person whose AI has not connected gets a line that says so and the way to the dialog that has the
 *   connecting step and the long prompt.
 * @structure changePrompt(d, wish) · ChangeBox · LinkLine · FocusStart({ d, shown, open, onOpen })
 * @usage html`<${FocusStart} key=${ref} d=${d} shown=${ids} open=${full} onOpen=${(id) => openFull(id)} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new Apps view; Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useErrorBoundary, useState } from 'preact/hooks';
import htm from 'htm';
import { Action, Actions, Loud } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Stack } from '/components/Layout.js';
import { Note } from '/components/Note.js';
import { PageHead } from '/components/PageHead.js';
import { TextArea } from '/components/TextField.js';
import { AppDataAnswer } from '/components/data-map/AppDataAnswer.js';
import { swallowed } from '/js/swallowed.js';
import { x, xn } from '/views/appcat/i18n.js';
import { openToPlace } from '/views/appcat/model.js';
import { appUrl } from '/views/appcat/dialogs/app-io.js';
import { connectedPrompt } from '/views/appcat/dialogs/generate-prompt.js';
import { useAiConnected } from '/js/journey-steps.js';
import { accessText, usePlaces } from './access-words.js';
import { makeOwn } from './app-card.js';
import { audienceOf } from './app-needs.js';

const html = htm.bind(h);

/** The app as the prompt names it. A person who builds somebody else's app changes that app, not a copy. */
const promptApp = (d) => ({ name: d.meta.name, filename: d.filename, owner: d.owner, own: d.isOwn || d.isBuilder, track: d.manifest.track });

/** The prompt that asks the person's AI to change the app: its name, its address and the wish. */
export function changePrompt(d, wish) {
  return connectedPrompt({ app: promptApp(d), description: wish, lang: d.lang })
    + '\n\nThe app\'s address: ' + location.origin + appUrl(d.rowOwner, d.filename);
}

/** A part that another module draws: when it throws, the page stands without it. */
function Safe({ children }) {
  const [error] = useErrorBoundary((err) => swallowed('appcat: the data answer on an app\'s page', err));
  return error ? null : children;
}

/** The wish and its prompt. */
function ChangeBox({ d }) {
  const [wish, setWish] = useState('');
  const { connected } = useAiConnected();
  // The long prompt for an AI that cannot connect carries the app's source, so it is read first.
  const otherWay = async () => {
    const text = await d.html();
    d.openDialog('generate', { app: { ...promptApp(d), html: text }, description: wish });
  };
  return html`<${Box} name=${x('focus.changeTitle')}
      doors=${html`<${Action} control copy=${changePrompt(d, wish)} onCopied=${() => d.notice(x('focus.changeCopied'), 'success')}>${x('focus.copyToAi')}<//>`}>
    <${Stack} gap="small">
      <${TextArea} rows=${2} ariaLabel=${x('focus.changeTitle')} placeholder=${x('focus.changePh')} value=${wish} onInput=${setWish} />
      ${connected === false ? html`<${Note} kind="hint">${x('focus.notConnected')} <${Action} tone="inline" onClick=${otherWay}>${x('focus.notConnectedDoor')}<//><//>` : null}
    <//>
  <//>`;
}

/** The links under the box, in one line that wraps, with a middle dot between two. */
function LinkLine({ d, shown, open, onOpen }) {
  const waits = d.compliance ? d.compliance.must + d.compliance.should : 0;
  const links = [
    shown.includes('feedback') ? { id: 'feedback', label: x('feedback.title') } : null,
    shown.includes('versions') ? { id: 'versions', label: x('focus.versions') } : null,
    shown.includes('compliance') ? { id: 'compliance', label: x('compliance.title') + (waits ? ': ' + xn('focus.waits', waits) : '') } : null,
    { id: '', label: x('focus.maintenance') },
  ].filter(Boolean);
  return html`<p>${links.map((l, i) => html`${i ? ' · ' : ''}<${Action} key=${l.id} tone="inline"
    expanded=${l.id ? undefined : open} onClick=${() => onOpen(l.id)}>${l.label}<//>`)}</p>`;
}

/**
 * @param {{ d: any, shown: string[], open: boolean, onOpen: (id: string) => void }} props
 *   `d`: the detail's context (detail.js); `shown`: the ids of the sections this app has; `open`:
 *   whether the full page stands under this start; `onOpen(id)` shows it at a section, '' opens and
 *   closes it
 */
export function FocusStart({ d, shown, open, onOpen }) {
  const mine = d.isOwn || d.isBuilder;
  const places = usePlaces(!!openToPlace(d.app));
  const share = html`<${Action} control onClick=${() => d.openDialog('share', { app: d.app })}>${x('focus.share.word')}<//>`;
  const launch = html`<${Loud} control onClick=${d.launch}>${x('card.open')}<//>`;
  const answer = html`<${Safe}><${AppDataAnswer} owner=${d.owner} app=${d.filename} /><//>`;

  if (!mine) {
    const audience = audienceOf(d.app);
    const desc = (d.meta.descriptions && d.meta.descriptions[d.lang]) || d.meta.description || '';
    return html`
      <${PageHead} thing title=${d.meta.name} desc=${desc} marks=${audience ? [x('focus.audience.' + audience)] : null}
        picture=${{ glyph: d.meta.icon, src: d.shotUrl }}
        actions=${html`<${Actions}>${launch}${share}<${Action} control onClick=${() => makeOwn(d.app)}>${x('focus.makeOwn')}<//><//>`} />
      <${Stack} gap="large">
        ${answer}
        <p><${Action} tone="inline" expanded=${open} onClick=${() => onOpen('')}>${x('focus.allDetails')}<//></p>
      <//>`;
  }

  // A draft waits for the person's decision, so the start says it and leads to where it is published.
  const draft = shown.includes('work') && (d.app.has_draft || d.work.hasWork || d.work.proposal);
  return html`
    <${PageHead} thing title=${d.meta.name} desc=${accessText(d.app, places)}
      actions=${html`<${Actions}>${share}${launch}<//>`} />
    <${Stack} gap="large">
      ${answer}
      <${ChangeBox} d=${d} />
      ${draft ? html`<${Note} kind="state" tone="attention">${x('detail.draftWaiting')}. <${Action} tone="inline" onClick=${() => onOpen('work')}>${x('focus.draftDoor')}<//><//>` : null}
      <${LinkLine} d=${d} shown=${shown} open=${open} onOpen=${onOpen} />
    <//>`;
}

export default FocusStart;
