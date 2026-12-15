/**
 * @file src/services/email/template-registration-attempt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mail to the holder of an address that someone gave when registering a new account
 *   (POST /v1/ghii, POST /v1/ghii/register-web). The registration answers as a fresh one does and the
 *   new account does not get the address, so the answer does not tell whether the address has an
 *   account (F-fb2e87eb74, F-a06623db56); this mail tells the holder instead. It names the holder's
 *   account and, when the account takes sign-in links, carries one that works once for fifteen minutes,
 *   so a person who forgot they had an account gets in. Its own three-language table, as
 *   template-welcome.ts has; the layout is the shared wrapHtml().
 * @structure registrationAttemptEmail()
 * @version-history
 *   2026-12-15 — Initial (F-fb2e87eb74, F-a06623db56).
 */
import { wrapHtml, esc } from './templates.js';

const strings: Record<string, Record<string, string>> = {
    en: {
        subject: 'Someone tried to register with your email address',
        heading: 'Someone tried to register with your address',
        lead: 'Someone tried to create a new account at {site} with this email address. The address already belongs to your account {user}, so the new account did not get it.',
        ifYou: 'If it was you, you already have an account. Press the button to sign in. You need no password for this.',
        ifYouNoLink: 'If it was you, you already have an account. Sign in at {site} with the username {user}.',
        button: 'Sign in',
        expiry: 'The button works once, for 15 minutes.',
        notYou: 'If it was not you, you need to do nothing. Your account did not change, and nobody got access to it.',
        fallback: 'If the button does not work, open this address:',
    },
    fi: {
        subject: 'Joku yritti rekisteröityä sähköpostiosoitteellasi',
        heading: 'Joku yritti rekisteröityä osoitteellasi',
        lead: 'Joku yritti luoda uuden tilin palveluun {site} tällä sähköpostiosoitteella. Osoite kuuluu jo tilillesi {user}, joten uusi tili ei saanut sitä.',
        ifYou: 'Jos se olit sinä, sinulla on jo tili. Kirjaudu sisään painikkeella. Salasanaa ei tarvita.',
        ifYouNoLink: 'Jos se olit sinä, sinulla on jo tili. Kirjaudu palveluun {site} käyttäjätunnuksella {user}.',
        button: 'Kirjaudu',
        expiry: 'Painike toimii kerran, ja se on voimassa 15 minuuttia.',
        notYou: 'Jos se et ollut sinä, sinun ei tarvitse tehdä mitään. Tilisi ei muuttunut, eikä kukaan päässyt siihen.',
        fallback: 'Jos painike ei toimi, avaa tämä osoite:',
    },
    es: {
        subject: 'Alguien intentó registrarse con tu correo',
        heading: 'Alguien intentó registrarse con tu dirección',
        lead: 'Alguien intentó crear una cuenta nueva en {site} con esta dirección de correo. La dirección ya pertenece a tu cuenta {user}, así que la cuenta nueva no la recibió.',
        ifYou: 'Si fuiste tú, ya tienes una cuenta. Presiona el botón para iniciar sesión. No necesitas contraseña.',
        ifYouNoLink: 'Si fuiste tú, ya tienes una cuenta. Inicia sesión en {site} con el nombre de usuario {user}.',
        button: 'Iniciar sesión',
        expiry: 'El botón funciona una sola vez durante 15 minutos.',
        notYou: 'Si no fuiste tú, no necesitas hacer nada. Tu cuenta no cambió y nadie obtuvo acceso a ella.',
        fallback: 'Si el botón no funciona, abre esta dirección:',
    },
};

/**
 * The mail in the holder's language (English when the node has no table for it). `loginUrl` is the
 * sign-in link, or null when the account takes no sign-in links; the mail then says where to sign in.
 */
export function registrationAttemptEmail(
    args: { site: string; username: string; loginUrl: string | null }, locale?: string,
): { subject: string; html: string; text: string } {
    const tag = (locale ?? '').slice(0, 2).toLowerCase();
    const lang = Object.prototype.hasOwnProperty.call(strings, tag) ? tag : 'en';
    const s = strings[lang];
    const fill = (text: string, html: boolean) => text
        .replace('{site}', html ? `<strong>${esc(args.site)}</strong>` : args.site)
        .replace('{user}', html ? `<strong>${esc(args.username)}</strong>` : args.username);
    if (!args.loginUrl) {
        const html = wrapHtml(s.heading, `
    <p>${fill(esc(s.lead), true)}</p>
    <p>${fill(esc(s.ifYouNoLink), true)}</p>
    <p>${esc(s.notYou)}</p>
  `, lang);
        const text = [s.heading, '', fill(s.lead, false), '', fill(s.ifYouNoLink, false), '', s.notYou].join('\n');
        return { subject: s.subject, html, text };
    }
    const url = esc(args.loginUrl);
    const html = wrapHtml(s.heading, `
    <p>${fill(esc(s.lead), true)}</p>
    <p>${esc(s.ifYou)}</p>
    <p style="text-align: center;">
      <a href="${url}" class="btn">${s.button}</a>
    </p>
    <p>${s.expiry}</p>
    <p>${esc(s.notYou)}</p>
    <p style="font-size: 13px; color: #999;">${s.fallback}</p>
    <p class="url-fallback">${url}</p>
  `, lang);
    const text = [s.heading, '', fill(s.lead, false), '', s.ifYou, '', args.loginUrl, '', s.expiry, '', s.notYou].join('\n');
    return { subject: s.subject, html, text };
}
