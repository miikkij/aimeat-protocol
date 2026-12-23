/**
 * @file atelier/commercial-i18n.js
 * @description The commercial components' own words, in the kit's three languages — the legal
 *   kinds with the reason each page exists (mirroring services/app-legal.ts LEGAL_KIND_INFO, so
 *   the words a builder sees are the words the law review produced), the readiness sentences,
 *   and the strings of the audit trail, the feedback form, the reviewer line and the marks
 *   switches. Kept beside commercial.js under the 800-line rule.
 *
 *   Each language is written in that language, not as translated English. A host overrides any
 *   of these by defining the same key under the `commercial.` prefix in i18n.use().
 * @structure STRINGS (en/fi/es) · tc(key, vars) — host override first, then this dictionary
 * @usage
 *   import { tc } from './commercial-i18n.js';
 *   tc('kind.privacy.title');
 * @version-history
 *   2026-12-23 — The approved vocabulary in the three languages.
 *   v0.39.0 — 2026-08-30 — The sample words: the badge that marks sample content and the note
 *     under a sample form, for the gallery states the Design Book wall shows.
 *   v0.38.0 — 2026-08-30 — Initial (the commercial side arrives in the kit).
 */
import { i18n, t as kitWord } from './i18n.js';

const STRINGS = {
  en: {
    'legal.title': 'The app’s legal pages',
    'legal.intro': 'These pages are the app’s own, written by its owner. The app answers for what it does; the server it runs on has its own terms, which cover the server and not this app.',
    'legal.open': 'Open',
    'legal.missing': 'Still to write',
    'legal.none': 'Not written',
    'legal.loadFailed': 'The legal pages could not be loaded.',
    'legal.readinessSells': 'This app sells something, so it answers for the sale: who is selling, on what terms, how to withdraw, how the data is handled, and how the shop can be used by everyone.',
    'legal.readinessPlain': 'A published app answers for its own terms and for the personal data it handles.',
    'legal.readinessMissing': '{n} of those pages are still to write.',
    'legal.readinessOk': 'Every recommended page exists.',
    'kind.terms.title': 'Terms of use',
    'kind.terms.why': 'The contract between the app and the person using it. Every app store asks for it; a shop or a paid tool cannot do without it.',
    'kind.privacy.title': 'Privacy notice',
    'kind.privacy.why': 'What personal data the app handles, why, for how long, who else sees it and how to reach whoever answers for it (GDPR Art. 13).',
    'kind.imprint.title': 'Imprint',
    'kind.imprint.why': 'Who is behind this app: name, address, contact, trade register where there is one.',
    'kind.refunds.title': 'Refunds and withdrawal',
    'kind.refunds.why': 'The 14-day right of withdrawal and how a refund works, for an app that sells anything.',
    'kind.accessibility.title': 'Accessibility statement',
    'kind.accessibility.why': 'How the app meets accessibility requirements. The European Accessibility Act asks this of e-commerce services.',
    'kind.cookies.title': 'Cookies and browser storage',
    'kind.cookies.why': 'What the app keeps in the browser and why, when it keeps anything beyond what running requires.',
    'kind.support.title': 'Support',
    'kind.support.why': 'How to reach whoever answers for the app.',
    'chip.pages': '{n} legal pages still to write',
    'frame.updated': 'Published by {who} for the app “{app}”. Updated {date}.',
    'frame.footer': 'This page is written and published by the app’s owner, who answers for the app and for what this page says. The server it runs on has its own terms, which cover the server and not this app.',
    'audit.title': 'Events',
    'audit.intro': 'Each event adds a row to the log. Rows are never changed.',
    'audit.empty': 'Nothing recorded yet.',
    'audit.loadFailed': 'The trail could not be read.',
    'audit.twoHands': 'Two steps open this trail: the shared place names the app in the row space, and you approve the organism:rows scope at sign-in.',
    'audit.more': 'Show {n} more',
    'feedback.title': 'Leave feedback',
    'feedback.topic': 'Topic',
    'feedback.message': 'Message',
    'feedback.contact': 'Your contact details (optional)',
    'feedback.send': 'Send',
    'feedback.sent': 'Thank you. Your message went through.',
    'feedback.failed': 'That did not go through.',
    'feedback.messageRequired': 'A message is needed.',
    'reviewer.line': 'Reviewed by {name}, who answers for this app.',
    'reviewer.lifts': 'When a named person has reviewed the content, the visible AI label is removed where the law allows it. The notice that you are interacting with an AI is never removed.',
    'reviewer.law': 'EU AI Act, Article 50',
    'marks.title': 'Marks on the published app',
    'marks.badge': 'The “publish your own app” badge',
    'marks.badgeOn': 'Shown on the published app.',
    'marks.badgeOff': 'Hidden.',
    'marks.install': 'Browser install prompt',
    'marks.installOn': 'Offered on the published app.',
    'marks.installOff': 'Hidden.',
    'marks.turnOn': 'Turn on',
    'marks.turnOff': 'Turn off',
    'marks.ownerOnly': 'Only the owner of the app can change these settings.',
    'marks.saveFailed': 'The change did not go through.',
    'sample.badge': 'Sample content',
    'sample.formNote': 'A sample. Nothing is sent from here.',
  },
  fi: {
    'legal.title': 'Sovelluksen oikeudelliset sivut',
    'legal.intro': 'Nämä sivut ovat sovelluksen omia, sen omistajan kirjoittamia. Sovellus vastaa siitä, mitä se tekee. Palvelimella, jolla se toimii, on omat ehtonsa, jotka koskevat palvelinta eivätkä tätä sovellusta.',
    'legal.open': 'Avaa',
    'legal.missing': 'Kirjoittamatta',
    'legal.none': 'Ei kirjoitettu',
    'legal.loadFailed': 'Oikeudellisia sivuja ei saatu ladattua.',
    'legal.readinessSells': 'Tämä sovellus myy jotain, joten se vastaa kaupasta: kuka myy, millä ehdoilla, miten kaupan saa purettua, miten tietoja käsitellään ja miten kauppa on kaikkien käytettävissä.',
    'legal.readinessPlain': 'Julkaistu sovellus vastaa omista ehdoistaan ja käsittelemästään henkilötiedosta.',
    'legal.readinessMissing': 'Noista sivuista {n} on vielä kirjoittamatta.',
    'legal.readinessOk': 'Kaikki suositellut sivut ovat olemassa.',
    'kind.terms.title': 'Käyttöehdot',
    'kind.terms.why': 'Sopimus sovelluksen ja sen käyttäjän välillä. Kaikki sovelluskaupat vaativat sen, ja verkkokauppa ja maksullinen työkalu tarvitsevat sen aina.',
    'kind.privacy.title': 'Tietosuojaseloste',
    'kind.privacy.why': 'Mitä henkilötietoja sovellus käsittelee, miksi, kuinka kauan, kuka muu ne näkee ja miten tavoittaa sen, joka niistä vastaa (GDPR, 13 artikla).',
    'kind.imprint.title': 'Yhteystiedot ja vastuutaho',
    'kind.imprint.why': 'Kuka tämän sovelluksen takana on: nimi, osoite, yhteystiedot, kaupparekisteri, jos sellainen on.',
    'kind.refunds.title': 'Palautukset ja peruuttaminen',
    'kind.refunds.why': '14 päivän peruuttamisoikeus ja miten palautus toimii, kun sovellus myy jotain.',
    'kind.accessibility.title': 'Saavutettavuusseloste',
    'kind.accessibility.why': 'Miten sovellus täyttää saavutettavuusvaatimukset. Esteettömyysdirektiivi vaatii tätä verkkokaupoilta.',
    'kind.cookies.title': 'Evästeet ja selaimen muisti',
    'kind.cookies.why': 'Mitä sovellus säilyttää selaimessa ja miksi, jos se säilyttää jotain muutakin kuin toimintansa vaatiman.',
    'kind.support.title': 'Tuki',
    'kind.support.why': 'Miten tavoittaa sen, joka sovelluksesta vastaa.',
    'chip.pages': '{n} oikeudellista sivua vielä kirjoittamatta',
    'frame.updated': 'Julkaisija {who}, sovellukselle ”{app}”. Päivitetty {date}.',
    'frame.footer': 'Tämän sivun on kirjoittanut ja julkaissut sovelluksen omistaja, joka vastaa sovelluksesta ja tämän sivun sisällöstä. Palvelimella, jolla sovellus toimii, on omat ehtonsa, jotka koskevat palvelinta eivätkä tätä sovellusta.',
    'audit.title': 'Tapahtumat',
    'audit.intro': 'Jokaisesta tapahtumasta lisätään lokiin rivi. Rivejä ei muuteta jälkikäteen.',
    'audit.empty': 'Ei vielä kirjauksia.',
    'audit.loadFailed': 'Lokia ei saatu luettua.',
    'audit.twoHands': 'Tämän lokin avaa kaksi vaihetta: yhteinen paikka nimeää sovelluksen rivitilaansa, ja sinä hyväksyt organism:rows-oikeuden kirjautuessasi.',
    'audit.more': 'Näytä {n} lisää',
    'feedback.title': 'Anna palautetta',
    'feedback.topic': 'Aihe',
    'feedback.message': 'Viesti',
    'feedback.contact': 'Yhteystietosi (valinnainen)',
    'feedback.send': 'Lähetä',
    'feedback.sent': 'Kiitos. Viestisi meni perille.',
    'feedback.failed': 'Lähetys epäonnistui.',
    'feedback.messageRequired': 'Viesti tarvitaan.',
    'reviewer.line': 'Tarkistanut {name}, joka vastaa tästä sovelluksesta.',
    'reviewer.lifts': 'Kun nimetty ihminen on tarkistanut sisällön, näkyvä tekoälymerkintä poistetaan siellä, missä laki sen sallii. Ilmoitusta siitä, että keskustelet tekoälyn kanssa, ei poisteta koskaan.',
    'reviewer.law': 'EU:n tekoälyasetus, 50 artikla',
    'marks.title': 'Merkit julkaistussa sovelluksessa',
    'marks.badge': '”Julkaise oma sovellus” -merkki',
    'marks.badgeOn': 'Näkyy julkaistussa sovelluksessa.',
    'marks.badgeOff': 'Piilotettu.',
    'marks.install': 'Selaimen asennusehdotus',
    'marks.installOn': 'Tarjotaan julkaistussa sovelluksessa.',
    'marks.installOff': 'Piilotettu.',
    'marks.turnOn': 'Ota käyttöön',
    'marks.turnOff': 'Poista käytöstä',
    'marks.ownerOnly': 'Vain sovelluksen omistaja voi muuttaa näitä asetuksia.',
    'marks.saveFailed': 'Muutos epäonnistui.',
    'sample.badge': 'Esimerkkisisältö',
    'sample.formNote': 'Esimerkki. Täältä ei lähetetä mitään.',
  },
  es: {
    'legal.title': 'Páginas legales de la aplicación',
    'legal.intro': 'Estas páginas son de la propia aplicación, escritas por su propietario. La aplicación responde por lo que hace. El servidor donde funciona tiene sus propios términos, que cubren el servidor y no esta aplicación.',
    'legal.open': 'Abrir',
    'legal.missing': 'Por escribir',
    'legal.none': 'Sin escribir',
    'legal.loadFailed': 'No se pudieron cargar las páginas legales.',
    'legal.readinessSells': 'Esta aplicación vende algo, así que responde por la venta: quién vende, con qué condiciones, cómo desistir, cómo se tratan los datos y cómo puede usar la tienda todo el mundo.',
    'legal.readinessPlain': 'Una aplicación publicada responde por sus propios términos y por los datos personales que maneja.',
    'legal.readinessMissing': 'De esas páginas, {n} siguen por escribir.',
    'legal.readinessOk': 'Todas las páginas recomendadas existen.',
    'kind.terms.title': 'Condiciones de uso',
    'kind.terms.why': 'El contrato entre la aplicación y la persona que la usa. Todas las tiendas de aplicaciones lo piden, y una tienda o una herramienta de pago siempre lo necesita.',
    'kind.privacy.title': 'Aviso de privacidad',
    'kind.privacy.why': 'Qué datos personales maneja la aplicación, por qué, cuánto tiempo, quién más los ve y cómo llegar a quien responde por ello (art. 13 del RGPD).',
    'kind.imprint.title': 'Aviso legal',
    'kind.imprint.why': 'Quién está detrás de esta aplicación: nombre, dirección, contacto, registro mercantil si lo hay.',
    'kind.refunds.title': 'Devoluciones y desistimiento',
    'kind.refunds.why': 'El derecho de desistimiento de 14 días y cómo funciona una devolución, para una aplicación que vende algo.',
    'kind.accessibility.title': 'Declaración de accesibilidad',
    'kind.accessibility.why': 'Cómo cumple la aplicación los requisitos de accesibilidad. La ley europea de accesibilidad lo pide al comercio electrónico.',
    'kind.cookies.title': 'Cookies y almacenamiento del navegador',
    'kind.cookies.why': 'Qué guarda la aplicación en el navegador y por qué, cuando guarda algo más de lo que su funcionamiento exige.',
    'kind.support.title': 'Soporte',
    'kind.support.why': 'Cómo llegar a quien responde por la aplicación.',
    'chip.pages': '{n} páginas legales siguen por escribir',
    'frame.updated': 'Publicado por {who} para la aplicación “{app}”. Actualizado {date}.',
    'frame.footer': 'Esta página la escribe y publica el propietario de la aplicación, que responde por la aplicación y por lo que dice esta página. El servidor donde funciona tiene sus propios términos, que cubren el servidor y no esta aplicación.',
    'audit.title': 'Eventos',
    'audit.intro': 'Cada evento agrega una fila al registro. Las filas no se modifican.',
    'audit.empty': 'Todavía no hay registros.',
    'audit.loadFailed': 'El registro no se pudo leer.',
    'audit.twoHands': 'Este registro lo abren dos pasos: el lugar compartido nombra la aplicación en su espacio de filas, y tú apruebas el permiso organism:rows al iniciar sesión.',
    'audit.more': 'Mostrar {n} más',
    'feedback.title': 'Deja tu opinión',
    'feedback.topic': 'Tema',
    'feedback.message': 'Mensaje',
    'feedback.contact': 'Tus datos de contacto (opcional)',
    'feedback.send': 'Enviar',
    'feedback.sent': 'Gracias. Tu mensaje llegó.',
    'feedback.failed': 'No se pudo enviar.',
    'feedback.messageRequired': 'Hace falta un mensaje.',
    'reviewer.line': 'Revisado por {name}, que responde por esta aplicación.',
    'reviewer.lifts': 'Cuando una persona identificada revisó el contenido, la etiqueta visible de IA se quita donde la ley lo permite. El aviso de que interactúas con una IA no se quita nunca.',
    'reviewer.law': 'Reglamento europeo de IA, artículo 50',
    'marks.title': 'Marcas en la aplicación publicada',
    'marks.badge': 'La insignia “publica tu propia aplicación”',
    'marks.badgeOn': 'Se muestra en la aplicación publicada.',
    'marks.badgeOff': 'Oculta.',
    'marks.install': 'Aviso de instalación del navegador',
    'marks.installOn': 'Se ofrece en la aplicación publicada.',
    'marks.installOff': 'Oculta.',
    'marks.turnOn': 'Activar',
    'marks.turnOff': 'Desactivar',
    'marks.ownerOnly': 'Solo el propietario de la aplicación puede cambiar esta configuración.',
    'marks.saveFailed': 'El cambio no se aplicó.',
    'sample.badge': 'Contenido de muestra',
    'sample.formNote': 'Una muestra. Desde aquí no se envía nada.',
  },
};

/**
 * The commercial components' lookup: the host may override any key by defining
 * `commercial.<key>` through i18n.use(); otherwise this dictionary answers in the platform
 * language, falling back to English, then to the key.
 * @param {string} key
 * @param {Record<string, any>} [vars]
 * @returns {string}
 */
export function tc(key, vars) {
  const hosted = kitWord('commercial.' + key, vars);
  if (hosted !== 'commercial.' + key) return hosted;
  const lang = i18n.lang();
  const table = /** @type {Record<string, string>} */ (
    (STRINGS[/** @type {'en'|'fi'|'es'} */ (lang)] || STRINGS.en));
  const text = table[key] || STRINGS.en[key] || key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, function (whole, name) {
    return vars[name] == null ? whole : String(vars[name]);
  });
}
