/**
 * @file connect/notes.js
 * @description What a user has to be told BEFORE they try to connect a provider (TARGET-057).
 *
 *   Every note here exists because the failure it prevents is unreadable when it happens. An
 *   Instagram personal account authorises perfectly and then cannot publish, with an error that
 *   names neither the account type nor the fix. A Bluesky user hunting for a password that is not
 *   their password finds their password. A Telegram bot that was never added to the channel fails
 *   at the last step of the flow rather than the first.
 *
 *   These are strings and not logic on purpose: they are the copy the panel shows, and an app that
 *   builds its own surface should be able to show the same words rather than invent worse ones.
 * @structure PROVIDER_NOTES (en/fi/es, keyed by provider id) · providerNotes(lang)
 * @usage import { providerNotes } from './notes.js';  providerNotes('fi').bluesky.before
 * @version-history
 *   v1.2.0 — 2026-12-23 — Finnish and Spanish. The table is keyed by language, and
 *     providerNotes(lang) answers one language's notes, English for a language it does not carry.
 *   v1.0.0 — 2026-08-02 — Initial (TARGET-057 phase 3).
 *   v1.1.0 — 2026-08-02 — LinkedIn: says up front that the connection expires, because a token
 *     that silently dies in two months is the least readable failure in the set.
 */

/**
 * @typedef {Object} ProviderNote
 * @property {string} [needs]   What the user must supply, if anything beyond pressing the button.
 * @property {string} [before]  Shown BEFORE the attempt. The failure it prevents is unreadable.
 * @property {string} [where]   Where in the provider's own UI to find what they need.
 */

/** @type {Record<string, Record<string, ProviderNote>>} */
export const PROVIDER_NOTES = {
  en: {
    mastodon: {
      needs: 'The address of your instance, for example mastodon.social.',
      before: 'Your account is on one instance, and the same name at another instance is a different account.',
    },
    youtube: {
      before: 'Sign in with the Google account that owns the channel. A Google account with no YouTube channel will connect and then have nowhere to publish.',
    },
    x: {
      before: 'Posting to X costs the operator of this server a small amount per post, charged against prepaid credits at X. When those credits run out, publishing stops until they are topped up.',
    },
    linkedin: {
      before: 'A LinkedIn connection stops working after about two months and asks to be reconnected. That is LinkedIn: renewing a token in the background is a partner-only feature, so this is the one provider you will have to come back to a few times a year.',
    },
    bluesky: {
      needs: 'An app password. This is NOT your Bluesky password.',
      where: 'Bluesky → Settings → Privacy and security → App passwords.',
      before: 'This is the one provider that asks you to copy a secret to us instead of approving on their site. You can revoke it from Bluesky at any time, and it cannot be used to sign in as you.',
    },
    instagram: {
      before: 'Instagram publishing needs a Business or Creator account linked to a Facebook Page. A personal account will connect and then refuse to publish, with an error that does not say why.',
    },
    telegram: {
      needs: 'A bot token from @BotFather, and the bot added to your channel with permission to post.',
      before: 'Adding the bot to the channel is a step only you can do; without it the connection works and publishing does not.',
    },
  },
  fi: {
    mastodon: {
      needs: 'Instanssisi osoite, esimerkiksi mastodon.social.',
      before: 'Tilisi on yhdellä instanssilla, ja sama nimi toisella instanssilla on eri tili.',
    },
    youtube: {
      before: 'Kirjaudu sillä Google-tilillä, joka omistaa kanavan. Myös tilin, jolla ei ole YouTube-kanavaa, voi yhdistää, mutta sillä ei ole mihin julkaista.',
    },
    x: {
      before: 'Jokainen julkaisu X:ssä maksaa palvelun ylläpitäjälle pienen summan, joka vähennetään etukäteen maksetusta saldosta. Kun saldo loppuu, julkaiseminen pysähtyy, kunnes saldoa lisätään.',
    },
    linkedin: {
      before: 'LinkedIn-yhteys lakkaa toimimasta noin kahden kuukauden kuluttua, ja sinun pitää silloin yhdistää tili uudelleen. LinkedIn sallii yhteyden uusimisen taustalla vain kumppaneilleen.',
    },
    bluesky: {
      needs: 'Sovellussalasana (App password). Se ei ole Bluesky-salasanasi.',
      where: 'Bluesky → Settings → Privacy and security → App passwords.',
      before: 'Tämä on ainoa palvelu, joka pyytää kopioimaan salaisuuden tänne. Muissa palveluissa hyväksyt yhteyden palvelun omalla sivulla. Voit perua sovellussalasanan Blueskyssä milloin tahansa, eikä sillä voi kirjautua sinuna.',
    },
    instagram: {
      before: 'Instagram-julkaisuun tarvitaan yritys- tai sisällöntuottajatili, joka on yhdistetty Facebook-sivuun. Henkilökohtaisen tilin voi yhdistää, mutta julkaiseminen epäonnistuu, eikä virheilmoitus kerro syytä.',
    },
    telegram: {
      needs: 'Botin käyttöavain (token), jonka saat @BotFatherilta. Lisää botti myös kanavallesi ja anna sille lupa julkaista.',
      before: 'Vain sinä voit lisätä botin kanavalle. Ilman sitä yhteys toimii, mutta julkaiseminen ei.',
    },
  },
  es: {
    mastodon: {
      needs: 'La dirección de tu instancia, por ejemplo mastodon.social.',
      before: 'Tu cuenta está en una instancia, y el mismo nombre en otra instancia es una cuenta distinta.',
    },
    youtube: {
      before: 'Inicia sesión con la cuenta de Google dueña del canal. Una cuenta de Google sin canal de YouTube se conecta, pero luego no tiene dónde publicar.',
    },
    x: {
      before: 'Cada publicación en X le cuesta una pequeña cantidad a quien gestiona este servicio, que se descuenta de un saldo prepagado en X. Cuando el saldo se acaba, no se puede publicar hasta que se recargue.',
    },
    linkedin: {
      before: 'Una conexión con LinkedIn deja de funcionar después de unos dos meses, y entonces tienes que volver a conectar la cuenta. LinkedIn solo permite a sus socios renovarla en segundo plano.',
    },
    bluesky: {
      needs: 'Una contraseña de aplicación. No es tu contraseña de Bluesky.',
      where: 'Bluesky → Configuración → Privacidad y seguridad → Contraseñas de aplicación.',
      before: 'Es el único servicio que te pide copiar un secreto aquí en vez de aprobar la conexión en su propio sitio. Puedes revocarlo desde Bluesky cuando quieras, y no sirve para iniciar sesión como tú.',
    },
    instagram: {
      before: 'Para publicar en Instagram necesitas una cuenta de empresa o de creador vinculada a una página de Facebook. Una cuenta personal se conecta, pero luego no puede publicar, y el error no dice por qué.',
    },
    telegram: {
      needs: 'El token de un bot, que te da @BotFather. Agrega también el bot a tu canal con permiso para publicar.',
      before: 'Solo tú puedes agregar el bot al canal. Sin ese paso, la conexión funciona pero no se puede publicar.',
    },
  },
};

/**
 * The notes in one language, keyed by provider id. English for a language the table does not carry.
 * @param {string} [lang]
 * @returns {Record<string, ProviderNote>}
 */
export function providerNotes(lang) {
  const code = String(lang || '');
  return Object.prototype.hasOwnProperty.call(PROVIDER_NOTES, code) ? PROVIDER_NOTES[code] : PROVIDER_NOTES.en;
}
