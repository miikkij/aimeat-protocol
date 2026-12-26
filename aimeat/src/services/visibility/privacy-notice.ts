/**
 * @file src/services/visibility/privacy-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The paragraph of the privacy policy about account holders' own analytics, shown only
 *   while at least one account holder on this node uses Microsoft Clarity or Google Analytics on
 *   the pages they publish (Jouni, 2026-10-11), and the section one app's own privacy notice gets
 *   while that app carries such a tag (Jouni, 2026-12-23).
 *
 *   WHY IT IS CONDITIONAL. The policy says the service's own pages use no third-party analytics, and
 *   that stays true. What can change is whether an app or a page somebody published here carries
 *   its owner's analytics. A paragraph about that on a node where nobody does it would describe
 *   processing that does not happen; left out on a node where somebody does, the policy would be
 *   silent about a third party a visitor can meet. So the node writes it when it applies.
 *
 *   THE APP'S OWN NOTICE. An owner sets a tag once and it goes on every app they have, also on those
 *   whose privacy notice was written before the tag and says nothing of it. The node adds the tag, so
 *   the node knows; it writes the section when the page is served, after the owner's text, and leaves
 *   out a service the owner's text names. Nothing is stored in the owner's document, so the section
 *   goes when the tag, the app's switch (marks.analytics) or the node's switch goes.
 *
 *   It names only the services in use, and it is plain HTML for the policy page's template
 *   ({{ownerAnalyticsNotice}} in public/privacy*.html, routes/portal.ts templateVars).
 * @structure ownerAnalyticsNotice(locale, nodeName, inUse) · appAnalyticsNotice(locale, inUse, banner) ·
 *   appAnalyticsNoticeFor(storage, config, app, kind, doc, locale)
 * @usage vars.ownerAnalyticsNotice = ownerAnalyticsNotice(locale, nodeName, tagsInUseOnNode())
 * @version-history
 *   v1.1.1 — 2026-12-26 — A `$` in the node's name is written as it is (security review portion 77).
 *   v1.1.0 — 2026-12-23 — The section of an app's own privacy notice (appAnalyticsNotice, appAnalyticsNoticeFor).
 *   v1.0.0 — 2026-10-11 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppLegalDoc, AppLegalKind, AppRecord } from '../../storage/types/apps.js';
import { escapeHtml } from '../../utils/html-escape.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { appAnalyticsOn, tagsActive } from './analytics-tags.js';
import { cachedVisibilitySettings, type TagsInUse } from './visibility-settings.js';

type Lang = 'en' | 'fi' | 'es';

const TEXT: Record<Lang, {
  title: string; and: string;
  /** {node}, {services}, {where} are filled in. */
  body: string;
  clarity: string;
  where: [string, string];
  end: string;
}> = {
  en: {
    title: 'Apps and pages that account holders publish.',
    and: 'and',
    body: 'An account holder can add their own analytics to the apps, the portfolio and the company page they publish on {node}. At least one account holder uses {services} now. Such a page shows a cookie banner that names the service, and the service loads only after you accept analytics on that page.',
    clarity: 'Microsoft Clarity records how you use the page: your clicks, your scrolling and a replay of your visit.',
    where: ['Microsoft', 'Google'],
    end: 'The data goes to that account holder\'s own account at {where}, and that account holder is responsible for it. The service\'s cookies stay on that page\'s own address. You can change your choice at any time with the cookie mark at the bottom of the page. A browser that sends Global Privacy Control gets none of these services.',
  },
  fi: {
    title: 'Tilinhaltijoiden julkaisemat sovellukset ja sivut.',
    and: 'ja',
    body: 'Tilinhaltija voi lisätä oman analytiikkansa sovelluksiin, portfolioon ja yrityssivuun, jotka hän julkaisee palvelussa {node}. Ainakin yksi tilinhaltija käyttää nyt näitä palveluja: {services}. Tällainen sivu näyttää evästebannerin, joka nimeää palvelun, ja palvelu latautuu vasta, kun hyväksyt analytiikan sillä sivulla.',
    clarity: 'Microsoft Clarity tallentaa, miten käytät sivua: klikkauksesi, vierityksesi ja käyntisi toiston.',
    where: ['Microsoftille', 'Googlelle'],
    end: 'Tiedot menevät {where} kyseisen tilinhaltijan omalle tilille, ja tilinhaltija vastaa niistä. Palvelun evästeet pysyvät kyseisen sivun omassa osoitteessa. Voit muuttaa valintaasi milloin tahansa sivun alareunan evästemerkistä. Selain, joka lähettää Global Privacy Control -signaalin, ei saa näistä palveluista yhtäkään.',
  },
  es: {
    title: 'Aplicaciones y páginas que publican los titulares de cuentas.',
    and: 'y',
    body: 'El titular de una cuenta puede agregar su propia analítica a las aplicaciones, el portafolio y la página de empresa que publica en {node}. Al menos un titular usa ahora {services}. Una página así muestra un aviso de cookies que nombra el servicio, y el servicio se carga solo después de que aceptes la analítica en esa página.',
    clarity: 'Microsoft Clarity registra cómo usas la página: tus clics, tu desplazamiento y una repetición de tu visita.',
    where: ['Microsoft', 'Google'],
    end: 'Los datos van a la cuenta propia de ese titular en {where}, y ese titular es responsable de ellos. Las cookies del servicio se quedan en la dirección propia de esa página. Puedes cambiar tu elección cuando quieras con la marca de cookies al pie de la página. Un navegador que envía Global Privacy Control no recibe ninguno de estos servicios.',
  },
};

/** The section of one app's notice: with the node's cookie banner on (`asks`, `back`) or off (`atOnce`). */
const APP_TEXT: Record<Lang, {
  title: string; intro: string; asks: string; atOnce: string; clarity: string; end: string; back: string; by: string;
}> = {
  en: {
    title: 'Measuring visits',
    intro: 'The publisher of this app measures its visits with {services}.',
    asks: 'When you open the app, a cookie notice asks for your permission, and the service loads only after you accept analytics.',
    atOnce: 'The service loads when you open the app.',
    clarity: 'Microsoft Clarity records how you use the app: your clicks, your scrolling and a replay of your visit.',
    end: 'The data goes to the publisher\'s own account at {where}, and the publisher is responsible for it. The service\'s cookies stay on this app\'s own address. If your browser sends Global Privacy Control, your visit is not measured.',
    back: 'You can change your choice at any time with the cookie mark at the bottom of the app.',
    by: 'The server this app runs on added this section, because the text above does not name the service.',
  },
  fi: {
    title: 'Käyntien mittaus',
    intro: 'Sovelluksen julkaisija mittaa sovelluksen käyntejä. Käytössä on {services}.',
    asks: 'Kun avaat sovelluksen, evästebanneri kysyy sinulta luvan. Mittaus alkaa vasta, kun hyväksyt analytiikan.',
    atOnce: 'Mittaus alkaa heti, kun avaat sovelluksen.',
    clarity: 'Microsoft Clarity tallentaa, miten käytät sovellusta: klikkauksesi, vierityksesi ja tallenteen, josta käyntisi voi katsoa uudelleen.',
    end: 'Tiedot menevät {where} julkaisijan omalle tilille, ja julkaisija vastaa niistä. Palvelun evästeet pysyvät tämän sovelluksen omassa osoitteessa. Jos selaimesi lähettää Global Privacy Control -signaalin, käyntiäsi ei mitata.',
    back: 'Voit muuttaa valintaasi milloin tahansa sovelluksen alareunan evästemerkistä.',
    by: 'Palvelin, jolla sovellus toimii, lisäsi tämän kohdan, koska yllä oleva teksti ei nimeä palvelua.',
  },
  es: {
    title: 'Medición de visitas',
    intro: 'Quien publica esta aplicación mide sus visitas con {services}.',
    asks: 'Al abrir la aplicación, un aviso de cookies te pide permiso, y el servicio se carga solo después de que aceptes la analítica.',
    atOnce: 'El servicio se carga al abrir la aplicación.',
    clarity: 'Microsoft Clarity registra cómo usas la aplicación: tus clics, tu desplazamiento y una repetición de tu visita.',
    end: 'Los datos van a la cuenta propia de quien publica la aplicación en {where}, y esa persona u organización responde por ellos. Las cookies del servicio se quedan en la dirección propia de esta aplicación. Si tu navegador envía Global Privacy Control, tu visita no se mide.',
    back: 'Puedes cambiar tu elección cuando quieras con la marca de cookies al pie de la aplicación.',
    by: 'El servidor donde funciona esta aplicación agregó esta sección, porque el texto anterior no nombra el servicio.',
  },
};

const joined = (parts: string[], and: string): string => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} ${and} ${parts[parts.length - 1]}` : parts[0] ?? '');

const langOf = (locale: string): Lang => (locale in TEXT ? locale : 'en') as Lang;

/** The names of the services in use, and who gets the data, as the language joins them. */
function named(lang: Lang, inUse: TagsInUse): { services: string; where: string } {
  const t = TEXT[lang];
  return {
    services: joined([inUse.clarity ? 'Microsoft Clarity' : '', inUse.ga4 ? 'Google Analytics' : ''].filter(Boolean), t.and),
    where: joined([inUse.clarity ? t.where[0] : '', inUse.ga4 ? t.where[1] : ''].filter(Boolean), t.and),
  };
}

/** The paragraph, or '' when no account holder on this node uses an analytics service. */
export function ownerAnalyticsNotice(locale: string, nodeName: string, inUse: TagsInUse): string {
  if (!inUse.clarity && !inUse.ga4) return '';
  const lang = langOf(locale);
  const t = TEXT[lang];
  const { services, where } = named(lang, inUse);
  const body = t.body.replace('{node}', () => escapeHtml(nodeName)).replace('{services}', services);
  return `<p><strong>${t.title}</strong> ${body}${inUse.clarity ? ` ${t.clarity}` : ''} ${t.end.replace('{where}', where)}</p>`;
}

/** The section of one app's privacy notice, or '' when there is no service to tell about. */
export function appAnalyticsNotice(locale: string, inUse: TagsInUse, banner: boolean): string {
  if (!inUse.clarity && !inUse.ga4) return '';
  const lang = langOf(locale);
  const t = APP_TEXT[lang];
  const { services, where } = named(lang, inUse);
  const parts = [
    t.intro.replace('{services}', services), banner ? t.asks : t.atOnce, inUse.clarity ? t.clarity : '',
    t.end.replace('{where}', where), banner ? t.back : '',
  ].filter(Boolean);
  return `<section lang="${lang}" data-aimeat-analytics-notice><h2>${t.title}</h2><p>${parts.join(' ')}</p><p>${t.by}</p></section>`;
}

/** The product's name with its capital, so the ordinary word "clarity" in a sentence is not it. */
const NAMES_CLARITY = /Clarity|clarity\.ms/;
const NAMES_GA4 = /google analytics|\bGA4\b/i;

/**
 * The section for the page a reader opens: only on the privacy notice, only while this app is served
 * with one of its owner's tags, and only for a service the notice does not name. Never throws: the
 * owner's page is served without the section rather than not served.
 */
export async function appAnalyticsNoticeFor(
  storage: Storage, config: AimeatConfig, app: Pick<AppRecord, 'ownerGaii' | 'filename' | 'manifest'>,
  kind: AppLegalKind, doc: AppLegalDoc, locale: string,
): Promise<string> {
  if (kind !== 'privacy' || doc.format === 'url' || !appAnalyticsOn(app.manifest)) return '';
  try {
    const s = await cachedVisibilitySettings(storage, ownerGhiiOf(app.ownerGaii));
    if (!tagsActive(config, s)) return '';
    return appAnalyticsNotice(locale, {
      clarity: !!s.clarityProjectId && !NAMES_CLARITY.test(doc.content),
      ga4: !!s.ga4MeasurementId && !NAMES_GA4.test(doc.content),
    }, config.cookieConsentEnabled === true);
  } catch (e) {
    logger.warn('visibility: the analytics section of an app\'s privacy notice could not be written', { app: app.filename, error: String(e) });
    return '';
  }
}
