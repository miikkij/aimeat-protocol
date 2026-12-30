/**
 * @file src/services/email/templates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Clean, minimal HTML email templates with AIMEAT branding. Supports 'en' (default),
 *   'fi' and 'es' locales. Templates: verification code, magic link, notification, organism
 *   invitation, contact invitation, node registration invitation, provisioned-code access key,
 *   first-login credentials, and the outbound door's generic layout.
 * @structure i18n string table + wrapHtml() layout + per-template builder functions.
 * @usage import { inviteEmailHtml, inviteEmailSubject } from './templates.js';
 * @version-history
 *   2026-12-30 — The plain-text part of the operator's group mail is the body's text, without its HTML tags.
 *   2026-12-26 — A `$` in an organisation's or an inviter's name is written as it is, never as a pattern.
 *   2026-12-23 — The approved wording in en, fi and es; the code and sign-in subjects are in the string table.
 *   2026-12-21 — The key mail calls its code an invitation code (kutsukoodi, código de invitación), the
 *     word the sign-in window uses; Finnish "pääsyavain" is a passkey. A code too short to sign in alone
 *     brings the username and one line saying to sign in with both (keyUsernameLabel, keyUsernameNote).
 *   2026-12-14 — An invitation has one first action: its button comes right after what the invitation
 *     is, before the inviter's message, and a message carrying a link gets a line saying the invitation
 *     goes first (inviteMessageLinkNote, en/fi/es). The plain text names the button's words beside the address.
 *   2026-12-11 — Every link address in a template is HTML-escaped, the button's and the fallback line's:
 *     the key email's landing address came from the key's maker as written, and a quote in it broke
 *     out of the attribute (unit review 2026-12-10, F-e078e63c11).
 *   2026-12-05 — The Finnish invitation names the two workspace roles "lukija" and "kirjoittaja", the words the pages and the term table use.
 *   2026-11-16 — emailLang reads the locale only when it is a string: a query value can arrive as an
 *     array, and an array's slice is not a language tag (CodeQL type confusion).
 *   2026-11-15 — The login-details email opens with "Your access code worked", in en, fi and es, not an opened door.
 *   2026-11-15 — The key template's footer says who sent it ("Sent by AIMEAT"), in place of "the AIMEAT
 *     machine room", in en, fi and es.
 *   2026-11-14 —An organism invitation says the person brings the AI they already use, and that the
 *     page after joining shows the one step for it (inviteAiLine, en/fi/es).
 *   2026-11-01 — textNotificationEmailHtml(): a `[Label](https://…)` line is a button and a bare https line a link
 *     (email-text-links.ts); the rest of the body stays escaped text.
 *   2026-10-27 — operator.email_footer: the operator's own line replaces "Sent by AIMEAT Protocol" and the profile
 *     note in every template, HTML and text (setNodeEmailFooter, wired by email.ts to the live config).
 *   2026-10-25 — textNotificationEmailHtml(): the notification template for text from anyone but the operator, escaped, with line breaks kept (secaudit2026oct22).
 *   2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   2026-09-30 — Export emailTemplateLang, so the organism invitation can answer which language its
 *     email went out in.
 *   2026-09-28 — The invitation email names each workspace by its name, not its id.
 *   v1.6.0 — 2026-09-08 — Remove matchSuggestionEmailHtml, the MatchSuggestion type, the six `match*`
 *     strings in all three languages and the five `.match-*` CSS rules. Nothing in src/ has ever
 *     called it: the only caller was EmailService.sendMatchSuggestion(), which no route, service or
 *     job reached either, so the whole path was dead weight that read as a feature.
 *   v1.5.0 — 2026-08-30 — Add contactInviteEmail: a person inviting a person to join this AIMEAT,
 *     no organism behind it (the Contacts page's invitation), in the organism invitation's layout.
 *   v1.0.0 — 2026-04-10 — Initial (verification, magic link, notification, match).
 *   v1.1.0 — 2026-07-04 — Add inviteEmailHtml/inviteEmailSubject + esc() for user-controlled fields.
 *   v1.2.0 — 2026-07-05 — Add keyInviteEmailHtml/keyInviteEmailSubject (provisioned-code access keys).
 *   v1.2.1 — 2026-07-05 — wrapHtml takes optional brand/footer; key-invite email shows the AIME♥AT
 *     wordmark + a "Sent from the AIMEAT machine room" footer (scoped to that template only).
 *   v1.4.0 — 2026-08-06 — Add outboundEmailHtml: the outbound door's generic layout (caller supplies
 *     pre-escaped body HTML + the plain-text twin; brand may name the sending business).
 *   v1.3.0 — 2026-07-07 — Add keyCredentialsEmailHtml/keyCredentialsEmailSubject: durable login
 *     (username + freshly issued password) emailed on a provisioned-code account's first sign-in (TARGET-011).
 */
import { escapeHtml as esc } from '../../utils/html-escape.js';
import { htmlBodyPlain, linkedTextHtml, linkedTextPlain } from './internal/text-links.js';

// ── i18n strings ─────────────────────────────────────────

const i18n: Record<string, Record<string, string>> = {
  en: {
    regInviteSubject: 'Someone asked us to set up an AIMEAT account for this address',
    regInviteHeading: 'An AI asked for an AIMEAT account for you',
    regInviteLead: 'An AI assistant asked AIMEAT to create an account for this email address. No account exists yet, and none will unless you press the button below.',
    regInviteWhoHeading: 'Source of the request',
    regInviteClaimNote: 'The AI told us these about itself. We have no way to check them, so treat them as what it said rather than as fact:',
    regInviteObservedNote: 'These we saw ourselves:',
    regInviteFieldModel: 'Model',
    regInviteFieldVendor: 'Made by',
    regInviteFieldClient: 'App',
    regInviteFieldIp: 'IP address',
    regInviteFieldAgent: 'Browser / client',
    regInviteFieldAt: 'Time',
    regInviteUnstated: 'not stated',
    regInviteButton: 'Continue and pick a username',
    regInviteNoCode: 'There is no code to type. This link is the proof that the address is yours.',
    regInviteFallback: 'If the button does not work, open this address:',
    regInviteExpiry: 'The link works until',
    regInviteIgnore: 'If you did not ask for this, do nothing. No account is created, and this address is not stored beyond the expiry above.',
    regInviteReport: 'You can report misuse here:',
    verificationSubject: 'Your AIMEAT verification code',
    verificationHeading: 'Email Verification',
    verificationBody: 'Use the following code to verify your email address:',
    verificationExpiry: 'This code expires in 15 minutes.',
    verificationIgnore: 'If you did not request this, you can safely ignore this email.',
    magicLinkSubject: 'Your AIMEAT sign-in link',
    magicLinkHeading: 'Sign In to AIMEAT',
    magicLinkBody: 'Click the button below to sign in to your account:',
    magicLinkButton: 'Sign In',
    magicLinkExpiry: 'This link expires in 15 minutes.',
    magicLinkIgnore: 'If you did not request this, you can safely ignore this email.',
    magicLinkFallback: 'Or copy and paste this address into your browser:',
    notificationHeading: 'AIMEAT Notification',
    inviteSubject: "You're invited to join {org} on AIMEAT",
    inviteHeading: "You're invited to AIMEAT",
    inviteSentence: '{inviter} invited you to join {org} on AIMEAT.',
    inviteNewAccount: "You don't need an account yet. When you accept the invitation, you can make an account and join in one step.",
    inviteAiLine: 'You can use the AI you already have, such as Claude, ChatGPT, Copilot or Gemini. After you join, the page shows how to connect your AI. Your AI then reads the same material as the other members.',
    inviteWorkspacesLabel: "You'll get access to:",
    inviteButton: 'Accept invitation',
    inviteExpiryPrefix: 'This invitation expires on',
    inviteFallback: 'Or copy and paste this address into your browser:',
    inviteIgnore: "If you weren't expecting this invitation, you can safely ignore this email.",
    inviteMessageLabel: 'Personal message:',
    inviteMessageLinkNote: 'Accept the invitation first. A link in the message works for you once you have joined.',
    contactInviteSubject: '{inviter} invited you to AIMEAT',
    contactInviteSentence: '{inviter} would like you to join them on AIMEAT. With an account you can message each other and work in the same shared places and workspaces.',
    keySubject: 'Your invitation code to {org} on AIMEAT',
    keyHeading: "You've received an invitation code",
    keyCodeLabel: 'Your invitation code:',
    keyUsernameLabel: 'Your username:',
    keyUsernameNote: 'Sign in with this username and the invitation code.',
    keyInstructions: 'The code is your password. Keep it to yourself.',
    keyButton: 'Sign in',
    keyExpiryPrefix: 'This code expires on',
    keyFallback: 'Or copy and paste this address into your browser:',
    keyIgnore: "If you weren't expecting this code, you can safely ignore this email.",
    keyFooter: 'Sent by AIMEAT',
    credSubject: 'Your login to {org} on AIMEAT',
    credHeading: 'Your sign-in details',
    credIntro: 'Your invitation code worked. These are your permanent sign-in details for AIMEAT. Use them to sign in again on any device and to open the linked apps in read-only mode.',
    credUserLabel: 'Username',
    credPwLabel: 'Password',
    credInstructions: 'Sign in with these at the address below:',
    credButton: 'Sign in',
    credNote: 'Keep these to yourself. You can change your password later in your profile settings.',
    credIgnore: "If you did not use an invitation code, you can safely ignore this email.",
    roleViewer: 'viewer',
    roleContributor: 'contributor',
    footer: 'Sent by AIMEAT',
    footerUnsubscribe: 'You can change your notification settings on the Notifications page in AIMEAT.',
  },
  fi: {
    regInviteSubject: 'Joku pyysi luomaan AIMEAT-tilin tälle sähköpostiosoitteelle',
    regInviteHeading: 'Tekoäly pyysi sinulle AIMEAT-tiliä',
    regInviteLead: 'Tekoälyavustaja pyysi AIMEATia luomaan tilin tälle sähköpostiosoitteelle. Tiliä ei ole vielä olemassa, eikä sitä luoda, ellet paina alla olevaa painiketta.',
    regInviteWhoHeading: 'Pyynnön lähde',
    regInviteClaimNote: 'Nämä tekoäly kertoi itsestään. Emme voi tarkistaa niitä, joten ne ovat sen oma väite eivätkä tosiasia:',
    regInviteObservedNote: 'Nämä näimme itse:',
    regInviteFieldModel: 'Malli',
    regInviteFieldVendor: 'Tekijä',
    regInviteFieldClient: 'Sovellus',
    regInviteFieldIp: 'IP-osoite',
    regInviteFieldAgent: 'Selain tai asiakasohjelma',
    regInviteFieldAt: 'Aika',
    regInviteUnstated: 'ei ilmoitettu',
    regInviteButton: 'Jatka ja valitse käyttäjätunnus',
    regInviteNoCode: 'Koodia ei tarvitse näppäillä. Tämä linkki on todiste siitä, että osoite on sinun.',
    regInviteFallback: 'Jos painike ei toimi, avaa tämä osoite:',
    regInviteExpiry: 'Linkin voimassaolo päättyy',
    regInviteIgnore: 'Jos et pyytänyt tätä, älä tee mitään. Tiliä ei synny, eikä tätä osoitetta säilytetä yllä mainitun voimassaolon jälkeen.',
    regInviteReport: 'Voit ilmoittaa väärinkäytöstä täällä:',
    verificationSubject: 'AIMEAT-vahvistuskoodisi',
    verificationHeading: 'Sähköpostivahvistus',
    verificationBody: 'Käytä seuraavaa koodia sähköpostiosoitteesi vahvistamiseen:',
    verificationExpiry: 'Koodi vanhenee 15 minuutissa.',
    verificationIgnore: 'Jos et pyytänyt tätä, voit ohittaa tämän viestin.',
    magicLinkSubject: 'AIMEAT-kirjautumislinkkisi',
    magicLinkHeading: 'Kirjaudu AIMEAT-tilillesi',
    magicLinkBody: 'Kirjaudu tilillesi alla olevalla painikkeella:',
    magicLinkButton: 'Kirjaudu',
    magicLinkExpiry: 'Linkki vanhenee 15 minuutissa.',
    magicLinkIgnore: 'Jos et pyytänyt tätä, voit ohittaa tämän viestin.',
    magicLinkFallback: 'Tai kopioi ja liitä tämä osoite selaimeesi:',
    notificationHeading: 'AIMEAT-ilmoitus',
    inviteSubject: 'Sinut on kutsuttu liittymään: {org}',
    inviteHeading: 'Sinut on kutsuttu AIMEAT-palveluun',
    inviteSentence: '{inviter} kutsui sinut liittymään: {org}.',
    inviteNewAccount: 'Et tarvitse vielä tiliä. Kun hyväksyt kutsun, voit luoda tilin ja liittyä samalla kertaa.',
    inviteAiLine: 'Voit käyttää tekoälyä, joka sinulla jo on, esimerkiksi Claudea, ChatGPT:tä, Copilotia tai Geminiä. Kun olet liittynyt, sivu näyttää, miten yhdistät tekoälysi. Sen jälkeen tekoälysi lukee samaa aineistoa kuin muut jäsenet.',
    inviteWorkspacesLabel: 'Saat käyttöoikeuden näihin työtiloihin:',
    inviteButton: 'Hyväksy kutsu',
    inviteExpiryPrefix: 'Tämä kutsu vanhenee',
    inviteFallback: 'Tai kopioi ja liitä tämä osoite selaimeesi:',
    inviteIgnore: 'Jos et odottanut tätä kutsua, voit ohittaa tämän viestin.',
    inviteMessageLabel: 'Henkilökohtainen viesti:',
    inviteMessageLinkNote: 'Hyväksy ensin kutsu. Viestissä oleva linkki toimii sinulle, kun olet liittynyt.',
    contactInviteSubject: '{inviter} kutsui sinut AIMEATiin',
    contactInviteSentence: '{inviter} kutsui sinut mukaan AIMEATiin. Kun sinulla on tili, voitte viestitellä keskenänne ja tehdä töitä samoissa yhteisissä paikoissa ja työtiloissa.',
    keySubject: 'Kutsukoodisi: {org} (AIMEAT)',
    keyHeading: 'Sait kutsukoodin',
    keyCodeLabel: 'Kutsukoodisi:',
    keyUsernameLabel: 'Käyttäjätunnuksesi:',
    keyUsernameNote: 'Kirjaudu tällä käyttäjätunnuksella ja kutsukoodilla.',
    keyInstructions: 'Koodi on salasanasi. Älä kerro sitä muille.',
    keyButton: 'Kirjaudu',
    keyExpiryPrefix: 'Tämä koodi vanhenee',
    keyFallback: 'Tai kopioi ja liitä tämä osoite selaimeesi:',
    keyIgnore: 'Jos et odottanut tätä koodia, voit jättää viestin huomiotta.',
    keyFooter: 'Lähettäjä: AIMEAT',
    credSubject: 'Kirjautumistietosi: {org} (AIMEAT)',
    credHeading: 'Kirjautumistietosi',
    credIntro: 'Kutsukoodisi toimi. Nämä ovat pysyvät AIMEAT-kirjautumistietosi. Niillä kirjaudut uudelleen millä tahansa laitteella ja avaat liitetyt sovellukset lukutilassa.',
    credUserLabel: 'Käyttäjätunnus',
    credPwLabel: 'Salasana',
    credInstructions: 'Kirjaudu näillä alla olevassa osoitteessa:',
    credButton: 'Kirjaudu',
    credNote: 'Älä kerro näitä tietoja muille. Voit vaihtaa salasanan myöhemmin profiiliasetuksissasi.',
    credIgnore: 'Jos et käyttänyt kutsukoodia, voit jättää viestin huomiotta.',
    roleViewer: 'lukija',
    roleContributor: 'kirjoittaja',
    footer: 'Lähettäjä: AIMEAT',
    footerUnsubscribe: 'Voit muuttaa ilmoitusasetuksiasi AIMEATin Ilmoitukset-sivulla.',
  },
  es: {
    regInviteSubject: 'Alguien nos pidió crear una cuenta de AIMEAT para esta dirección',
    regInviteHeading: 'Una IA pidió una cuenta de AIMEAT para ti',
    regInviteLead: 'Un asistente de IA le pidió a AIMEAT crear una cuenta para esta dirección de correo. Todavía no existe ninguna cuenta, y no se creará ninguna a menos que presiones el botón de abajo.',
    regInviteWhoHeading: 'Origen de la solicitud',
    regInviteClaimNote: 'Esto es lo que la IA contó sobre sí misma. No tenemos forma de comprobarlo, así que tómalo como lo que ella afirma y no como un hecho:',
    regInviteObservedNote: 'Esto lo vimos nosotros mismos:',
    regInviteFieldModel: 'Modelo',
    regInviteFieldVendor: 'Creado por',
    regInviteFieldClient: 'Aplicación',
    regInviteFieldIp: 'Dirección IP',
    regInviteFieldAgent: 'Navegador o cliente',
    regInviteFieldAt: 'Hora',
    regInviteUnstated: 'sin especificar',
    regInviteButton: 'Continuar y elegir un nombre de usuario',
    regInviteNoCode: 'No hay ningún código que escribir. Este enlace es la prueba de que la dirección es tuya.',
    regInviteFallback: 'Si el botón no funciona, abre esta dirección:',
    regInviteExpiry: 'El enlace funciona hasta',
    regInviteIgnore: 'Si no pediste esto, no hagas nada. No se crea ninguna cuenta, y esta dirección no se guarda más allá de la fecha de arriba.',
    regInviteReport: 'Puedes denunciar un uso indebido aquí:',
    verificationSubject: 'Tu código de verificación de AIMEAT',
    verificationHeading: 'Verificación del correo',
    verificationBody: 'Usa este código para verificar tu dirección de correo:',
    verificationExpiry: 'El código vence en 15 minutos.',
    verificationIgnore: 'Si no pediste esto, puedes ignorar este correo sin problema.',
    magicLinkSubject: 'Tu enlace de inicio de sesión de AIMEAT',
    magicLinkHeading: 'Inicia sesión en AIMEAT',
    magicLinkBody: 'Presiona el botón de abajo para iniciar sesión en tu cuenta:',
    magicLinkButton: 'Iniciar sesión',
    magicLinkExpiry: 'El enlace vence en 15 minutos.',
    magicLinkIgnore: 'Si no pediste esto, puedes ignorar este correo sin problema.',
    magicLinkFallback: 'O copia esta dirección en tu navegador:',
    notificationHeading: 'Aviso de AIMEAT',
    inviteSubject: 'Te invitaron a unirte a {org} en AIMEAT',
    inviteHeading: 'Tienes una invitación a AIMEAT',
    inviteSentence: '{inviter} te invitó a unirte a {org} en AIMEAT.',
    inviteNewAccount: 'Todavía no necesitas una cuenta. Cuando aceptes la invitación, puedes crear tu cuenta y unirte en un solo paso.',
    inviteAiLine: 'Puedes usar la IA que ya tienes, como Claude, ChatGPT, Copilot o Gemini. Cuando te unas, la página te muestra cómo conectar tu IA. Después, tu IA lee el mismo material que los demás miembros.',
    inviteWorkspacesLabel: 'Tendrás acceso a:',
    inviteButton: 'Aceptar la invitación',
    inviteExpiryPrefix: 'Esta invitación vence el',
    inviteFallback: 'O copia esta dirección en tu navegador:',
    inviteIgnore: 'Si no esperabas esta invitación, puedes ignorar este correo sin problema.',
    inviteMessageLabel: 'Mensaje personal:',
    inviteMessageLinkNote: 'Primero acepta la invitación. Un enlace del mensaje te sirve cuando ya te hayas unido.',
    contactInviteSubject: '{inviter} te invitó a AIMEAT',
    contactInviteSentence: '{inviter} quiere que te unas a AIMEAT. Con una cuenta pueden enviarse mensajes y trabajar en los mismos lugares compartidos y espacios de trabajo.',
    keySubject: 'Tu código de invitación a {org} en AIMEAT',
    keyHeading: 'Recibiste un código de invitación',
    keyCodeLabel: 'Tu código de invitación:',
    keyUsernameLabel: 'Tu nombre de usuario:',
    keyUsernameNote: 'Inicia sesión con este nombre de usuario y el código de invitación.',
    keyInstructions: 'El código es tu contraseña, no lo compartas con nadie.',
    keyButton: 'Iniciar sesión',
    keyExpiryPrefix: 'Este código vence el',
    keyFallback: 'O copia esta dirección en tu navegador:',
    keyIgnore: 'Si no esperabas este código, puedes ignorar este correo sin problema.',
    keyFooter: 'Enviado por AIMEAT',
    credSubject: 'Tu acceso a {org} en AIMEAT',
    credHeading: 'Tus datos de acceso',
    credIntro: 'Tu código de invitación funcionó. Estos son tus datos de acceso permanentes a AIMEAT. Úsalos para iniciar sesión de nuevo desde cualquier dispositivo y para abrir las aplicaciones enlazadas en modo de solo lectura.',
    credUserLabel: 'Nombre de usuario',
    credPwLabel: 'Contraseña',
    credInstructions: 'Inicia sesión con estos datos en la dirección de abajo:',
    credButton: 'Iniciar sesión',
    credNote: 'Guárdalos solo para ti. Puedes cambiar la contraseña más adelante en los ajustes de tu perfil.',
    credIgnore: 'Si no usaste ningún código de invitación, puedes ignorar este correo sin problema.',
    roleViewer: 'lector',
    roleContributor: 'colaborador',
    footer: 'Enviado por AIMEAT',
    footerUnsubscribe: 'Puedes cambiar tus ajustes de notificaciones en la página Notificaciones de AIMEAT.',
  },
};

/** HTML escape for user-controlled fields interpolated into email HTML. The name `esc` stays
 *  exported because the other email template files import it from here. */
export { esc };

/** The language this email is written in: the requested one when we have it, else English. */
function emailLang(locale: string | undefined): string {
  const tag = (typeof locale === 'string' ? locale : '').slice(0, 2).toLowerCase();
  return Object.prototype.hasOwnProperty.call(i18n, tag) ? tag : 'en';
}
/** The language a template renders for `locale`, so a caller can say which one went out. */
export const emailTemplateLang = emailLang;

// THE NODE'S OWN MAIL FOOT (2026-10-27). The operator may set it (operator.email_footer): a shop's
// buyer has no AIMEAT profile and no idea what "AIMEAT Protocol" is, and read both lines under every
// mail the shop sent them. Read through the live config at render time, so a change needs no restart.
let nodeFooter: () => string = () => '';
/** Where the operator's own mail foot comes from (email.ts wires the live config in). */
export function setNodeEmailFooter(fn: () => string): void { nodeFooter = fn; }
function operatorFooter(): string {
  // One line: a control character (a newline in the env file) becomes a space.
  return Array.from(String(nodeFooter() || ''), c => (c.charCodeAt(0) < 32 ? ' ' : c)).join('').trim().slice(0, 200);
}

function t(locale: string | undefined, key: string): string {
  if (key === 'footer') { const own = operatorFooter(); if (own) return own; }
  return i18n[emailLang(locale)][key] ?? i18n['en'][key] ?? key;
}
/** The shared string table, for a template that lives in another file (the digest). */
export const emailText = t;

// ── Shared layout ────────────────────────────────────────

export function wrapHtml(heading: string, bodyHtml: string, locale?: string, opts?: { brand?: string; footer?: string }): string {
  // brand/footer are trusted constants (never user input) — brand may carry inline HTML (e.g. a heart).
  const brand = opts?.brand ?? 'AIMEAT';
  const own = operatorFooter();
  const footer = opts?.footer ?? (own ? esc(own) : t(locale, 'footer'));
  // WHO IS WRITING DECIDES WHAT THE FOOTER MAY SAY. When this node writes in its own name — a
  // verification code, a magic link, an invitation — the reader has an account here and the profile
  // line is useful. When a CALLER supplies its own footer it is somebody's business mailing their
  // own customer, and that reader has no profile here: telling them to manage settings in it is our
  // plumbing leaking into their sales mail. An empty footer drops the block entirely, which is what
  // the outbound door asks for, because its unsubscribe link belongs in the message body where a
  // recipient (and the law) expects to find it.
  // The operator's own foot replaces the profile note too: it is theirs to word (operator.email_footer).
  const profileNote = opts?.footer === undefined && !own ? `\n      <p>${t(locale, 'footerUnsubscribe')}</p>` : '';
  const footerHtml = footer
    ? `<div class="footer">\n      <p>${footer}</p>${profileNote}\n    </div>`
    : '';
  return `<!DOCTYPE html>
<html lang="${emailLang(locale)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${heading}</title>
  <style>
    body { margin: 0; padding: 0; background: #f4f4f7; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
    .container { max-width: 580px; margin: 0 auto; padding: 20px; }
    .card { background: #ffffff; border-radius: 8px; padding: 32px; margin-top: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    .logo { text-align: center; padding: 20px 0 0; font-size: 24px; font-weight: 700; color: #333; letter-spacing: 1px; }
    .logo .hrt { color: #E8564A; }
    h1 { color: #333; font-size: 20px; margin: 0 0 16px; }
    p { color: #555; font-size: 15px; line-height: 1.6; margin: 0 0 12px; }
    .code { display: block; text-align: center; font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #333; background: #f0f0f5; border-radius: 6px; padding: 16px; margin: 20px 0; }
    .btn { display: inline-block; background: #4f46e5; color: #ffffff !important; text-decoration: none; padding: 12px 32px; border-radius: 6px; font-size: 15px; font-weight: 600; margin: 16px 0; }
    .url-fallback { word-break: break-all; font-size: 13px; color: #777; }
    .footer { text-align: center; padding: 20px 0; font-size: 12px; color: #999; }
  </style>
</head>
<body>
  <div class="container">
    <div class="logo">${brand}</div>
    <div class="card">
      <h1>${heading}</h1>
      ${bodyHtml}
    </div>
    ${footerHtml}
  </div>
</body>
</html>`;
}

// ── Template functions ───────────────────────────────────

export function verificationEmailHtml(code: string, locale?: string): { html: string; text: string } {
  const html = wrapHtml(t(locale, 'verificationHeading'), `
    <p>${t(locale, 'verificationBody')}</p>
    <div class="code">${code}</div>
    <p>${t(locale, 'verificationExpiry')}</p>
    <p style="color: #999; font-size: 13px;">${t(locale, 'verificationIgnore')}</p>
  `, locale);

  const text = [
    t(locale, 'verificationHeading'),
    '',
    t(locale, 'verificationBody'),
    '',
    `  ${code}`,
    '',
    t(locale, 'verificationExpiry'),
    '',
    t(locale, 'verificationIgnore'),
    '',
    `-- ${t(locale, 'footer')}`,
  ].join('\n');

  return { html, text };
}

export function magicLinkEmailHtml(loginUrl: string, locale?: string): { html: string; text: string } {
  const html = wrapHtml(t(locale, 'magicLinkHeading'), `
    <p>${t(locale, 'magicLinkBody')}</p>
    <p style="text-align: center;">
      <a href="${esc(loginUrl)}" class="btn">${t(locale, 'magicLinkButton')}</a>
    </p>
    <p>${t(locale, 'magicLinkExpiry')}</p>
    <p style="font-size: 13px; color: #999;">${t(locale, 'magicLinkFallback')}</p>
    <p class="url-fallback">${esc(loginUrl)}</p>
    <p style="color: #999; font-size: 13px;">${t(locale, 'magicLinkIgnore')}</p>
  `, locale);

  const text = [
    t(locale, 'magicLinkHeading'),
    '',
    t(locale, 'magicLinkBody'),
    '',
    loginUrl,
    '',
    t(locale, 'magicLinkExpiry'),
    '',
    t(locale, 'magicLinkIgnore'),
    '',
    `-- ${t(locale, 'footer')}`,
  ].join('\n');

  return { html, text };
}

export interface InviteEmailArgs {
  orgName: string;
  inviterName: string;
  acceptUrl: string;
  workspaces: { ws: string; name?: string; role: string }[]; // name: the workspace's display name, ws its id
  message?: string | null;
  expiresLabel?: string; // preformatted date string for display
}

/** Subject line for an invitation email. */
export function inviteEmailSubject(orgName: string, locale?: string): string {
  return t(locale, 'inviteSubject').replace('{org}', () => orgName);
}

/** An address in a person's own message: http(s) or a bare www. host, as a mail program links them. */
const MESSAGE_LINK = /\bhttps?:\/\/|\bwww\./i;

/**
 * The inviter's own message, which comes after the invitation button in both invitations. A message
 * may carry a link of its own (an app writes its start page there), and while the message stood
 * above the button the reader met two links and could not tell which to press first. A message with
 * a link gets one line under it that says the invitation goes first. The words are the inviter's and
 * stay as they were written.
 */
function inviteMessageParts(message: string | null | undefined, locale?: string): { html: string; text: string[] } {
  if (!message) return { html: '', text: [] };
  const note = MESSAGE_LINK.test(message) ? t(locale, 'inviteMessageLinkNote') : '';
  return {
    html: `<p style="background:#f0f0f5;border-radius:6px;padding:12px;color:#444;"><em>${t(locale, 'inviteMessageLabel')}</em><br>${esc(message)}</p>`
      + (note ? `\n    <p style="font-size:13px;color:#777;">${note}</p>` : ''),
    text: [`${t(locale, 'inviteMessageLabel')} ${message}`, ...(note ? [note] : []), ''],
  };
}

/** The one first step of an invitation: its button and the date it ends, right under what it is. */
function inviteActionHtml(acceptUrl: string, expiresLabel: string | undefined, locale?: string): string {
  const expiryHtml = expiresLabel
    ? `<p style="font-size:13px;color:#999;text-align:center;">${t(locale, 'inviteExpiryPrefix')} ${esc(expiresLabel)}.</p>`
    : '';
  return `<p style="text-align: center;">
      <a href="${esc(acceptUrl)}" class="btn">${t(locale, 'inviteButton')}</a>
    </p>
    ${expiryHtml}`;
}

/** The same first step in the plain-text part: the button's words and the address on one line. */
function inviteActionText(acceptUrl: string, expiresLabel: string | undefined, locale?: string): string[] {
  return [
    `${t(locale, 'inviteButton')}: ${acceptUrl}`,
    ...(expiresLabel ? [`${t(locale, 'inviteExpiryPrefix')} ${expiresLabel}.`] : []),
    '',
  ];
}

export function inviteEmailHtml(args: InviteEmailArgs, locale?: string): { html: string; text: string } {
  const roleLabel = (role: string) => t(locale, role === 'contributor' ? 'roleContributor' : 'roleViewer');
  const sentence = t(locale, 'inviteSentence')
    .replace('{inviter}', () => esc(args.inviterName))
    .replace('{org}', () => `<strong>${esc(args.orgName)}</strong>`);

  const wsHtml = args.workspaces.length > 0
    ? `<p style="margin-top:16px;">${t(locale, 'inviteWorkspacesLabel')}</p>
       <ul style="color:#555;font-size:14px;line-height:1.6;">
         ${args.workspaces.map(w => `<li>${esc(w.name || w.ws)} (${roleLabel(w.role)})</li>`).join('\n')}
       </ul>`
    : '';
  const message = inviteMessageParts(args.message, locale);

  // ONE FIRST ACTION: what the invitation is, then its button, then the rest. The button used to
  // come after the inviter's message, and a message carrying a start page link put two links in
  // front of the reader with nothing saying which one goes first.
  const html = wrapHtml(t(locale, 'inviteHeading'), `
    <p>${sentence}</p>
    <p>${t(locale, 'inviteNewAccount')}</p>
    ${inviteActionHtml(args.acceptUrl, args.expiresLabel, locale)}
    <p>${t(locale, 'inviteAiLine')}</p>
    ${wsHtml}
    ${message.html}
    <p style="font-size: 13px; color: #999;">${t(locale, 'inviteFallback')}</p>
    <p class="url-fallback">${esc(args.acceptUrl)}</p>
    <p style="color: #999; font-size: 13px;">${t(locale, 'inviteIgnore')}</p>
  `, locale);

  const text = [
    t(locale, 'inviteHeading'),
    '',
    t(locale, 'inviteSentence').replace('{inviter}', () => args.inviterName).replace('{org}', () => args.orgName),
    '',
    t(locale, 'inviteNewAccount'),
    '',
    ...inviteActionText(args.acceptUrl, args.expiresLabel, locale),
    t(locale, 'inviteAiLine'),
    '',
    ...(args.workspaces.length ? [t(locale, 'inviteWorkspacesLabel'), ...args.workspaces.map(w => `  - ${w.name || w.ws} (${roleLabel(w.role)})`), ''] : []),
    ...message.text,
    t(locale, 'inviteIgnore'),
    '',
    `-- ${t(locale, 'footer')}`,
  ].join('\n');

  return { html, text };
}

export interface ContactInviteEmailArgs {
  inviterName: string;
  acceptUrl: string;
  message?: string | null;
  expiresLabel?: string;
}

/**
 * A person inviting another person to join this AIMEAT, with no organism behind it (the Contacts
 * page's invitation). The same layout and the same strings as the organism invitation except the
 * sentence, which names the inviter and nothing else, because there is nothing else.
 */
export function contactInviteEmail(args: ContactInviteEmailArgs, locale?: string): { subject: string; html: string; text: string } {
  const subject = t(locale, 'contactInviteSubject').replace('{inviter}', () => args.inviterName);
  const sentence = t(locale, 'contactInviteSentence').replace('{inviter}', () => `<strong>${esc(args.inviterName)}</strong>`);
  const message = inviteMessageParts(args.message, locale);
  const html = wrapHtml(t(locale, 'inviteHeading'), `
    <p>${sentence}</p>
    <p>${t(locale, 'inviteNewAccount')}</p>
    ${inviteActionHtml(args.acceptUrl, args.expiresLabel, locale)}
    ${message.html}
    <p style="font-size: 13px; color: #999;">${t(locale, 'inviteFallback')}</p>
    <p class="url-fallback">${esc(args.acceptUrl)}</p>
    <p style="color: #999; font-size: 13px;">${t(locale, 'inviteIgnore')}</p>
  `, locale);
  const text = [
    t(locale, 'inviteHeading'),
    '',
    t(locale, 'contactInviteSentence').replace('{inviter}', () => args.inviterName),
    '',
    t(locale, 'inviteNewAccount'),
    '',
    ...inviteActionText(args.acceptUrl, args.expiresLabel, locale),
    ...message.text,
    t(locale, 'inviteIgnore'),
    '',
    `-- ${t(locale, 'footer')}`,
  ].join('\n');
  return { subject, html, text };
}

export interface RegistrationInviteEmailArgs {
  acceptUrl: string;
  /** What the AI said about itself. Unverifiable, and labelled as such in the message. */
  agent: { model?: string | null; vendor?: string | null; client?: string | null };
  /** What the server saw. This is the part that makes the request traceable. */
  observed: { ip: string; userAgent: string | null; at: string };
  expiresLabel: string;
  reportUrl: string;
}

/**
 * The agent-door email (12-ai-rekisteroi.md).
 *
 * This message arrives unrequested, so its job is to be judgeable: it says an AI asked, shows what
 * the AI claimed about itself SEPARATELY from what the server observed, and states plainly that
 * doing nothing means no account is created. That separation is the whole design — an open
 * endpoint that emails strangers becomes traceable rather than dangerous when every message writes
 * a complete account of its own origin into the mailbox of the person it concerns.
 *
 * There is no code to type. The link IS the proof that the address belongs to whoever opened it.
 */
export function registrationInviteEmail(
  args: RegistrationInviteEmailArgs, locale?: string,
): { subject: string; html: string; text: string } {
  const unstated = t(locale, 'regInviteUnstated');
  const claimed: Array<[string, string]> = [
    [t(locale, 'regInviteFieldModel'), args.agent.model || unstated],
    [t(locale, 'regInviteFieldVendor'), args.agent.vendor || unstated],
    [t(locale, 'regInviteFieldClient'), args.agent.client || unstated],
  ];
  const observed: Array<[string, string]> = [
    [t(locale, 'regInviteFieldIp'), args.observed.ip],
    [t(locale, 'regInviteFieldAgent'), args.observed.userAgent || unstated],
    [t(locale, 'regInviteFieldAt'), args.observed.at],
  ];
  const rows = (pairs: Array<[string, string]>) => pairs
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#777;font-size:13px;">${esc(k)}</td><td style="padding:4px 0;font-size:13px;"><code>${esc(v)}</code></td></tr>`)
    .join('');

  const html = wrapHtml(t(locale, 'regInviteHeading'), `
    <p>${t(locale, 'regInviteLead')}</p>
    <p style="text-align: center;">
      <a href="${esc(args.acceptUrl)}" class="btn">${t(locale, 'regInviteButton')}</a>
    </p>
    <p style="font-size:13px;color:#999;">${t(locale, 'regInviteNoCode')}</p>
    <p style="font-size:13px;color:#999;">${t(locale, 'regInviteExpiry')} ${esc(args.expiresLabel)}.</p>

    <h3 style="font-size:15px;margin-top:24px;">${t(locale, 'regInviteWhoHeading')}</h3>
    <p style="font-size:13px;color:#777;margin-bottom:4px;">${t(locale, 'regInviteClaimNote')}</p>
    <table style="border-collapse:collapse;">${rows(claimed)}</table>
    <p style="font-size:13px;color:#777;margin:12px 0 4px;">${t(locale, 'regInviteObservedNote')}</p>
    <table style="border-collapse:collapse;">${rows(observed)}</table>

    <p style="font-size: 13px; color: #999;">${t(locale, 'regInviteFallback')}</p>
    <p class="url-fallback">${esc(args.acceptUrl)}</p>
    <p style="color:#999;font-size:13px;">${t(locale, 'regInviteIgnore')}</p>
    <p style="color:#999;font-size:13px;">${t(locale, 'regInviteReport')} <a href="${esc(args.reportUrl)}">${esc(args.reportUrl)}</a></p>
  `, locale);

  const text = [
    t(locale, 'regInviteHeading'),
    '',
    t(locale, 'regInviteLead'),
    '',
    args.acceptUrl,
    '',
    t(locale, 'regInviteNoCode'),
    `${t(locale, 'regInviteExpiry')} ${args.expiresLabel}.`,
    '',
    t(locale, 'regInviteWhoHeading'),
    t(locale, 'regInviteClaimNote'),
    ...claimed.map(([k, v]) => `  ${k}: ${v}`),
    t(locale, 'regInviteObservedNote'),
    ...observed.map(([k, v]) => `  ${k}: ${v}`),
    '',
    t(locale, 'regInviteIgnore'),
    `${t(locale, 'regInviteReport')} ${args.reportUrl}`,
    '',
    `-- ${t(locale, 'footer')}`,
  ].join('\n');

  return { subject: t(locale, 'regInviteSubject'), html, text };
}

export interface KeyInviteEmailArgs {
  code: string;          // the invitation code (also the account password) — displayed once, prominently
  username?: string | null; // shown when the code is too short to sign in alone (services/owner/code-key-lookup.ts)
  landingUrl: string;    // where the recipient enters the code
  orgName: string;
  inviterName: string;   // bare owner name of the inviter (available for future framing; body uses `message`)
  message?: string | null; // the caller-composed, already-localized explanation (operator vs referrer variant)
  expiresLabel?: string;
}

/** Subject line for a provisioned-code invitation ("key") email. */
export function keyInviteEmailSubject(orgName: string, locale?: string): string {
  return t(locale, 'keySubject').replace('{org}', () => orgName);
}

/** A provisioned-code invitation ("key") email: the M-ROOM-style explanation (from `message`) + the
 *  access code shown prominently + a CTA to the landing URL. All service-specific copy arrives in
 *  `message` (localized by the caller), so this template stays generic. */
export function keyInviteEmailHtml(args: KeyInviteEmailArgs, locale?: string): { html: string; text: string } {
  const messageHtml = args.message
    ? `<p style="background:#f0f0f5;border-radius:6px;padding:12px;color:#444;line-height:1.6;">${esc(args.message)}</p>`
    : '';
  const codeHtml = `<p style="margin:8px 0 4px;color:#555;font-size:14px;">${t(locale, 'keyCodeLabel')}</p>
    <p style="text-align:center;font-family:'Courier New',monospace;font-size:22px;font-weight:bold;letter-spacing:2px;background:#111;color:#fff;border-radius:6px;padding:14px;">${esc(args.code)}</p>`;
  const userHtml = args.username
    ? `<p style="margin:8px 0 4px;color:#555;font-size:14px;">${t(locale, 'keyUsernameLabel')}</p>
    <p style="text-align:center;font-family:'Courier New',monospace;font-size:18px;font-weight:bold;background:#f0f0f5;color:#111;border-radius:6px;padding:10px;">${esc(args.username)}</p>
    <p>${t(locale, 'keyUsernameNote')}</p>`
    : '';
  const expiryHtml = args.expiresLabel
    ? `<p style="font-size:13px;color:#999;">${t(locale, 'keyExpiryPrefix')} ${esc(args.expiresLabel)}.</p>`
    : '';

  const html = wrapHtml(t(locale, 'keyHeading'), `
    ${messageHtml}
    ${codeHtml}
    ${userHtml}
    <p>${t(locale, 'keyInstructions')}</p>
    <p style="text-align: center;">
      <a href="${esc(args.landingUrl)}" class="btn">${t(locale, 'keyButton')}</a>
    </p>
    ${expiryHtml}
    <p style="font-size: 13px; color: #999;">${t(locale, 'keyFallback')}</p>
    <p class="url-fallback">${esc(args.landingUrl)}</p>
    <p style="color: #999; font-size: 13px;">${t(locale, 'keyIgnore')}</p>
  `, locale, { brand: 'AIME<span class="hrt">&#9829;</span>AT', footer: t(locale, 'keyFooter') });

  const text = [
    t(locale, 'keyHeading'),
    '',
    ...(args.message ? [args.message, ''] : []),
    `${t(locale, 'keyCodeLabel')} ${args.code}`,
    '',
    ...(args.username ? [`${t(locale, 'keyUsernameLabel')} ${args.username}`, t(locale, 'keyUsernameNote'), ''] : []),
    t(locale, 'keyInstructions'),
    '',
    args.landingUrl,
    '',
    ...(args.expiresLabel ? [`${t(locale, 'keyExpiryPrefix')} ${args.expiresLabel}.`, ''] : []),
    t(locale, 'keyIgnore'),
    '',
    `-- ${t(locale, 'footer')}`,
  ].join('\n');

  return { html, text };
}

export interface KeyCredentialsEmailArgs {
  username: string;   // the exact login username (e.g. "excvip001") — shown verbatim, no transforms
  password: string;   // a clean, validator-passing password with no separators — shown verbatim
  orgName: string;
  loginUrl: string;   // where the recipient signs in (the apex, not an app origin)
}

/** Subject line for the first-login credentials email. */
export function keyCredentialsEmailSubject(orgName: string, locale?: string): string {
  return t(locale, 'credSubject').replace('{org}', () => orgName);
}

/** First-login credentials email: after a provisioned-code account's FIRST successful sign-in, it
 *  receives its durable login (username + a freshly issued password) shown as two clearly separated,
 *  copy-friendly fields — the exact values the login form accepts, with no dashes to mislead. */
export function keyCredentialsEmailHtml(args: KeyCredentialsEmailArgs, locale?: string): { html: string; text: string } {
  const field = (label: string, value: string) => `
    <p style="margin:14px 0 4px;color:#555;font-size:14px;">${label}</p>
    <p style="text-align:center;font-family:'Courier New',monospace;font-size:20px;font-weight:bold;letter-spacing:1px;background:#111;color:#fff;border-radius:6px;padding:12px;word-break:break-all;">${esc(value)}</p>`;

  const html = wrapHtml(t(locale, 'credHeading'), `
    <p>${t(locale, 'credIntro')}</p>
    ${field(t(locale, 'credUserLabel'), args.username)}
    ${field(t(locale, 'credPwLabel'), args.password)}
    <p>${t(locale, 'credInstructions')}</p>
    <p style="text-align: center;">
      <a href="${esc(args.loginUrl)}" class="btn">${t(locale, 'credButton')}</a>
    </p>
    <p style="font-size: 13px; color: #999;">${t(locale, 'keyFallback')}</p>
    <p class="url-fallback">${esc(args.loginUrl)}</p>
    <p style="font-size: 13px; color: #777;">${t(locale, 'credNote')}</p>
    <p style="color: #999; font-size: 13px;">${t(locale, 'credIgnore')}</p>
  `, locale, { brand: 'AIME<span class="hrt">&#9829;</span>AT', footer: t(locale, 'keyFooter') });

  const text = [
    t(locale, 'credHeading'),
    '',
    t(locale, 'credIntro'),
    '',
    `${t(locale, 'credUserLabel')}: ${args.username}`,
    `${t(locale, 'credPwLabel')}: ${args.password}`,
    '',
    t(locale, 'credInstructions'),
    args.loginUrl,
    '',
    t(locale, 'credNote'),
    '',
    t(locale, 'credIgnore'),
    '',
    `-- ${t(locale, 'keyFooter')}`,
  ].join('\n');

  return { html, text };
}

/**
 * The notification template with `subject` and `body` written as given into the HTML; the plain-text
 * part is the body's text, with each link's address (htmlBodyPlain). Only for text the operator wrote
 * (the group mail on the admin Email page) and the node's own fixed samples; text from anyone else goes
 * through textNotificationEmailHtml.
 */
export function notificationEmailHtml(subject: string, body: string, locale?: string): { html: string; text: string } {
  const html = wrapHtml(subject, `
    <p>${body}</p>
  `, locale);

  const text = [
    subject,
    '',
    htmlBodyPlain(body),
    '',
    `-- ${t(locale, 'footer')}`,
  ].join('\n');

  return { html, text };
}

/**
 * The notification template for plain text that a principal other than the node supplies: an
 * extension's ctx.email subject and body, an automation report, a workflow's end mail. Both are
 * escaped before they enter the node's branded HTML, and a line break in the body shows as one
 * (secaudit2026oct22). A line that is only `[Label](https://…)` shows as a button, and a line that is
 * only an https address as a link (email-text-links.ts). The plain-text part is the text as written,
 * a button line as `Label: https://…`. EmailService.sendNotification renders through this.
 */
export function textNotificationEmailHtml(subject: string, body: string, locale?: string): { html: string; text: string } {
  const html = wrapHtml(esc(subject), `
    ${linkedTextHtml(body)}
  `, locale);
  const text = [subject, '', linkedTextPlain(body), '', `-- ${t(locale, 'footer')}`].join('\n');
  return { html, text };
}

/**
 * Outbound-door generic email: caller supplies the ALREADY-ESCAPED body HTML and its
 * plain-text twin (the door composes both, including the marketing unsubscribe footer).
 * `brand` (trusted constant or validated business name) shows in place of the AIMEAT wordmark.
 */
export function outboundEmailHtml(heading: string, bodyHtml: string, textBody: string, locale?: string, opts?: { brand?: string }): { html: string; text: string } {
  // footer: '' on purpose. A message somebody sends to their own customer carries no line about this
  // node: the recipient has no account here, and the unsubscribe they need is already in the body.
  const html = wrapHtml(heading, bodyHtml, locale, {
    ...(opts?.brand ? { brand: esc(opts.brand) } : {}),
    footer: '',
  });
  return { html, text: textBody };
}
