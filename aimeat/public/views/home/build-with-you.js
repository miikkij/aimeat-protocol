/**
 * @file public/views/home/build-with-you.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Rakennamme kanssasi" on the home of a node the store sold: the offer, the request
 *   form, the request's place in the queue, the guide to the organism made for it on the queue's
 *   node, and the finish. One card whose content follows the request's state (Jouni, 1.11 16.22).
 *
 *   ONLY ON A CUSTOMER'S NODE (site.js customerNode()), AND ONLY ONCE THE NODE OPENS THE OFFER.
 *   GET /v1/build-with-you/request says whether the offer is open (offer.available, after the first
 *   MCP connection or the first chat turn on the place's key) and holds the request once it is sent.
 *   The card draws nothing until the offer is open, while the node has no queue, or when the read
 *   fails, so an older node without the route shows the home as it was.
 *
 *   THE BUILD CODE: when the node holds a code for the order (`buildCode`, AIMEAT_SITE_BUILD_CODE), the
 *   card shows the code above the same form, and the request is sent from here; the person connects
 *   nothing else, and the operator's fleet takes it to the queue with the code
 *   (decision-a-store-place-s-build-request-is-stored-on-the-place-and-rel, 2026-12-02).
 *
 *   NO TIME PROMISES. The queue's position and length are shown as numbers, and the state as a word;
 *   nothing on the card says when the work will be done.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure BuildWithYou() · internal: OfferForm, QueueStatus, InvitedGuide, Finished, SpecRows
 * @usage html`<${BuildWithYou} />` (views/home/index.js, after the layout's blocks)
 * @version-history
 *   v1.4.0 — 2026-12-13 — The card is a section of the home's contents rail, since it stands after the
 *     layout's blocks (views/home/index.js). Its examples fit a family as well as a business: a family's
 *     place read "the week's customer feedback" and "your team or your customers".
 *   v1.3.0 — 2026-12-02 — With a build code the card is the form with the code above it: the three steps
 *     that asked to connect the AI to aimeat.io and to the place are gone (Solo walk B5). The form sends the
 *     page's language, so the builders answer in it.
 *   v1.2.0 — 2026-12-02 — The card is the buyer's only (place-buyer.js): a person the buyer invited saw
 *     the owner's build code on their first home (Solo walk, A1).
 *   v1.1.4 — 2026-12-02 — parseUrl() instead of URL.canParse, which Safari has only from 17.
 *   v1.1.3 — 2026-11-02 — The invitation step is true whether or not the person has accepted it (the place
 *     cannot see that), and the follow link says "Open it on <host>" instead of the organism's name, which
 *     ran past the edge at 390 px (first-timer round on crew60).
 *   v1.1.2 — 2026-11-01 — The invitation step says the aimeat.io account and links its Shared places
 *     page, unless the queue says the invitation went only to an email address (inviteEmail without
 *     inviteAccount).
 *   v1.1.1 — 2026-11-01 — "Connect the chat" opens the Access page at its MCP servers section.
 *   v1.1.0 — 2026-11-01 — BuildCodeCard: the build code and three steps, shown when the node has a
 *     code and no request (commercial-1c and aimeat-protocol-4e, the new model); aimeat.io is the
 *     node's queueOrigin, and the place's chat is the second way in when the node has it. Step 1
 *     says to pick an agent with full access on aimeat.io's consent page: the queue's tool needs
 *     exchange:write and ext:invoke (since 2026-11-02 exchange:invoke, which exchange:write covers).
 *   v1.0.1 — 2026-11-01 — The first state names the operator: the operator's agent takes the request
 *     to the queue, not the place. The node calls it 'waiting-for-operator' ('received' before).
 *   v1.0.0 — 2026-11-01 — Initial (Jouni, 1.11 16.22, via Grok and commercial-1c; the node's routes
 *     and the queue are aimeat-protocol-4e's and aimeat-apps-c9's).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { customerNode } from '/js/site.js';
import { getSession } from '/js/services/auth.js';
import { placeBuyer } from './place-buyer.js';
import { parseUrl } from '/js/parse-url.js';
import { useShared, invalidateShared } from '/views/surface/shared-read.js';
import { Band, BandNote } from '/components/Band.js';
import { NamedRow } from '/components/NamedRow.js';
import { IndexList, IndexStep } from '/components/NumberedIndex.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Fields, FormActions } from '/components/Field.js';
import { CopyButton } from '/components/CopyButton.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const fill = (s, vars) => Object.entries(vars).reduce((out, [k, v]) => out.split(`{${k}}`).join(String(v)), s);

const KEY = 'build-with-you';
const PATH = '/v1/build-with-you/request';
/** Where the build request is sent when the node has no queue address (the store's own node). */
const AIMEAT_ORIGIN = 'https://aimeat.io';

/** The four parts of the request, in the order the person fills them. */
const SPEC = [
  { id: 'what', long: true, label: ['home.buildWithYou.what', 'What'],
    hint: ['home.buildWithYou.whatHint', 'For example, an agent that gathers the week\'s messages into one summary every Friday.'] },
  { id: 'forWhom', label: ['home.buildWithYou.forWhom', 'For whom'],
    hint: ['home.buildWithYou.forWhomHint', 'You, your family, your team or your customers.'] },
  { id: 'use', long: true, label: ['home.buildWithYou.use', 'What for'],
    hint: ['home.buildWithYou.useHint', 'What you do with it once it is ready.'] },
  { id: 'readyWhen', label: ['home.buildWithYou.readyWhen', 'Ready when'],
    hint: ['home.buildWithYou.readyWhenHint', 'When you would like to use it.'] },
];

/**
 * The queue's state words. 'waiting-for-operator' is the node's own: stored here until the
 * operator's fleet takes it to the queue (the place holds no key to the queue), so it names the
 * operator. 'received' was its first name and reads the same.
 */
const WAITING = ['home.buildWithYou.state.received', 'Sent to the operator, who passes it to the queue.'];
const STATE_WORDS = {
  'waiting-for-operator': WAITING,
  received: WAITING,
  queued: ['home.buildWithYou.state.queued', 'In the queue'],
  building: ['home.buildWithYou.state.building', 'Being built'],
  invited: ['home.buildWithYou.state.invited', 'Invitation sent'],
  done: ['home.buildWithYou.state.done', 'Ready'],
  declined: ['home.buildWithYou.state.declined', 'Not taken on'],
};

function title() {
  return tr('home.buildWithYou.title', 'We build it with you');
}

/** The card, or nothing: not a customer's node, no queue, the offer not open yet, or no answer. */
export function BuildWithYou() {
  // The buyer's alone: the build code is their order, and the node refuses the request to anyone else
  // (services/builder/with-you.ts buyerOnly; place-buyer.js).
  const enabled = customerNode() && placeBuyer(getSession());
  const { data } = useShared(KEY, enabled ? PATH : '', [KEY]);
  if (!enabled || !data) return null;
  const { offer, request } = data;
  const queueOrigin = typeof data.queueOrigin === 'string' ? data.queueOrigin : '';
  const buildCode = typeof data.buildCode === 'string' ? data.buildCode.trim() : '';

  // A section of the home's contents rail under its own heading: the card stands after the layout's
  // blocks, so the rail is how a person on a long home finds it (components/ContentsRail.js).
  const section = (body) => html`<div class="rail-mark" data-rail=${KEY}>${body}</div>`;
  if (!request && buildCode) {
    return section(html`<${OfferForm} code=${buildCode} host=${hostOf(queueOrigin || AIMEAT_ORIGIN) || 'aimeat.io'} />`);
  }
  if (!request) return offer?.available ? section(html`<${OfferForm} />`) : null;
  if (request.state === 'done') return section(html`<${Finished} />`);
  if (request.state === 'invited' || (request.organismInviteSent && request.state !== 'declined')) {
    return section(html`<${InvitedGuide} request=${request} queueOrigin=${queueOrigin} />`);
  }
  return section(html`<${QueueStatus} request=${request} />`);
}

/**
 * The offer: the promise, what it covers, and the four-part request sent with one button. With the
 * store's build code (`code`) the card shows the code and where the work is followed (`host`, the
 * builders' node); the request is sent from here like any other, and the person connects nothing
 * else (decision-a-store-place-s-build-request-is-stored-on-the-place-and-rel).
 */
function OfferForm({ code = '', host = '' }) {
  const [spec, setSpec] = useState({ what: '', forWhom: '', use: '', readyWhen: '' });
  const [missing, setMissing] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async () => {
    const empty = SPEC.filter((p) => !spec[p.id].trim()).map((p) => p.id);
    setMissing(empty);
    if (empty.length) { setError(tr('home.buildWithYou.fillAll', 'Fill in all four parts.')); return; }
    setBusy(true);
    setError('');
    try {
      // The page's language goes with it, so the builders answer in the language the person reads.
      await apiPost(PATH, { ...Object.fromEntries(SPEC.map((p) => [p.id, spec[p.id].trim()])), lang: getLocale() });
      invalidateShared(KEY, PATH);
    } catch (e) {
      // A request already sent from another tab or by the person's AI: show it rather than refuse.
      if (e?.code === 'BUILD_REQUEST_EXISTS') { invalidateShared(KEY, PATH); return; }
      setError(e?.code === 'BUILD_WITH_YOU_OFF'
        ? tr('home.buildWithYou.off', 'Requests cannot be sent just now.')
        : e?.code === 'VALIDATION_ERROR'
          ? tr('home.buildWithYou.fillAll', 'Fill in all four parts.')
          : tr('home.buildWithYou.sendFailed', 'The request did not go through. Try again in a moment.'));
    } finally {
      setBusy(false);
    }
  };

  const set = (id) => (value) => {
    setSpec((prev) => ({ ...prev, [id]: value }));
    if (missing.includes(id) && value.trim()) setMissing((prev) => prev.filter((m) => m !== id));
  };

  return html`
    <${Band} title=${title()}>
      <${Note} kind="lead">${tr('home.buildWithYou.promise', 'We build your first complete piece of work with you.')}<//>
      <${BandNote}>${tr('home.buildWithYou.scope', 'Tell us with your AI what you need: one agent or one small app. Bigger work is priced separately.')}<//>
      ${code && html`
        <${NamedRow} label=${tr('home.buildWithYou.codeLabel', 'Your build code')}>
          <code>${code}</code> <${CopyButton} text=${code} label=${tr('home.buildWithYou.codeCopy', 'Copy the code')} />
        <//>`}
      <${Fields} column>
        ${SPEC.map((p) => {
          const Control = p.long ? TextArea : TextField;
          return html`<${Control} key=${p.id} label=${tr(...p.label)} hint=${tr(...p.hint)}
            rows=${p.long ? 3 : undefined} value=${spec[p.id]} onInput=${set(p.id)}
            invalid=${missing.includes(p.id)} />`;
        })}
      <//>
      ${error && html`<${Note} kind="message" error>${error}<//>`}
      <${FormActions}>
        <${Loud} disabled=${busy} onClick=${send}>${tr('home.buildWithYou.send', 'Send the request')}<//>
      <//>
      <${Note} kind="hint">${tr('home.buildWithYou.aiCanDo', 'You can also ask your AI to fill in the request with you. It can send it and tell you where you are in the queue.')}<//>
      ${code && html`<${Note} kind="hint">${fill(tr('home.buildWithYou.codeStepFollow', 'When your request is taken on, you get an invitation to its own workspace on {host}. You follow the work there.'), { host })}<//>`}
    <//>`;
}

/** Where the request stands: the state word, the place in the queue as numbers, what was sent. */
function QueueStatus({ request }) {
  const word = STATE_WORDS[request.state] || null;
  const placed = Number.isFinite(request.position) && Number.isFinite(request.queueLength);
  return html`
    <${Band} title=${title()}>
      ${placed && request.state !== 'declined' && html`
        <${Note} kind="lead">${fill(tr('home.buildWithYou.position', 'You are number {n} of {total} requests in the queue.'),
          { n: request.position, total: request.queueLength })}<//>`}
      ${word && html`<${NamedRow} label=${tr('home.buildWithYou.stateLabel', 'Status')}>${tr(...word)}<//>`}
      ${request.note && html`<${NamedRow} label=${tr('home.buildWithYou.noteLabel', 'Message from the builders')}>${request.note}<//>`}
      <${SpecRows} spec=${request.spec} />
      <${Actions}>
        <${Action} small soft href="/v1/home?trail=1">${tr('home.buildWithYou.trailLink', 'Everything done in your AIMEAT')} →<//>
      <//>
    <//>`;
}

/** The operator invited them: the organism on the queue's node, the email, and the three steps. */
function InvitedGuide({ request, queueOrigin }) {
  const org = request.organism || null;
  const orgHref = org?.url || (queueOrigin && org?.id
    ? `${queueOrigin}/v1/profile?tab=organisms&org=${encodeURIComponent(org.id)}` : '');
  const host = hostOf(queueOrigin || org?.url || '') || 'aimeat.io';
  const connectHref = queueOrigin ? `${queueOrigin}/v1/profile?tab=mcp` : '';
  // The invitation goes to the person's account on the queue's node; the email words only when the
  // queue says it went to an address (commercial's crew56 chain test: it went to the account).
  const byEmail = !!request.inviteEmail && !request.inviteAccount;
  const invitesHref = queueOrigin ? `${queueOrigin}/v1/profile?tab=organisms` : '';
  return html`
    <${Band} title=${title()}>
      <${Note} kind="lead">${org?.name
        ? fill(tr('home.buildWithYou.invitedNamed', 'A shared place called {name} was made on {host} for your request. You, your AI and the builders work there together.'), { name: org.name, host })
        : fill(tr('home.buildWithYou.invited', 'A shared place was made on {host} for your request. You, your AI and the builders work there together.'), { host })}<//>
      <${IndexList} steps>
        <${IndexStep}>
          ${byEmail
            ? fill(tr('home.buildWithYou.acceptTo', 'Accept the invitation in your email. It went to {email}.'), { email: request.inviteEmail })
            : html`${fill(tr('home.buildWithYou.acceptAccount', 'The invitation went to your {host} account, on its Shared places page. Accept it there, if you have not done so yet.'), { host })}
              ${invitesHref && html`<${Actions}><${Action} small href=${invitesHref} newTab>${tr('home.buildWithYou.acceptAccountButton', 'Open the invitation')} →<//><//>`}`}
        <//>
        <${IndexStep}>
          ${fill(tr('home.buildWithYou.follow', 'Follow the work on {host}.'), { host })}
          ${/* A short label: the organism's name is in the lead above, and as a link it ran past a phone's edge. */''}
          ${orgHref && html`<${Actions}><${Action} small href=${orgHref} newTab>${fill(tr('home.buildWithYou.followButton', 'Open it on {host}'), { host })} →<//><//>`}
        <//>
        <${IndexStep}>
          ${fill(tr('home.buildWithYou.connectThere', 'Connect your AI to {host} too, the same way as here: open Connect your AI on {host}, pick your AI and follow the steps on the page. At the end you approve the connection.'), { host })}
          ${connectHref && html`<${Actions}><${Action} small href=${connectHref} newTab>${tr('home.buildWithYou.connectThereButton', 'Connect your AI there')} →<//><//>`}
        <//>
      <//>
      ${request.note && html`<${NamedRow} label=${tr('home.buildWithYou.noteLabel', 'Message from the builders')}>${request.note}<//>`}
      <${SpecRows} spec=${request.spec} />
      <${Actions}>
        <${Action} small soft href="/v1/home?trail=1">${tr('home.buildWithYou.trailLink', 'Everything done in your AIMEAT')} →<//>
      <//>
    <//>`;
}

/** The finish: it works, and how to go on with an AI of their own. */
function Finished() {
  return html`
    <${Band} title=${title()}>
      <${Note} kind="lead">${tr('home.buildWithYou.doneTitle', 'Your agent is ready and working.')}<//>
      <${BandNote}>${tr('home.buildWithYou.continue', 'From here you can carry on alone with your own AI. Claude Code, Codex and a Grok bot can all connect to your AIMEAT and keep developing what was built.')}<//>
      <${Actions}>
        <${Action} small href="/v1/help#outside">${tr('home.buildWithYou.continueLink', 'How to connect them')} →<//>
        <${Action} small soft href="/v1/home?trail=1">${tr('home.buildWithYou.trailLink', 'Everything done in your AIMEAT')} →<//>
      <//>
    <//>`;
}

/** What the person sent, so the card says what is being built. */
function SpecRows({ spec }) {
  if (!spec) return null;
  return html`${SPEC.filter((p) => spec[p.id]).map((p) => html`
    <${NamedRow} key=${p.id} label=${tr(...p.label)}>${spec[p.id]}<//>`)}`;
}

/** The host part of an address, or '' when there is none to read. */
function hostOf(url) {
  return (url && parseUrl(url)?.host) || '';
}

export default BuildWithYou;
