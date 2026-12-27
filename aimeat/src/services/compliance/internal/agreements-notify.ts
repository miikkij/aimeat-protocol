/**
 * @file src/services/compliance/internal/agreements-notify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every step of a data processing agreement tells the party it concerns (plan
 *   doc-mvmr4i2wdk0p, D4.3, and the notification table of the design): a bell notice with a push to
 *   an account on this node, and an e-mail, which reaches a counterparty who has no account at all.
 *   Who gets what, per step:
 *
 *     step                counterparty               operator
 *     sent                e-mail + bell              -
 *     reminder            e-mail                     bell (on the 7th day)
 *     counterparty-signed e-mail (receipt)          bell + e-mail
 *     copy-received       e-mail (received)          bell (confirm or reject)
 *     copy-rejected       e-mail + bell (the reason) -
 *     in-force            e-mail with the PDF + bell e-mail with the PDF + bell
 *     notice              e-mail + bell              bell
 *     notice-reminder     e-mail                     -
 *     objection           -                          bell + e-mail
 *     breach              e-mail + bell              bell
 *     ended               e-mail                     bell (the deletion clock)
 *     deletion-done       e-mail (the certificate)   -
 *
 *   The e-mails of sent, notice, breach and ended go out whatever the person's notification settings
 *   say, because the agreement requires them; the bell follows the person's own settings as always.
 *   A step is told once; the caller writes what went out into the agreement's history. Whether it
 *   reached the counterparty is asked with reached(told), and nowhere else.
 * @structure AgreementEvent · Told · reached() · howReached() · tellAgreement()
 * @usage const told = await tellAgreement(deps, agreement, 'sent', { pdf });
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-25 — The end and the deletion of an agreement that was never sent are not told to the
 *     counterparty, and with nothing in force they name the last version sent, not a draft (security
 *     review, item 52.2).
 *   2026-12-24 — Security review portion 52: reached() is the one answer to whether a step reached the
 *     counterparty, and the operator is told when a change or breach notice did not (F-b19b13a63e,
 *     F-375cfdc746); a change notice names the security measures it changes (F-e387024963); "attached" is
 *     said only when a PDF is; a released account name gets no notice (F-f738d526f4). A breach, the end
 *     and the deletion are told to the party of the version in force, also while a draft names another.
 *   2026-12-23 — The Finnish notices address the other company in the plural, and a name is no longer
 *     inflected with a colon.
 *   2026-11-05 — Moved unchanged from src/services/compliance-agreements-notify.ts to src/services/compliance/internal/agreements-notify.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v1.0.3 — 2026-11-04 — Both sides' mail goes through mail-gate.ts sendMail: the contact the operator
 *     wrote and the operator's own address as operator mail, a counterparty account's proven address as
 *     an owner mail (codebase analysis 2026-11-03, item B3).
 *   v1.0.2 — 2026-11-04 — The account's address is asked of provenOwnerAddress, which also compares it
 *     with the proven hash (codebase analysis 2026-11-03, item A9).
 *   v1.0.1 — 2026-11-02 — A counterparty account's own address is used only when it is verified
 *     (owner-mail-address.ts); `contactEmail` is unchanged (secaudit2026nov02d round 13).
 *   v1.0.0 — 2026-10-24 — Initial (plan doc-mvmr4i2wdk0p, D4.3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { notify } from '../../notify.js';
import { nodeContext } from '../../node/context.js';
import { provenOwnerAddress } from '../../email/owner-mail-address.js';
import { sendMail, type MailIntent, type MailMessage } from '../../mail-gate.js';
import { wrapHtml, esc } from '../../email/templates.js';
import { displayPrefsFor, formatForPerson } from '../../display-prefs.js';
import { asSent, inForce, newest, operatorAccountOf } from '../agreements.js';
import { counterpartyHolds } from '../agreements-access.js';
import { LABELS } from './agreements-render.js';
import { MEASURE_AREAS, type Agreement, type AgreementVersion } from './agreements-schemas.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Lang = 'fi' | 'en';

export type AgreementEvent =
  | 'sent' | 'reminder' | 'counterparty-signed' | 'copy-received' | 'copy-rejected' | 'in-force'
  | 'notice' | 'notice-reminder' | 'objection' | 'breach' | 'ended' | 'deletion-done';

export interface TellExtra {
  pdf?: { data: Buffer; name: string };
  reason?: string;
  days?: number;
  breach?: { title: string; discoveredAt: string; summary: string };
}

export interface Told { counterpartyEmail: boolean; counterpartyBell: boolean; operatorBell: boolean; operatorEmail: boolean }

/** Did the step reach the counterparty? The one answer for a step that counts only when it did. */
export const reached = (told: Told): boolean => told.counterpartyEmail || told.counterpartyBell;

/** How it reached them, for a history line. */
export const howReached = (told: Told): string =>
  [told.counterpartyEmail ? 'by e-mail' : '', told.counterpartyBell ? 'by a notice on their account' : ''].filter(Boolean).join(' and ');

const L = (lang: Lang, fi: string, en: string): string => (lang === 'fi' ? fi : en);
/** A calendar date in a message: written the way the reader asked, else the agreement's language's way. */
type DayFn = (iso: string | undefined, lang: Lang) => string;

interface Words { subject: string; lines: string[] }

/**
 * What one step says to each side, in the agreement's language. `opMissed` is what the operator reads
 * in place of `op` when the counterparty was not reached.
 */
function words(a: Agreement, ev: AgreementEvent, x: TellExtra, day: DayFn): { cp?: Words; op?: Words; opMissed?: Words } {
  const lang = a.language;
  const v = newest(a);
  const opName = v0(a);
  const cp = a.counterparty.name;
  switch (ev) {
    case 'sent': return {
      cp: { subject: L(lang, 'Käsittelysopimus odottaa allekirjoitustanne', 'A data processing agreement waits for your signature'), lines: [
        L(lang, `${opName} käsittelee henkilötietoja puolestanne palvelun tuottamiseksi. Laki vaatii siitä kirjallisen sopimuksen. Sopimus on EU-komission vakiomalli, ja siihen on täytetty palvelunne tiedot.`,
          `${opName} processes personal data on your behalf to provide the service. The law requires a written agreement for that. The agreement is the European Commission's standard model, filled in with your service's details.`),
        L(lang, 'Voitte allekirjoittaa AIMEAT-tilillä, EU:n digitaalisen identiteetin lompakolla, omalla allekirjoituspalvelullanne (esimerkiksi DocuSign) tai paperilla.',
          'You can sign with your AIMEAT account, the EU Digital Identity Wallet, your own signing service (for example DocuSign) or on paper.'),
      ] },
    };
    case 'reminder': return {
      cp: { subject: L(lang, 'Muistutus: käsittelysopimus odottaa allekirjoitusta', 'Reminder: a data processing agreement waits for your signature'), lines: [
        L(lang, `Sopimus lähetettiin ${day(v.sentAt, lang)}, eikä sitä ole vielä allekirjoitettu.`, `The agreement was sent on ${day(v.sentAt, lang)} and is not signed yet.`),
      ] },
      ...(x.days && x.days >= 7 ? { op: { subject: L(lang, `${cp} ei ole allekirjoittanut ${x.days} päivässä`, `${cp} has not signed in ${x.days} days`), lines: [L(lang, 'Voit lähettää henkilökohtaisen viestin tai soittaa.', 'You can send a personal message or call.')] } } : {}),
    };
    case 'counterparty-signed': return {
      cp: { subject: L(lang, 'Allekirjoituksesi on vastaanotettu', 'Your signature has been received'), lines: [L(lang, `Toisen osapuolen allekirjoitus puuttuu vielä: ${opName}. Saatte valmiin sopimuksen tähän osoitteeseen.`, `We are waiting for ${opName}'s signature. You will receive the finished agreement at this address.`)] },
      op: { subject: L(lang, `Sopimus odottaa allekirjoitustasi: ${cp} on allekirjoittanut`, `${cp} signed. Your signature is next.`), lines: [L(lang, 'Sopimus tulee voimaan, kun sinäkin olet allekirjoittanut.', 'The agreement takes effect once you have signed too.')] },
    };
    case 'copy-received': return {
      cp: { subject: L(lang, 'Allekirjoitettu kopio vastaanotettu', 'Signed copy received'), lines: [L(lang, 'Tarkistamme kopion ja ilmoitamme tuloksen tähän osoitteeseen.', 'We are checking it, and you will hear from us at this address.')] },
      op: { subject: L(lang, `Vahvista tai hylkää allekirjoitettu kopio: ${cp}`, `${cp}'s signed copy waits: confirm or reject`), lines: [L(lang, 'Tarkistusraportti on sopimuksen sivulla.', "The check's report is on the agreement's page.")] },
    };
    case 'copy-rejected': return {
      cp: { subject: L(lang, 'Allekirjoitettua kopiota ei voitu hyväksyä', 'The signed copy could not be accepted'), lines: [x.reason ?? '', L(lang, 'Voit allekirjoittaa uudelleen samasta linkistä.', 'You can sign again from the same link.')] },
    };
    // "Attached" is said only when the PDF is: a version from before PDFs were kept, or one whose stored
    // file is not the one that was sent, goes out without it.
    case 'in-force': return {
      cp: { subject: L(lang, 'Käsittelysopimus on voimassa', 'The data processing agreement is in force'), lines: [
        L(lang, `Sopimus on voimassa ${day(inForce(a)?.effectiveFrom, lang)} alkaen.${x.pdf ? ' Allekirjoitettu sopimus on liitteenä.' : ''}`, `The agreement is in force from ${day(inForce(a)?.effectiveFrom, lang)}.${x.pdf ? ' The signed agreement is attached.' : ''}`)] },
      op: { subject: L(lang, `Sopimus on voimassa: ${cp}`, `The agreement with ${cp} is in force`), lines: [x.pdf ? L(lang, 'Valmis sopimus on liitteenä.', 'The finished agreement is attached.') : L(lang, 'Sopimus on sopimuksen sivulla.', "The agreement is on the agreement's page.")] },
    };
    case 'notice': return {
      cp: changesSubprocessors(a)
        ? { subject: L(lang, `Alikäsittelijä muuttuu ${day(v.notice?.objectionUntil, lang)}`, `A sub-processor changes on ${day(v.notice?.objectionUntil, lang)}`), lines: [
          L(lang, `Sopimuksemme mukaan kerromme ${v.options.noticeDays} päivää etukäteen, jos alikäsittelijät muuttuvat. Teidän ei tarvitse tehdä mitään, jos muutos sopii. Jos se ei sovi, voitte vastustaa sitä ${day(v.notice?.objectionUntil, lang)} asti.`,
            `Under our agreement we tell you ${v.options.noticeDays} days in advance when the sub-processors change. You need to do nothing if the change suits you. If it does not, you can object until ${day(v.notice?.objectionUntil, lang)}.`),
          ...changedSubprocessors(a, lang), ...changedMeasures(a, lang),
        ] }
        : { subject: L(lang, `Turvatoimet muuttuvat ${day(v.notice?.objectionUntil, lang)}`, `The security measures change on ${day(v.notice?.objectionUntil, lang)}`), lines: [
          L(lang, `Kerromme ${v.options.noticeDays} päivää etukäteen, että sopimuksen liitteessä III kuvatut turvatoimet muuttuvat. Teidän ei tarvitse tehdä mitään, jos muutos sopii. Jos se ei sovi, voitte vastustaa sitä ${day(v.notice?.objectionUntil, lang)} asti.`,
            `We tell you ${v.options.noticeDays} days in advance that the security measures in Annex III of our agreement change. You need to do nothing if the change suits you. If it does not, you can object until ${day(v.notice?.objectionUntil, lang)}.`),
          ...changedMeasures(a, lang),
        ] },
      op: { subject: L(lang, `Ilmoitus muutoksesta lähetettiin: ${cp}`, `Change notice sent: ${cp}`), lines: [L(lang, `Vastustusaika päättyy ${day(v.notice?.objectionUntil, lang)}.`, `The objection period ends on ${day(v.notice?.objectionUntil, lang)}.`)] },
      opMissed: { subject: L(lang, `Ilmoitus muutoksesta ei mennyt perille: ${cp}`, `The change notice did not reach ${cp}`), lines: [L(lang, 'Muutos ei tule voimaan, ennen kuin ilmoitus on perillä. Korjaa sähköpostiosoite ja lähetä ilmoitus uudelleen.', 'The change does not take effect until the notice is delivered. Correct the e-mail address and send the notice again.')] },
    };
    case 'notice-reminder': return {
      cp: { subject: changesSubprocessors(a)
        ? L(lang, `Muistutus: alikäsittelijä muuttuu ${day(v.notice?.objectionUntil, lang)}`, `Reminder: a sub-processor changes on ${day(v.notice?.objectionUntil, lang)}`)
        : L(lang, `Muistutus: turvatoimet muuttuvat ${day(v.notice?.objectionUntil, lang)}`, `Reminder: the security measures change on ${day(v.notice?.objectionUntil, lang)}`),
      lines: [...changedSubprocessors(a, lang), ...changedMeasures(a, lang)] },
    };
    case 'objection': return {
      op: { subject: L(lang, `${cp} vastustaa alikäsittelijän muutosta`, `${cp} objects to the sub-processor change`), lines: [x.reason ?? '', L(lang, 'Muutos ei tule voimaan tälle asiakkaalle, ennen kuin asia on ratkaistu.', 'The change does not take effect for this customer until it is settled.')] },
    };
    case 'breach': return {
      cp: { subject: L(lang, 'Tietoturvaloukkaus, joka koskee tietojanne', 'A personal data breach that concerns your data'), lines: [
        x.breach?.title ?? '', L(lang, `Havaittu: ${day(x.breach?.discoveredAt, lang)}.`, `Discovered: ${day(x.breach?.discoveredAt, lang)}.`), x.breach?.summary ?? '',
        L(lang, 'Kuitatkaa tämä viesti. Teidän 72 tunnin määräaikanne ilmoittaa loukkauksesta valvontaviranomaiselle alkaa.', 'Please acknowledge this message: your 72-hour deadline towards the supervisory authority starts.'),
      ] },
      op: { subject: L(lang, `Ilmoitus tietoturvaloukkauksesta lähetettiin: ${cp}`, `Breach notice sent: ${cp}`), lines: [x.breach?.title ?? ''] },
      opMissed: { subject: L(lang, `Ilmoitus tietoturvaloukkauksesta ei mennyt perille: ${cp}`, `The breach notice did not reach ${cp}`), lines: [L(lang, 'Kerro loukkauksesta muulla tavalla tai korjaa sähköpostiosoite ja lähetä ilmoitus uudelleen.', 'Tell them another way, or correct the e-mail address and send the notice again.')] },
    };
    case 'ended': return {
      cp: { subject: L(lang, 'Käsittelysopimus päättyi', 'The data processing agreement ended'), lines: [
        L(lang, `Sopimus päättyi ${day(a.endedAt, lang)}. Tiedot ${a.deletion?.choice === 'return' ? 'palautetaan' : 'poistetaan'} viimeistään ${day(a.deletion?.dueAt, lang)}, ja saatte siitä vahvistuksen.`,
          `The agreement ended on ${day(a.endedAt, lang)}. The data will be ${a.deletion?.choice === 'return' ? 'returned' : 'deleted'} by ${day(a.deletion?.dueAt, lang)}, and you will receive a confirmation.`),
      ] },
      op: { subject: L(lang, `Sopimus päättyi: ${cp}. Poista tiedot ${day(a.deletion?.dueAt, lang)} mennessä.`, `The agreement with ${cp} ended: delete the data by ${day(a.deletion?.dueAt, lang)}`), lines: [] },
    };
    case 'deletion-done': return {
      cp: { subject: L(lang, 'Vahvistus: tiedot on poistettu', 'Confirmation: the data has been deleted'), lines: [
        L(lang, `${opName} vahvistaa, että sopimuksen ${a.id} perusteella käsitellyt henkilötiedot on ${a.deletion?.choice === 'return' ? 'palautettu ja kopiot poistettu' : 'poistettu'} ${day(a.deletion?.doneAt, lang)}.`,
          `${opName} certifies that the personal data processed under agreement ${a.id} was ${a.deletion?.choice === 'return' ? 'returned and its copies deleted' : 'deleted'} on ${day(a.deletion?.doneAt, lang)}.`),
        a.deletion?.note ?? '',
      ] },
    };
  }
}

/** What changed in Annex IV against the version in force, as lines a reader understands. */
function changedSubprocessors(a: Agreement, lang: Lang): string[] {
  const now = newest(a).annexes.IV.subprocessors;
  const before = new Set((inForce(a)?.annexes.IV.subprocessors ?? []).map(s => s.name));
  const after = new Set(now.map(s => s.name));
  const added = now.filter(s => !before.has(s.name)).map(s => `${s.name}${s.country ? ` (${s.country})` : ''}: ${s.description}`);
  const removed = [...before].filter(n => !after.has(n));
  return [
    ...added.map(s => L(lang, `Uusi: ${s}`, `New: ${s}`)),
    ...removed.map(n => L(lang, `Poistuu: ${n}`, `Removed: ${n}`)),
  ];
}

/** Whether an announced version adds or drops a sub-processor, or changes what one does. */
const changesSubprocessors = (a: Agreement): boolean =>
  subprocessorLines(newest(a)) !== subprocessorLines(inForce(a)) || !changedMeasures(a, 'en').length;

const subprocessorLines = (v: AgreementVersion | null): string =>
  (v?.annexes.IV.subprocessors ?? []).map(s => [s.name, s.country, s.address, s.contact, s.description].join('|')).sort().join('\n');

/** The areas of Annex III whose text the announced version changes, by the template's own names. */
function changedMeasures(a: Agreement, lang: Lang): string[] {
  const textOf = (v: AgreementVersion | null, area: string) => (v?.annexes.III.measures ?? []).filter(m => m.area === area).map(m => m.text.trim()).filter(Boolean).join(' ');
  const [now, before] = [newest(a), inForce(a)];
  const names = MEASURE_AREAS.flatMap((area, i) => (textOf(now, area) === textOf(before, area) ? [] : [LABELS[lang].areas[i]!]));
  if ((before?.annexes.III.assistance ?? '').trim() !== now.annexes.III.assistance.trim()) names.push(LABELS[lang].assistanceHeading);
  return names.map(n => L(lang, `Turvatoimi muuttuu: ${n}`, `Security measure changed: ${n}`));
}

/**
 * Where the counterparty's mail goes, as a mail-gate.ts intent, or null. The `contactEmail` the
 * operator wrote on the agreement first; else the counterparty account's address when it proved it
 * (owner-mail-address.ts): any principal of that account holding memory:write-reserved may set the
 * address, and a new one arrives unverified. Without either the step goes to the bell, and the
 * operator's answer says what went out (`told.counterpartyEmail`).
 */
async function counterpartyMail(storage: Storage, a: Agreement): Promise<MailIntent | null> {
  // Present but empty sends nothing, as the `??` this replaced did.
  if (a.counterparty.contactEmail != null) return a.counterparty.contactEmail ? { kind: 'operator', to: a.counterparty.contactEmail, why: OPERATOR_CONTACT } : null;
  if (!a.counterparty.account) return null;
  const account = await storage.getGHII(a.counterparty.account);
  return provenOwnerAddress(account) ? { kind: 'owner', account } : null;
}

/** Why the counterparty contact address may be mailed without an account count. */
const OPERATOR_CONTACT = 'The operator wrote the counterparty contact on the agreement; only the operator makes and moves an agreement.';

function html(lang: Lang, subject: string, lines: string[], link: string | null, linkText: string, a: Agreement): { html: string; text: string } {
  const body = lines.filter(Boolean).map(l => `<p>${esc(l)}</p>`).join('\n')
    + (link ? `\n<p><a class="btn" href="${esc(link)}">${esc(linkText)}</a></p>` : '')
    + `\n<p class="url-fallback">${esc(`${a.id} · ${L(lang, 'versio', 'version')} ${newest(a).n}`)}</p>`;
  const text = [...lines.filter(Boolean), ...(link ? [`${linkText}: ${link}`] : []), `${a.id} v${newest(a).n}`].join('\n\n');
  return { html: wrapHtml(esc(subject), body, lang), text };
}

/** The mail of one side: with the agreement's PDF attached when the step carries one. */
function mailOf(subject: string, m: { html: string; text: string }, x: TellExtra): MailMessage {
  return x.pdf
    ? { form: 'attachments', subject, html: m.html, text: m.text, attachments: [{ filename: x.pdf.name, content: x.pdf.data, contentType: 'application/pdf' }] }
    : { form: 'html', subject, html: m.html, text: m.text };
}

/** The steps that concern the agreement in force, whatever a draft beside it says. */
const OF_THE_AGREEMENT = new Set<AgreementEvent>(['breach', 'ended', 'deletion-done']);

/** Tell both sides what this step means for them. Never throws: a notice failing must not undo the step. */
export async function tellAgreement(deps: Deps, a: Agreement, ev: AgreementEvent, x: TellExtra = {}): Promise<Told> {
  const told: Told = { counterpartyEmail: false, counterpartyBell: false, operatorBell: false, operatorEmail: false };
  try {
    const sent = asSent(a);
    if (OF_THE_AGREEMENT.has(ev)) a = sent ?? a;
    const lang = a.language;
    // A name somebody else holds by now is not the counterparty's account (counterpartyHolds).
    if (a.counterparty.account && !await counterpartyHolds(deps.storage, a)) a = { ...a, counterparty: { ...a.counterparty, account: undefined } };
    // The counterparty's own date format when it has an account and said one; else the agreement language's.
    const own = a.counterparty.account ? await displayPrefsFor(deps.storage, a.counterparty.account) : null;
    const prefs = { locale: null, timezone: own?.timezone ?? null, region: own?.region ?? (lang === 'fi' ? 'fi-FI' : 'en-GB') };
    const day: DayFn = iso => (iso ? formatForPerson(prefs, iso, { dateStyle: 'long' }) : '');
    const w = words(a, ev, x, day);
    // An agreement the counterparty never got has no end to tell them of. A breach is told: the operator says so.
    if (!sent && ev !== 'breach') w.cp = undefined;
    const base = deps.config.baseUrl.replace(/\/$/, '');
    const cpLink = a.counterparty.account ? `/v1/profile?tab=agreements#agreements/${a.id}` : null;
    const opLink = `/v1/admin?tab=compliance#agreements/${a.id}`;
    const email = nodeContext().email;
    const made = operatorAccountOf(a);
    const operatorAccount = made && made.includes('@') && !made.includes('#') ? made : null;

    if (w.cp) {
      const to = await counterpartyMail(deps.storage, a);
      if (to && email?.enabled) {
        const m = html(lang, w.cp.subject, w.cp.lines, cpLink ? `${base}${cpLink}` : null, L(lang, 'Avaa sopimus', 'Open the agreement'), a);
        told.counterpartyEmail = await sendMail(email, to, mailOf(w.cp.subject, m, x)) === 'sent';
      }
      if (a.counterparty.account && ev !== 'reminder' && ev !== 'notice-reminder' && ev !== 'counterparty-signed' && ev !== 'copy-received' && ev !== 'deletion-done') {
        const r = await notify(deps.storage, a.counterparty.account, {
          type: `agreement_${ev.replace(/-/g, '_')}`, wordsBy: null, title: w.cp.subject, body: w.cp.lines.filter(Boolean)[0] ?? '', link: cpLink ?? undefined,
          i18n: { key: `agreement_${ev.replace(/-/g, '_')}_cp`, vars: { operator: v0(a), agreement: a.id } },
        });
        told.counterpartyBell = r.stored;
      }
    }
    const missed = !!w.opMissed && !reached(told);
    if (missed) w.op = w.opMissed;
    if (w.op) {
      if (operatorAccount) {
        const r = await notify(deps.storage, operatorAccount, {
          type: `agreement_${ev.replace(/-/g, '_')}`, wordsBy: null, title: w.op.subject, body: w.op.lines.filter(Boolean)[0] ?? '', link: opLink,
          i18n: { key: `agreement_${ev.replace(/-/g, '_')}${missed ? '_missed' : ''}_op`, vars: { counterparty: a.counterparty.name, agreement: a.id } },
        });
        told.operatorBell = r.stored;
      }
      const opEmail = deps.config.operator?.email;
      if (opEmail && email?.enabled && (ev === 'counterparty-signed' || ev === 'in-force' || ev === 'objection')) {
        const m = html(lang, w.op.subject, w.op.lines, `${base}${opLink}`, L(lang, 'Avaa sopimus', 'Open the agreement'), a);
        told.operatorEmail = await sendMail(email, { kind: 'operator', to: opEmail, why: 'The operator\'s own address (operator.email).' }, mailOf(w.op.subject, m, x)) === 'sent';
      }
    }
  } catch (err) {
    logger.warn('agreements: a notice could not be sent', { agreement: a.id, event: ev, error: String(err) });
  }
  return told;
}

/** The operator's name as the counterparty reads it. */
function v0(a: Agreement): string {
  const v = newest(a);
  return a.ourRole === 'processor' ? v.annexes.I.processor.name : v.annexes.I.controller.name;
}
