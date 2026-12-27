/**
 * @file src/services/operator-services/notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person is told of an operator service, and when. Two terms are told by name: the
 *   service reads their private records (memory:read-as-owner, with the operator's reason), and it is
 *   required, so only the operator turns it off. The ledger line keeps what the last stored notice said
 *   (`told`, ./ledger.ts), so a term that begins after it is told too:
 *     - the first agent: `operator_service_on`, what the service is and may do;
 *     - an agent that comes back over the person's own off, because the entry is required now:
 *       `operator_service_required`;
 *     - a term that begins while the agent is there (an approval that gives the private read, a setting
 *       change that makes the service required): `operator_service_terms`, the terms that hold now.
 *   A line told before 2026-12-23 does not say what of, so a term that holds on it is told once more.
 *   Marked only after the notice was stored, so a failed one is tried at the next approval or sweep. One
 *   approval or sweep tells a person at a time, on every process of the node (spendOnce).
 *
 *   Called by the approval (routes/agents/device-auth-operator-service.ts) and by the sweep (./sweep.ts).
 * @structure asSentence · sentenceIn · policyParts · firstNotice · requiredNotice · termsNotice ·
 *   tellPerson · tellTermsNow
 * @usage await tellPerson(storage, config, entry, account, heldScopes, { requiredNow });
 * @version-history
 *   v1.0.1 — 2026-12-23 — An approval takes an ended term off the mark, and of two notices at the same moment
 *     one goes out (change-prover, security review portion 49).
 *   v1.0.0 — 2026-12-23 — Moved out of routes/agents/device-auth-operator-service.ts, and the terms are
 *     told when they begin (security review portion 49, F-b2100d2fd3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { PRIVATE_READ_WORD } from '../../config/operator-services.js';
import { createT, type Locale } from '../../i18n.js';
import { logger } from '../../utils/logger.js';
import { spendOnce, unspend } from '../ephemeral-claims.js';
import { notify } from '../notify.js';
import { recipientLocale, fillNotifTemplate } from '../notifications/recipient-words.js';
import { plainPermission } from '../permission-ask.js';
import { isRequired, privateReadGranted, type ServiceEntryNow } from '../operator-services-record/entries.js';
import { readLine, markTold, endTold, type LedgerLine, type ToldTerms } from '../operator-services-record/ledger.js';
import { OPERATOR_CONTACT } from '../operator-services-record/required.js';

type Notice = Parameters<typeof notify>[2];

/** An operator's text as a sentence that ends once: the text may or may not carry its own full stop. */
const asSentence = (raw: string | undefined): string => {
  const text = (raw ?? '').trim();
  return text && !/[.!?]$/.test(text) ? `${text}.` : text;
};

/** A sentence from `notiftext.<key>` in `locale` with `vars` filled, or the English `fallback` while the locale has no such key. */
function sentenceIn(locale: Locale, key: string, fallback: string, vars: Record<string, string>): string {
  const tpl = createT(locale)(`notiftext.${key}`);
  return tpl !== `notiftext.${key}` ? fillNotifTemplate(tpl, vars) : fallback;
}

/**
 * The phase-2 parts of a notice: whether the service is required, why it reads private records (the
 * private-read exception) and how the person can help it. `vars` carries the raw values (`required`,
 * `private_read_reason`, `how_to_help`) and the sentences in the person's language (`off`,
 * `private_read`, `help`, each from its own notiftext key with an English fallback; `private_read`
 * and `help` are empty when they do not apply), so a body template places them whole.
 */
function policyParts(entry: ServiceEntryNow, scopes: readonly string[], locale: Locale) {
  const terms = termsNow(entry, scopes);
  const reason = terms.private_read ? asSentence(entry.private_read_reason) : '';
  const help = asSentence(entry.how_to_help);
  const off = terms.required
    ? sentenceIn(locale, 'operator_service_on.off_required', 'The operator requires it, so only the operator can turn it off.', {})
    : sentenceIn(locale, 'operator_service_on.off_self', 'You can turn it off for yourself at any time on your Agents page: remove its agent.', {});
  const privateRead = reason
    ? sentenceIn(locale, 'operator_service_on.private_read', `It also reads your private records. The operator says why: ${reason}`, { reason })
    : '';
  const helpText = help ? sentenceIn(locale, 'operator_service_on.how_to_help', `How you can help: ${help}`, { how_to_help: help }) : '';
  return {
    vars: {
      required: terms.required ? 'true' : 'false', private_read_reason: reason, how_to_help: help,
      off, private_read: privateRead ? `${privateRead} ` : '', help: helpText ? `${helpText} ` : '',
    },
    off, privateRead,
  };
}

/** The terms that hold for an agent with `scopes` under the present entry. */
const termsNow = (entry: ServiceEntryNow, scopes: readonly string[]): ToldTerms => ({
  private_read: privateReadGranted(entry) && scopes.includes(PRIVATE_READ_WORD),
  required: isRequired(entry),
});

/** The first agent: what the service is, what it may do, and who can turn it off. */
function firstNotice(entry: ServiceEntryNow, scopes: readonly string[], locale: Locale): Notice {
  // Each permission's sentence from the agent page, named in the language's quotation marks
  // (notiftext.operator_service_on.quoted), separated by semicolons.
  const quoted = createT(locale)('notiftext.operator_service_on.quoted');
  const policy = policyParts(entry, scopes, locale);
  // The private read is said apart, in its own sentence with the operator's reason, never inside the list.
  const listed = policy.privateRead ? scopes.filter((w) => w !== PRIVATE_READ_WORD) : scopes;
  const may = listed.map((w) => plainPermission(w, locale) ?? w)
    .map((s) => fillNotifTemplate(quoted, { text: s.replace(/\.$/, '') })).join('; ');
  const description = asSentence(entry.description);
  // The operator's own words, in a sentence of their own with a lead-in in the person's language;
  // nothing when the entry has no description.
  const about = description ? `${fillNotifTemplate(createT(locale)('notiftext.operator_service_on.about'), { description })} ` : '';
  // Each prefix in the language's quotation marks, separated by commas, so a prefix's own final "."
  // never meets the sentence's.
  const rawPrefixes = entry.write_prefixes ?? [];
  const prefixes = rawPrefixes.map((p) => fillNotifTemplate(quoted, { text: p })).join(', ');
  const where = prefixes ? ` As you, it writes in your memory only under keys that begin with: ${prefixes}.` : '';
  return {
    type: 'operator_service_on',
    title: `${entry.display_name} is switched on for you`,
    // The same words as notiftext.operator_service_on(_fenced).body: the person's own account, which is
    // true whether the entry's audience is everyone or named accounts.
    body: `The operator switched ${entry.display_name} on for your account, so it now has an agent there. ${about}Its permissions: ${may}.${where} ${policy.vars.private_read}${policy.vars.help}${policy.off} You can ask the operator more with a message to ${OPERATOR_CONTACT}.`,
    link: '/v1/profile?tab=agents',
    // Two texts, so a language never has to say "it writes under" with nothing after it. The stored
    // words are the person's stored language (push and email send them); the page says the notice
    // again in its own language from `scope_words` and `description` (js/services/notifications.js).
    i18n: {
      key: prefixes ? 'operator_service_on_fenced' : 'operator_service_on',
      vars: {
        service: entry.display_name, about, description, permissions: may, scope_words: listed.join(','),
        write_prefixes: prefixes, prefix_words: rawPrefixes.join(','), contact: OPERATOR_CONTACT,
        ...policy.vars,
      },
    },
  };
}

/** The person had turned the service off and gets its agent again because the entry is required now. */
function requiredNotice(entry: ServiceEntryNow, scopes: readonly string[], locale: Locale): Notice {
  const description = asSentence(entry.description);
  const policy = policyParts(entry, scopes, locale);
  const about = description ? `${description} ` : '';
  return {
    type: 'operator_service_required',
    title: `${entry.display_name} is now required`,
    // The same words as notiftext.operator_service_required.body.
    body: `You turned ${entry.display_name} off earlier. The operator now requires it, so it has an agent in your account again, and only the operator can turn it off. ${about}${policy.vars.private_read}${policy.vars.help}You can ask the operator more with a message to ${OPERATOR_CONTACT}.`,
    link: '/v1/profile?tab=agents',
    i18n: {
      key: 'operator_service_required',
      vars: { service: entry.display_name, description, scope_words: scopes.join(','), contact: OPERATOR_CONTACT, ...policy.vars },
    },
  };
}

/** The terms that hold now, for a person whose last notice did not say them. */
function termsNotice(entry: ServiceEntryNow, scopes: readonly string[], locale: Locale): Notice {
  const policy = policyParts(entry, scopes, locale);
  return {
    type: 'operator_service_terms',
    title: `The terms of ${entry.display_name} on your account`,
    // The same words as notiftext.operator_service_terms.body.
    body: `${entry.display_name} has an agent in your account, and this applies to it now. ${policy.vars.private_read}${policy.off} You can ask the operator more with a message to ${OPERATOR_CONTACT}.`,
    link: '/v1/profile?tab=agents',
    i18n: { key: 'operator_service_terms', vars: { service: entry.display_name, contact: OPERATOR_CONTACT, ...policy.vars } },
  };
}

/** Whether a term holds now that the stored notice did not say. */
const begun = (line: LedgerLine, terms: ToldTerms): boolean =>
  (terms.private_read && !line.told?.private_read) || (terms.required && !line.told?.required);

/** The place one approval or sweep holds while it tells a person, and how long one that stopped half-way holds it. */
const TELLING = 'operator-service-telling';
const TELLING_MS = 60_000;

/**
 * After an approval: tell the person what they have not been told. A term that ended is taken off the mark. `scopes`: what the agent holds;
 * `requiredNow`: the approval went over their own off. Never throws.
 */
export async function tellPerson(
  storage: Storage, config: AimeatConfig, entry: ServiceEntryNow, account: string, scopes: readonly string[], opts: { requiredNow?: boolean } = {},
): Promise<void> {
  const place = `${config.nodeId} ${entry.id} ${account}`;
  let mine = false;
  try {
    mine = await spendOnce(TELLING, place, Date.now() + TELLING_MS);
    if (!mine) return;
    const line = await readLine(storage, config.nodeId, entry.id, account);
    if (!line) return;
    const terms = termsNow(entry, scopes);
    const say = opts.requiredNow ? requiredNotice : !line.told_at ? firstNotice : begun(line, terms) ? termsNotice : null;
    if (!say) { await endTold(storage, config.nodeId, entry.id, account, terms); return; }
    const ghii = `${account}@${config.nodeId}`;
    const r = await notify(storage, ghii, say(entry, scopes, await recipientLocale(storage, ghii)));
    if (r.stored) await markTold(storage, config.nodeId, entry.id, account, terms);
  } catch (err) {
    logger.warn('operator services: the person was not told of the service\'s agent; the next approval or sweep tries again', { service: entry.id, account, error: String(err) });
  } finally {
    if (mine) await unspend(TELLING, place).catch((err: unknown) => logger.debug('operator services: the place of a notice ends by itself', { service: entry.id, error: String(err) }));
  }
}

/**
 * The sweep's half, for an active line after a change of the setting: a term that began is told, and a
 * term that ended is taken off the mark, so it is told again if it comes back. Never throws.
 */
export async function tellTermsNow(
  storage: Storage, config: AimeatConfig, entry: ServiceEntryNow, account: string, line: LedgerLine, scopes: readonly string[],
): Promise<void> {
  if (!line.told_at) return;
  const terms = termsNow(entry, scopes);
  if (begun(line, terms)) { await tellPerson(storage, config, entry, account, scopes); return; }
  try {
    await endTold(storage, config.nodeId, entry.id, account, terms);
  } catch (err) {
    logger.warn('operator services: the mark of what the person was told was not updated; the next sweep tries again', { service: entry.id, account, error: String(err) });
  }
}
