/**
 * @file src/routes/connections-callback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/connections/callback, the provider's redirect back to this node at the end of
 *   an outbound connection's authorization round. Moved out of routes/connections.ts
 *   (max-file-lines) and changed in the same step: the callback now seals a credential only for the
 *   browser the round was bound to (secrets audit 2026-10-09, chapter 2).
 *
 *   UNAUTHENTICATED BY NECESSITY: the provider redirects a browser here and that browser may carry no
 *   session of ours. Its two gates are the single-use `state`, which names who the connection will
 *   belong to, and the round's cookie (middleware/oauth-round-cookie.ts), which names the one browser
 *   that may finish it. A callback without that cookie consumes the round and connects nothing, so
 *   an authorize address somebody handed on cannot put the approver's account under the starter.
 *
 *   AN INSTANCE HAS AN ADDRESS OF ITS OWN below that path (services/connections/internal/issuer.ts), so an answer
 *   of one server cannot finish a round that was started with another.
 * @structure answerConnectCallback(config, storage, providers)
 * @usage const answer = answerConnectCallback(config, storage, providers); answer(req, res, { state, code, providerError, iss, callbackTag });
 * @version-history
 *   v1.2.0 — 2026-12-25 — The address the answer arrived at and its `iss` go to the completion, which
 *     refuses another provider's answer with a sentence of its own (security review portion 54).
 *   v1.1.2 — 2026-12-23 — A personal Instagram account, no Facebook page and an unknown page name say
 *     again what the person has to do; since v1.1.1 they had only the general "start again".
 *   v1.1.1 — 2026-12-23 — The refusals are written in the reader's language (en, fi, es) by their
 *     code; the technical reason goes to the log.
 *   v1.1.0 — 2026-10-31 — The callback reads the plain and the `__Host-` round cookie and clears both;
 *     a round bound over https finishes only with the `__Host-` one (secaudit2026oct31w2 round 10, W2-19).
 *   v1.0.0 — 2026-10-09 — Moved from routes/connections.ts; the round binding is checked and its
 *     cookie cleared; every refusal is text/plain (secrets audit 2026-10-09, chapter 2, and F5).
 */
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { resolveLocale, type Locale } from '../i18n.js';
import { logger } from '../utils/logger.js';
import { requireEncryptionKey } from '../services/connections/credential.js';
import { completeAuthorization, callbackUrl } from '../services/connections/oauth.js';
import type { OutboundProvider } from '../services/connections/providers.js';
import { roundCookiesOf, endRoundBinding } from '../middleware/oauth-round-cookie.js';
import { sendPlainText } from '../middleware/plain-text.js';
import { safeRedirectPath } from '../utils/same-origin-path.js';

/** The refusals a person reads in the browser the provider sent back here, in their language. */
export const CALLBACK_WORDS: Record<Locale, {
  off: string; noKey: string; provider: string; missing: string; failed: string;
  /** Why the round could not be finished, by completeAuthorization's code; `other` for the rest. */
  why: Record<'UNKNOWN_STATE' | 'STATE_EXPIRED' | 'NOT_THIS_BROWSER' | 'PROVIDER_DISABLED' | 'EXCHANGE_FAILED'
    | 'WRONG_PROVIDER' | 'NO_PAGE' | 'PAGE_NOT_FOUND' | 'PERSONAL_ACCOUNT' | 'other', string>;
}> = {
  en: {
    off: 'Connecting outside accounts is switched off on this server.',
    noKey: 'This server has no encryption key configured, so it cannot store the connection. Tell the operator of the service.',
    provider: 'The provider did not complete the connection',
    missing: 'The provider sent an incomplete answer. Start again from the page where you connected the account.',
    failed: 'Could not finish connecting',
    why: {
      UNKNOWN_STATE: 'this sign-in was not started here, or it was already used. Start again.',
      STATE_EXPIRED: 'the sign-in took too long. Start again.',
      NOT_THIS_BROWSER: 'this sign-in was not started in this browser, so nothing was connected. Start again from your own account.',
      PROVIDER_DISABLED: 'that provider is no longer available.',
      EXCHANGE_FAILED: 'the provider did not accept the sign-in, or it could not be reached. Start again.',
      WRONG_PROVIDER: 'the answer came from another service than the one you chose, so nothing was connected. Check the address of the service and start again.',
      NO_PAGE: 'Facebook offered no page of yours. Start again and select the page in the Facebook window, or create a page first.',
      PAGE_NOT_FOUND: 'you manage no page with that name. Start again and write the name of one of your pages. Pages Facebook offered:',
      PERSONAL_ACCOUNT: 'this Instagram account is a personal one. Switch it to a professional account (business or creator) in the Instagram app, then connect again.',
      other: 'the connection could not be made. Start again, and tell the operator of the service if it fails again.',
    },
  },
  fi: {
    off: 'Ulkoisten tilien yhdistäminen ei ole käytössä tällä palvelimella.',
    noKey: 'Palvelimelle ei ole asetettu salausavainta, joten se ei voi tallentaa yhteyttä. Kerro asiasta palvelun ylläpitäjälle.',
    provider: 'Palveluntarjoaja ei vienyt yhdistämistä loppuun',
    missing: 'Palveluntarjoajan vastaus oli puutteellinen. Aloita uudelleen sivulta, jolla yhdistit tilin.',
    failed: 'Yhdistäminen ei onnistunut',
    why: {
      UNKNOWN_STATE: 'tätä kirjautumista ei aloitettu täällä, tai se on jo käytetty. Aloita uudelleen.',
      STATE_EXPIRED: 'kirjautuminen kesti liian kauan. Aloita uudelleen.',
      NOT_THIS_BROWSER: 'tätä kirjautumista ei aloitettu tässä selaimessa, joten mitään ei yhdistetty. Aloita uudelleen omalta tililtäsi.',
      PROVIDER_DISABLED: 'palveluntarjoaja ei ole enää käytettävissä.',
      EXCHANGE_FAILED: 'palveluntarjoaja ei hyväksynyt kirjautumista, tai siihen ei saatu yhteyttä. Aloita uudelleen.',
      WRONG_PROVIDER: 'vastaus tuli eri palvelusta kuin siitä, jonka valitsit, joten mitään ei yhdistetty. Tarkista palvelun osoite ja aloita uudelleen.',
      NO_PAGE: 'Facebook ei tarjonnut yhtään sivuasi. Aloita uudelleen ja valitse sivu Facebookin ikkunassa, tai luo ensin sivu.',
      PAGE_NOT_FOUND: 'et hallitse tämän nimistä sivua. Aloita uudelleen ja kirjoita jonkin sivusi nimi. Facebook tarjosi nämä sivut:',
      PERSONAL_ACCOUNT: 'tämä Instagram-tili on henkilökohtainen. Vaihda se Instagram-sovelluksessa ammattilaistiliksi (yritys- tai sisällöntuottajatili) ja yhdistä tili sitten uudelleen.',
      other: 'yhteyttä ei voitu luoda. Aloita uudelleen. Jos se ei onnistu, kerro asiasta palvelun ylläpitäjälle.',
    },
  },
  es: {
    off: 'La conexión de cuentas externas está desactivada en este servidor.',
    noKey: 'Este servidor no tiene una clave de cifrado configurada, así que no puede guardar la conexión. Avisa al operador del servicio.',
    provider: 'El proveedor no completó la conexión',
    missing: 'El proveedor envió una respuesta incompleta. Empieza de nuevo desde la página donde conectaste la cuenta.',
    failed: 'No se pudo completar la conexión',
    why: {
      UNKNOWN_STATE: 'este inicio de sesión no se empezó aquí o ya se usó. Empieza de nuevo.',
      STATE_EXPIRED: 'el inicio de sesión tardó demasiado. Empieza de nuevo.',
      NOT_THIS_BROWSER: 'este inicio de sesión no se empezó en este navegador, así que no se conectó nada. Empieza de nuevo desde tu propia cuenta.',
      PROVIDER_DISABLED: 'ese proveedor ya no está disponible.',
      EXCHANGE_FAILED: 'el proveedor no aceptó el inicio de sesión o no se pudo contactar con él. Empieza de nuevo.',
      WRONG_PROVIDER: 'la respuesta llegó de un servicio distinto del que elegiste, así que no se conectó nada. Comprueba la dirección del servicio y empieza de nuevo.',
      NO_PAGE: 'Facebook no ofreció ninguna página tuya. Empieza de nuevo y marca la página en la ventana de Facebook, o crea primero una página.',
      PAGE_NOT_FOUND: 'no gestionas ninguna página con ese nombre. Empieza de nuevo y escribe el nombre de una de tus páginas. Páginas que ofreció Facebook:',
      PERSONAL_ACCOUNT: 'esta cuenta de Instagram es personal. Cámbiala a una cuenta profesional (de empresa o de creador) en la aplicación de Instagram y vuelve a conectarla.',
      other: 'no se pudo crear la conexión. Empieza de nuevo y, si vuelve a fallar, avisa al operador del servicio.',
    },
  },
};

/** The path the round cookie is scoped to: the callback's own, as the provider registration names it. */
export function connectCallbackPath(config: AimeatConfig): string {
  try {
    return new URL(callbackUrl(config)).pathname;
  } catch (err) {
    // An unparsable AIMEAT_CONNECT_REDIRECT_URI: the default path, and the operator is told.
    logger.warn('connections: the callback address does not parse; the round cookie uses the default path', { error: String(err) });
    return '/v1/connections/callback';
  }
}

/**
 * Answer one callback. The route registration (routes/connections.ts) reads the query values and the
 * last segment of the address, and hands them here, so the request's inputs are read where the route is
 * declared.
 */
export function answerConnectCallback(
  config: AimeatConfig, storage: Storage, providers: OutboundProvider[],
): (req: Request, res: Response, query: { state: string; code: string; providerError: string; iss: string; callbackTag: string }) => Promise<void> {
  return async (req, res, query) => {
    const words = CALLBACK_WORDS[resolveLocale(undefined, req.headers.cookie, req.headers['accept-language'])];
    if (!config.connectionsEnabled) {
      res.status(503);
      sendPlainText(res, words.off);
      return;
    }
    const key = requireEncryptionKey(config);
    if (!key) {
      res.status(503);
      sendPlainText(res, words.noKey);
      return;
    }
    const { state, code, providerError } = query;
    if (state) endRoundBinding(req, res, state, connectCallbackPath(config));

    if (providerError) {
      // The user pressed cancel, or the provider refused. Not our failure, and not an error page:
      // the state still needs consuming so a stale row does not sit until it expires.
      await storage.deleteVerificationNonce(state).catch((err: unknown) => {
        logger.warn('connections: could not clear the state after a provider-side refusal', { error: String(err) });
      });
      // text/plain, not the default text/html of res.send(string): providerError is unauthenticated
      // query input, and an HTML response would execute `?error=<img onerror=…>` on this node's own
      // origin (CodeQL js/reflected-xss, AI-triage 2026-08-23).
      res.status(400);
      sendPlainText(res, `${words.provider}: ${providerError}`);
      return;
    }
    if (!state || !code) {
      res.status(400);
      sendPlainText(res, words.missing);
      return;
    }

    const result = await completeAuthorization(
      { config, storage, providers, key },
      { state, code, iss: query.iss, callbackTag: query.callbackTag, ...roundCookiesOf(req, state) },
    );
    if (!result.ok) {
      // 403 for a browser the round was not bound to: the request was well formed, and this caller
      // may not finish it. Everything else is a round that cannot be finished at all.
      res.status(result.code === 'NOT_THIS_BROWSER' ? 403 : 400);
      // The person reads the cause in their language; the technical reason is the operator's.
      logger.warn('connections: an authorization round was not finished', { code: result.code, reason: result.reason });
      const why = Object.hasOwn(words.why, result.code) ? words.why[result.code as keyof typeof words.why] : words.why.other;
      sendPlainText(res, `${words.failed}: ${why}${result.offered ? ` ${result.offered}` : ''}`);
      return;
    }
    // Back to wherever the flow started, when the starter said where that was. Same-origin only, as
    // safeRedirectPath reads it: an address from the request that a browser resolves to another
    // site would make this an open redirect, so it lands on the access page instead.
    res.redirect(safeRedirectPath(result.returnUrl, '/profile#access'));
  };
}
