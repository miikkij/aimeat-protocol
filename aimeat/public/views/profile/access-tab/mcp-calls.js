/**
 * @file views/profile/access-tab/mcp-calls.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words for one call this server passed on to an attached MCP server, or did not:
 *   who called, how it ended, why it was stopped, and its digests in a short form. The owner's list
 *   (mcp-servers.js, GET /v1/mcp-servers/calls) and the operator's (admin/security-tab.mcp-gateway.js,
 *   GET /v1/admin/usage/calls?surface=mcp-remote, its `gateway`) read the same call shape (services/mcp-client/gateway-view.ts
 *   ProxiedCall) and say it with these functions, so the two pages say one thing.
 *
 *   A stopped call is said from what the row holds: the reason's code, which rule of the
 *   classification kept the content (`because`), the classification's own name in the reader's
 *   language and the names of the rules that matched. Never the server's English sentence, and never
 *   the content, which the row does not have.
 * @structure whoOf · labelOf · outcomeWord · outcomeTone · whyStopped · reasonWord · shortDigest · digestWords
 * @usage html`<${Desc}>${whyStopped(call, { own: true })}<//>`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import { t, getLocale } from '/js/i18n.js';

const W = (key, vars) => t('mcpGateway.words.' + key, vars);

/** Who made the call: an agent or an app by its name, a person as "name, signed in themselves". */
export function whoOf(call) {
  return call.actorKind === 'person' ? W('inPerson', { name: call.actorName }) : call.actorName;
}

/** The classification's name in the reader's language, then English, then its id. */
export function labelOf(call) {
  const lang = String(getLocale() || 'en').slice(0, 2);
  return call.labelName?.[lang] || call.labelName?.en || call.label || '';
}

const OUTCOME = { sent: 'outcomeSent', stopped: 'outcomeStopped', 'tool-refused': 'outcomeToolRefused', failed: 'outcomeFailed' };
const TONE = { sent: 'fine', stopped: 'danger', 'tool-refused': 'attention', failed: 'attention' };

/** How the call ended, in a word or two. */
export function outcomeWord(call) {
  return W(OUTCOME[call.outcome] || 'outcomeFailed');
}

/** The status tone of that word. */
export function outcomeTone(call) {
  return TONE[call.outcome] || 'attention';
}

/** Which rule of the classification kept the content, as the key suffix of its words. */
const BECAUSE = { clearance: 'Clearance', 'hidden-from-ai': 'Hidden', 'outside-model': 'OutsideModel', regulated: 'Regulated' };
/** The other reasons this server did not send a call. */
const REASON = { REGISTRY_ONLY: 'RegistryOnly', CLASSIFICATION_BUSY: 'Busy', NOT_GRANTED: 'NotGranted', SERVER_DISABLED: 'Disabled', SIGN_IN_REQUIRED: 'SignIn' };

/**
 * Why this server did not send the call, as one or two sentences.
 * @param {any} call @param {{ own?: boolean }} [opts] own: the reader is the account's person, so
 *   whoever runs the service is named in a person's words.
 */
export function whyStopped(call, { own = false } = {}) {
  const vars = { who: whoOf(call), server: call.server, label: labelOf(call), code: call.reason || '' };
  if (call.reason === 'CLASSIFIED') {
    const why = W('why' + (BECAUSE[call.because] || 'Classified'), vars);
    const rules = (call.ruleNames?.length ? call.ruleNames : call.rules) || [];
    return rules.length ? `${why} ${W('ruleFound', { rules: rules.join(', ') })}` : why;
  }
  if (call.reason === 'REGISTRY_ONLY') return W(own ? 'whyRegistryOnlyOwn' : 'whyRegistryOnly', vars);
  return W('why' + (REASON[call.reason] || 'Other'), vars);
}

/** A reason in a few words, for a count of reasons: { reason, because }. */
export function reasonWord({ reason, because }) {
  if (reason === 'CLASSIFIED') return W('reason' + (BECAUSE[because] || 'Classified'));
  return W('reason' + (REASON[reason] || 'Other'), { code: reason || '' });
}

/** A digest's first twelve characters after the algorithm's name; the whole value goes on a title. */
export function shortDigest(digest) {
  const s = String(digest || '');
  return s.slice(s.indexOf(':') + 1).slice(0, 12);
}

/** The call's two digests in one line of words, or '' when the row has none. */
export function digestWords(call) {
  const cut = (on) => (on ? ` (${W('digestCut')})` : '');
  return [
    call.argsDigest ? W('digestSent', { digest: shortDigest(call.argsDigest) }) + cut(call.argsDigestCut) : '',
    call.resultDigest ? W('digestAnswer', { digest: shortDigest(call.resultDigest) }) + cut(call.resultDigestCut) : '',
  ].filter(Boolean).join(' · ');
}
