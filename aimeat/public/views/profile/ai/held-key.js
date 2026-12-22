/**
 * @file public/views/profile/ai/held-key.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a screen says about the key of an AI provider, in one place for the three screens
 *   that show one: the providers section and the Connection section of the AI models page, and the AI
 *   panel the notebook embeds. After a change of address the node does not send a key saved for the old
 *   one (services/ai/key-binding.ts): GET /v1/ai/providers answers has_key false and `auth.key_held`,
 *   which names both addresses, whether the owner's own key is held and which agents' keys are.
 * @structure keyWords(p) · heldWords(held) · providerIdIn(settingsUrl) ·
 *   allowKeyId(id) · waitsForKey(p) · keyControl(id) · stayAt(id)
 * @usage
 *   sub: heldWords(p.auth?.key_held) || x('pv.keyHint')
 * @version-history
 *   v1.2.0 — 2026-12-22 — An agent's held key for a provider of the node has its words, and so has a key
 *     that nothing says an address for (security review portion 31).
 *   v1.1.0 — 2026-12-22 — keyControl: where the focus goes when a line or a link opens a provider at its key.
 *   v1.0.0 — 2026-12-22 — keyWords and the sentence moved out of providers.js, so the Connection section
 *     says the same; an agent's held key has words of its own (security review portion 31).
 */
import { x } from './frame.js';

/** What a provider's row says about its key: set, missing, held, the node's, or none needed. */
export function keyWords(p) {
  const held = p.auth?.key_held;
  // On a provider of the node the held keys are the agents' own (GET /v1/ai/providers).
  if (p.source === 'node') return [x('pv.keyNode'), held?.agents?.length ? x('pv.keyHeldAgent') : ''].filter(Boolean).join(' · ');
  if (p.auth?.type === 'none') return x('pv.keyNone');
  if (p.auth?.type === 'env') return x('pv.keyEnv');
  if (held?.own) return x('pv.keyHeld');
  const own = p.auth?.has_key ? x('pv.keySet') : '';
  // An agent's key alone is held: the owner's own key, when there is one, works.
  if (held?.agents?.length) return [own, x('pv.keyHeldAgent')].filter(Boolean).join(' · ');
  return own || x('pv.keyMissing');
}

/**
 * The sentences about the held keys, both addresses named, or '' when none is held. When nothing says for
 * which address a key was saved (`given_for` is empty), the sentence says that.
 */
export function heldWords(held) {
  if (!held) return '';
  const at = { from: held.given_for.join(', '), to: held.sends_to.join(', ') };
  const known = held.given_for.length > 0;
  return [
    held.own ? x(known ? 'pv.keyHeldHint' : 'pv.keyHeldHintUnknown', at) : '',
    held.agents.length ? x(known ? 'pv.keyHeldAgents' : 'pv.keyHeldAgentsUnknown', { ...at, agents: held.agents.join(', ') }) : '',
  ].filter(Boolean).join(' ');
}

/**
 * The provider an AI refusal's settingsUrl opens (`/v1/profile?tab=ai&open=ai-provider-<id>`), or null
 * when it opens the page and no provider.
 * @param {string|undefined} settingsUrl
 */
export function providerIdIn(settingsUrl) {
  const query = String(settingsUrl || '').split('?')[1] || '';
  const open = new URLSearchParams(query.split('#')[0]).get('open') || '';
  return open.startsWith('ai-provider-') ? open.slice('ai-provider-'.length) : null;
}

/** The id of the button that allows a provider's held key, which stands outside the field's own part. */
export const allowKeyId = (id) => 'ai-key-allow-' + id;

/** Whether the key is what an opened provider waits for: it is held, or needed and not there. */
export const waitsForKey = (p) => !!p?.auth?.key_held || (p?.auth?.type === 'key' && !p.auth.has_key);

/** The control a person sets a provider's key right with: the button that allows a held key, else the
 *  key field. null while the panel is not drawn. */
export const keyControl = (id) =>
  document.getElementById(allowKeyId(id)) || document.getElementById('ai-key-' + id)?.querySelector('input') || null;

/**
 * After a press whose button went away with what it did: bring the part it stood in into sight when it
 * is out of it, and give it the keyboard's place when nothing else has it, so the next Tab goes on from
 * there and not from the top of the page. `id` is a Stack drawn with `focusLabel` (components/Layout.js).
 */
export function stayAt(id) {
  // After the render the new state causes.
  setTimeout(() => {
    const el = document.getElementById(id);
    if (!el) return;
    const at = el.getBoundingClientRect();
    if (at.top < 80 || at.bottom > window.innerHeight) el.scrollIntoView({ block: 'center' });
    if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true });
  }, 50);
}
