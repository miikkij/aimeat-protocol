/**
 * @file src/services/app/member-notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the app member roster says to people, in the recipient's language: the bell
 *   notifications of an approval, a removal, an ask, a role change and a decline, and the email that
 *   invites an address with no account here.
 *
 *   LANGUAGE. The recipient's own profile language (displayPrefsFor, services/display-prefs.ts),
 *   the same field the node's other emails and notification sweeps read, cut to en, fi or es; any
 *   other or none is English. A date is written the way the recipient writes dates (formatForPerson).
 *   The invitation email has no recipient account to read, so its language is the inviter's, or the
 *   one the inviter named (inviteEmailLocale, services/invitations.ts).
 *
 *   The text is written here rather than as `notiftext.*` locale keys, so the push that leaves the
 *   node with the notification carries the same language as the bell.
 * @structure NoticeLang · noticeLang · MemberNoticeKind · memberNoticeText · memberActionLabel ·
 *   sendMemberNotice · appMemberInviteEmail
 * @usage await sendMemberNotice(storage, 'bob@node', 'approved', { app: 'club', by: 'alice', role: 'member' }, { link });
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.3.0 — 2026-12-22 — Two kinds: `paid_invitation` (somebody paid for another role than the one the person holds) and
 *     `test_ended` (a membership bought with a test payment ends when the app takes real payments).
 *   v1.2.1 — 2026-12-23 — The approved wording.
 *   v1.2.0 — 2026-11-27 — Two kinds: `purchased` (a bought membership, paid until {date}) and `refunded` (a refund ended it).
 *   v1.1.0 — 2026-10-01 — The invitation email's button accepts the invitation through its sign-up
 *     link, and the text says what happens there (en, fi, es).
 *   v1.0.0 — 2026-10-01 — Initial (IAM round 2, B4): the roster's notifications in en, fi and es,
 *     and the app invitation email (A2).
 */
import type { Storage } from '../../storage/interface.js';
import { displayPrefsFor, formatForPerson } from '../display-prefs.js';
import { notify, type NotifAction } from '../notify.js';
import { wrapHtml, esc } from '../email/templates.js';
import { logger } from '../../utils/logger.js';

export type NoticeLang = 'en' | 'fi' | 'es';

/** The language for a stored locale tag: en, fi or es, English for anything else. */
export function noticeLang(locale: string | null | undefined): NoticeLang {
  const tag = String(locale ?? '').slice(0, 2).toLowerCase();
  return tag === 'fi' || tag === 'es' ? tag : 'en';
}

export type MemberNoticeKind = 'approved' | 'revoked' | 'request' | 'role_changed' | 'declined' | 'purchased' | 'refunded' | 'test_ended' | 'paid_invitation';

/** The notification type each kind is stored under. */
const TYPE: Record<MemberNoticeKind, string> = {
  approved: 'app_member_approved',
  revoked: 'app_member_revoked',
  request: 'app_member_request',
  role_changed: 'app_member_role_changed',
  declined: 'app_member_declined',
  purchased: 'app_member_purchased',
  refunded: 'app_member_refunded',
  test_ended: 'app_member_test_ended',
  paid_invitation: 'app_member_paid_invitation',
};

type Text = { title: string; body: string };
const NOTICES: Record<NoticeLang, Record<MemberNoticeKind, Text> & { noNote: string; approveAs: string; decline: string }> = {
  en: {
    approved: { title: 'You were approved for {app}', body: '{by} approved you as {role}.' },
    revoked: { title: 'Your access to {app} ended', body: '{by} removed you from the member list.' },
    request: { title: '{who} asked for access to {app}', body: '{note}' },
    role_changed: { title: 'Your role in {app} is now {role}', body: '{by} changed your role. It was {from}.' },
    declined: { title: 'Your request to join {app} was declined', body: 'You can ask again from {date}.' },
    purchased: { title: 'You are a member of {app}', body: 'Your membership as {role} is paid until {date}.' },
    refunded: { title: 'Your membership of {app} ended', body: 'The payment was refunded, so the membership as {role} ended.' },
    test_ended: { title: 'Your membership of {app} ended', body: 'The membership as {role} was bought with a test payment, and {app} takes real payments now. You can buy it again.' },
    paid_invitation: { title: 'A membership as {role} in {app} waits for you', body: 'Somebody paid for it with your email address until {date}. Your role is {from} now and does not change by itself. Open the invitation if you want to change to {role}.' },
    noNote: 'No message.',
    approveAs: 'Approve as {role}',
    decline: 'Decline',
  },
  fi: {
    approved: { title: 'Sinut hyväksyttiin sovellukseen {app}', body: '{by} hyväksyi sinut rooliin {role}.' },
    revoked: { title: 'Pääsysi sovellukseen {app} päättyi', body: '{by} poisti sinut jäsenten listalta.' },
    request: { title: '{who} pyytää pääsyä sovellukseen {app}', body: '{note}' },
    role_changed: { title: 'Roolisi sovelluksessa {app} on nyt {role}', body: '{by} vaihtoi roolisi. Aiempi rooli oli {from}.' },
    declined: { title: 'Pyyntösi liittyä sovellukseen {app} hylättiin', body: 'Voit pyytää uudelleen {date} alkaen.' },
    purchased: { title: 'Olet sovelluksen {app} jäsen', body: 'Jäsenyytesi roolissa {role} on maksettu {date} asti.' },
    refunded: { title: 'Jäsenyytesi sovelluksessa {app} päättyi', body: 'Maksu palautettiin, joten jäsenyytesi roolissa {role} päättyi.' },
    test_ended: { title: 'Jäsenyytesi sovelluksessa {app} päättyi', body: 'Jäsenyys roolissa {role} ostettiin testimaksulla, ja {app} ottaa nyt vastaan oikeita maksuja. Voit ostaa jäsenyyden uudelleen.' },
    paid_invitation: { title: 'Sovelluksessa {app} odottaa jäsenyys roolissa {role}', body: 'Joku maksoi sen sähköpostiosoitteellesi {date} asti. Roolisi on nyt {from}, eikä se vaihdu itsestään. Avaa kutsu, jos haluat vaihtaa rooliin {role}.' },
    noNote: 'Ei viestiä.',
    approveAs: 'Hyväksy rooliin {role}',
    decline: 'Hylkää',
  },
  es: {
    approved: { title: 'Te aprobaron en {app}', body: '{by} te aprobó con el rol {role}.' },
    revoked: { title: 'Tu acceso a {app} terminó', body: '{by} te quitó de la lista de miembros.' },
    request: { title: '{who} pidió acceso a {app}', body: '{note}' },
    role_changed: { title: 'Tu rol en {app} ahora es {role}', body: '{by} cambió tu rol. Antes era {from}.' },
    declined: { title: 'Tu solicitud para unirte a {app} fue rechazada', body: 'Puedes volver a pedirlo a partir del {date}.' },
    purchased: { title: 'Eres miembro de {app}', body: 'Tu membresía con el rol {role} está pagada hasta el {date}.' },
    refunded: { title: 'Tu membresía de {app} terminó', body: 'Se devolvió el pago, así que terminó la membresía con el rol {role}.' },
    test_ended: { title: 'Tu membresía de {app} terminó', body: 'La membresía con el rol {role} se compró con un pago de prueba, y ahora {app} recibe pagos reales. Puedes comprarla de nuevo.' },
    paid_invitation: { title: 'Te espera una membresía con el rol {role} en {app}', body: 'Alguien la pagó con tu dirección de correo hasta el {date}. Ahora tu rol es {from} y no cambia por sí solo. Abre la invitación si quieres pasar al rol {role}.' },
    noNote: 'Sin mensaje.',
    approveAs: 'Aprobar como {role}',
    decline: 'Rechazar',
  },
};

/** Put each `{name}` of `template` in place from `vars`; a missing one becomes an empty string. */
function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? '');
}

/**
 * The title and body of one notice in one language. `vars`: app (the app's file name without
 * .html), by (who acted), role, from (the earlier role), who (the asker), note (the asker's note;
 * an empty one says no message was left), date (already written for the reader).
 */
export function memberNoticeText(kind: MemberNoticeKind, lang: NoticeLang, vars: Record<string, string>): Text {
  const table = NOTICES[lang];
  const v = kind === 'request' && !vars.note ? { ...vars, note: table.noNote } : vars;
  return { title: fill(table[kind].title, v), body: fill(table[kind].body, v) };
}

/** The label of the request notification's Approve or Decline button. */
export function memberActionLabel(action: 'approveAs' | 'decline', lang: NoticeLang, vars: Record<string, string> = {}): string {
  return fill(NOTICES[lang][action], vars);
}

/**
 * Notify one person about the roster, in their language. Never throws: the roster change it reports
 * stands whether or not the notification could be written.
 *
 * @param recipient the person's identity (`bob@node`); an identity of another node reads as English
 * @param dates names in `vars` that hold an ISO time, written the way the recipient writes dates
 * @param wordsBy the account whose own words are in `vars`, such as the note of a request (notify.ts)
 * @param actions the buttons, built for the recipient's language by the caller through `lang`
 */
export async function sendMemberNotice(
  storage: Storage, recipient: string, kind: MemberNoticeKind, vars: Record<string, string>,
  extra: { link?: string; dates?: string[]; wordsBy?: string; actions?: (lang: NoticeLang) => NotifAction[] } = {},
): Promise<void> {
  try {
    const prefs = await displayPrefsFor(storage, recipient);
    const lang = noticeLang(prefs.locale);
    const v = { ...vars };
    for (const name of extra.dates ?? []) if (v[name]) v[name] = formatForPerson(prefs, v[name], { dateStyle: 'medium' });
    const text = memberNoticeText(kind, lang, v);
    await notify(storage, recipient, {
      type: TYPE[kind], title: text.title, body: text.body,
      ...(extra.link ? { link: extra.link } : {}),
      ...(extra.wordsBy ? { wordsBy: extra.wordsBy } : {}),
      ...(extra.actions ? { actions: extra.actions(lang) } : {}),
    });
  } catch (err) {
    logger.warn('app-members: a roster notification failed, the change stands', { kind, error: String(err) });
  }
}

const INVITE_EMAIL: Record<NoticeLang, Record<'subject' | 'heading' | 'sentence' | 'howTo' | 'howToLink' | 'button' | 'buttonAccept' | 'expiry' | 'ignore', string>> = {
  en: {
    subject: '{inviter} invites you to {app}',
    heading: 'You are invited',
    sentence: '{inviter} invites you to use {app} as {role}.',
    howTo: 'Create an account with this email address, or add the address to your account and confirm it. Then you are a member of {app} right away.',
    howToLink: 'Open the invitation and choose a username and a password. Your account uses this email address, and you are a member of {app} at once. If you already have an account with this address, sign in first and then open the invitation.',
    button: 'Open the app',
    buttonAccept: 'Accept the invitation',
    expiry: 'The invitation is valid until {date}.',
    ignore: 'If you did not expect this email, you can ignore it.',
  },
  fi: {
    subject: '{inviter} kutsuu sinut sovellukseen {app}',
    heading: 'Sinut on kutsuttu',
    sentence: '{inviter} kutsuu sinut käyttämään sovellusta {app} roolissa {role}.',
    howTo: 'Luo tili tällä sähköpostiosoitteella tai lisää osoite tiliisi ja vahvista se. Sen jälkeen olet heti sovelluksen {app} jäsen.',
    howToLink: 'Avaa kutsu ja valitse käyttäjätunnus ja salasana. Tilisi käyttää tätä sähköpostiosoitetta, ja olet heti sovelluksen {app} jäsen. Jos sinulla on jo tili tällä osoitteella, kirjaudu ensin sisään ja avaa sitten kutsu.',
    button: 'Avaa sovellus',
    buttonAccept: 'Hyväksy kutsu',
    expiry: 'Kutsu on voimassa {date} asti.',
    ignore: 'Jos et odottanut tätä viestiä, voit jättää sen huomiotta.',
  },
  es: {
    subject: '{inviter} te invita a {app}',
    heading: 'Tienes una invitación',
    sentence: '{inviter} te invita a usar {app} con el rol {role}.',
    howTo: 'Crea una cuenta con esta dirección de correo, o agrega la dirección a tu cuenta y confírmala. Así serás miembro de {app} de inmediato.',
    howToLink: 'Abre la invitación y elige un nombre de usuario y una contraseña. Tu cuenta usa esta dirección de correo y quedas como miembro de {app} de inmediato. Si ya tienes una cuenta con esta dirección, inicia sesión primero y luego abre la invitación.',
    button: 'Abrir la aplicación',
    buttonAccept: 'Aceptar la invitación',
    expiry: 'La invitación es válida hasta el {date}.',
    ignore: 'Si no esperabas este correo, puedes ignorarlo.',
  },
};

/**
 * The email that invites an address with no account here to an app. Says who invites, to which app
 * and as what, and how the invitation is taken up. With `acceptUrl` (the sign-up link,
 * services/app/invite-link.ts) the button accepts the invitation; without it the button opens the
 * app and the text asks for an account with this address, confirmed. `date` is the expiry as the
 * reader should see it.
 */
export function appMemberInviteEmail(
  lang: NoticeLang, args: { inviter: string; app: string; role: string; appUrl: string; acceptUrl?: string | null; date: string },
): { subject: string; html: string; text: string } {
  const s = INVITE_EMAIL[lang];
  const plain = { inviter: args.inviter, app: args.app, role: args.role, date: args.date };
  const safe = { inviter: `<strong>${esc(args.inviter)}</strong>`, app: esc(args.app), role: esc(args.role), date: esc(args.date) };
  const link = args.acceptUrl || args.appUrl;
  const howTo = args.acceptUrl ? s.howToLink : s.howTo;
  const html = wrapHtml(s.heading, `
    <p>${fill(s.sentence, safe)}</p>
    <p>${fill(howTo, safe)}</p>
    <p style="text-align: center;">
      <a href="${esc(link)}" class="btn">${args.acceptUrl ? s.buttonAccept : s.button}</a>
    </p>
    <p class="url-fallback">${esc(link)}</p>
    <p style="font-size: 13px; color: #999;">${fill(s.expiry, safe)}</p>
    <p style="color: #999; font-size: 13px;">${s.ignore}</p>
  `, lang);
  const text = [
    s.heading, '',
    fill(s.sentence, plain), '',
    fill(howTo, plain), '',
    link, '',
    fill(s.expiry, plain), '',
    s.ignore,
  ].join('\n');
  return { subject: fill(s.subject, plain), html, text };
}
