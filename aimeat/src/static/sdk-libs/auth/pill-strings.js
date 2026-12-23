/**
 * @file auth/pill-strings.js
 * @description The login pill's OWN labels, in the languages the node ships. The pill draws the
 *   language switch, so it is the one widget on the page that always knows which language the reader
 *   chose; before this it rendered "logged in / Logout" in English underneath a Spanish page, because
 *   the labels defaulted to English literals and only the SPA ever passed `opts.i18n`. Every app that
 *   declares `aimeat-locales` now gets the pill in the reader's language without passing anything.
 *
 *   Why a table rather than a fetch: locales/en.json is 479 kB, and loading half a megabyte on every
 *   app page for eleven words is not a trade worth making. These eleven strings are the pill cluster's
 *   entire vocabulary.
 *
 *   The English column matches `modal.*` in locales/en.json where a key exists there, EXCEPT
 *   `signInBtn`: the pill's button keeps the heart and the shorter wording it has always had, because
 *   it sits in a header row rather than in the modal. `federated`, `manageAccess`, `account` and
 *   `pageSettings` are pill-only and live here alone.
 * @structure PILL_STRINGS (en/fi/es) · pillStrings(lang)
 * @usage import { pillStrings } from './pill-strings.js';
 *   const i = Object.assign({}, pillStrings(lang), opts.i18n);   // a caller's strings always win
 * @version-history
 *   2026-12-23 — The approved vocabulary in the three languages.
 *   v1.7.1 — 2026-12-22 — `fixedRegister` says that the page has a light mode only. It is the disabled
 *     button's name, and "This register keeps its own light" told a screen reader user nothing.
 *   v1.7.0 — 2026-12-12 — `consentBtn`: the signed-out button of an updated app that asks for a new
 *     permission ("Hyväksy uusi oikeus"), in place of "Kirjaudu".
 *   v1.6.0 — 2026-12-02 — The popup's first lines: the account's email and whether it is confirmed
 *     (`whoEmail`, `whoUnconfirmed`, `whoNoEmail`).
 *   v1.5.0 — 2026-11-07 — The words of the pill's AI state (ai-state.js): the light, the bolt and its
 *     popup, and of the one-button light/dark switch (`toDark`, `toLight`).
 *   v1.4.0 — 2026-11-04 — `homeSettings`: where the name goes on a page that makes it a link, with the
 *     words of `home.settings.open` in locales/.
 *   v1.3.0 — 2026-09-24 — Themes & Styles: `lookThemes` and `lookStyles` name the picker's two groups,
 *     `styleLightOnly` and `styleDarkOnly` say why light/dark stands down for a style with one mode.
 *     `themeLabel` names the light/dark group "Light or dark": "theme" is the whole look now, one word
 *     for one thing. `lookStyles` says "Styles in this theme", because the built-in theme and its
 *     first style are both called AIMEAT; `modeOnly` is the word beside the kept mode's icon.
 *   v1.2.0 — 2026-09-13 — `pageSettings`: the name of the button a signed-out pill folds its
 *     language, light/dark and palette controls behind on a phone. The settled word in each
 *     language (Settings, Asetukset, Ajustes).
 *   v1.1.0 — 2026-09-05 — `fixedRegister`: what the light/dark control says on a page that keeps
 *     its own palette (a genre body), where the switch now stands down instead of doing nothing.
 *   v1.0.0 — 2026-08-13 — Initial. Born from a Spanish CADENCE showing an English "Logout".
 */

export var PILL_STRINGS = {
  en: {
    loggedIn: 'logged in', logoutBtn: 'Log out', signInBtn: '❤️ Sign In', account: 'Account',
    consentBtn: '❤️ Allow new permission',
    federated: 'Federated', manageAccess: 'Manage permissions',
    lightMode: 'Light mode', darkMode: 'Dark mode', themeLabel: 'Light or dark',
    autoMode: 'Automatic: follows your device', autoShort: 'Auto',
    fixedRegister: 'This page has a light mode only',
    styleLightOnly: 'This style has a light mode only', styleDarkOnly: 'This style has a dark mode only',
    lookThemes: 'Themes', lookStyles: 'Styles in this theme', modeOnly: 'only',
    chooseLook: 'Choose look', switchLanguage: 'Language', pageSettings: 'Settings',
    homeSettings: 'Home settings',
    toDark: 'Switch to dark', toLight: 'Switch to light',
    aiOn: 'Your AI is connected', aiOff: 'No AI connected yet', aiAgents: 'Agents: {n}',
    aiLatest: 'Last active: {name}', aiChat: 'The chat here is ready', aiConnect: 'Connect your AI',
    aiShow: 'Show connections', aiOwnStill: 'Your connected AI still works on its own subscription.',
    powerName: 'AI power', powerOk: 'AI power available', powerOver: "Today's limit is reached",
    powerNone: 'No AI power here', powerLeft: '{left} left today. Daily limit {limit}.',
    powerLeftNode: '{left} of your AI allowance left.', powerLow: 'Running low.',
    payerOwn: 'You pay with your own key.', payerNode: 'This server pays.', payerAgent: "The agent's own key pays.",
    canHead: 'Available now', needHead: 'Used by this app',
    capVision: 'Read pictures', capImage: 'Make pictures',
    capTranscription: 'Speech to text', capSpeech: 'Text to speech',
    capOn: 'On', capOff: 'Off', aiSettings: 'AI settings',
    needRole: "Bind this app's AI roles in your AI settings.",
    whoEmail: 'Email: {email}', whoUnconfirmed: 'not confirmed', whoNoEmail: 'Email: none yet',
  },
  fi: {
    loggedIn: 'kirjautuneena', logoutBtn: 'Kirjaudu ulos', signInBtn: '❤️ Kirjaudu', account: 'Tili',
    consentBtn: '❤️ Hyväksy uusi oikeus',
    federated: 'Federoitu', manageAccess: 'Hallitse oikeuksia',
    lightMode: 'Vaalea tila', darkMode: 'Tumma tila', themeLabel: 'Vaalea tai tumma',
    autoMode: 'Automaattinen: seuraa laitteesi asetusta', autoShort: 'Auto',
    fixedRegister: 'Tällä sivulla on vain vaalea tila',
    styleLightOnly: 'Tällä tyylillä on vain vaalea tila', styleDarkOnly: 'Tällä tyylillä on vain tumma tila',
    lookThemes: 'Teemat', lookStyles: 'Tämän teeman tyylit', modeOnly: 'vain',
    chooseLook: 'Valitse ulkoasu', switchLanguage: 'Kieli', pageSettings: 'Asetukset',
    homeSettings: 'Kodin asetukset',
    toDark: 'Vaihda tummaan', toLight: 'Vaihda vaaleaan',
    aiOn: 'Tekoälysi on yhdistetty', aiOff: 'Tekoälyä ei ole vielä yhdistetty', aiAgents: 'Agentteja: {n}',
    aiLatest: 'Viimeksi käytössä: {name}', aiChat: 'Tämän palvelimen chat on valmis', aiConnect: 'Yhdistä tekoäly',
    aiShow: 'Näytä yhteydet', aiOwnStill: 'Yhdistetty tekoälysi toimii silti omalla tilauksellaan.',
    powerName: 'Tekoälyvirta', powerOk: 'Tekoälyvirtaa on', powerOver: 'Päivän raja on täynnä',
    powerNone: 'Tekoälyvirtaa ei ole', powerLeft: '{left} jäljellä tänään. Päivän raja on {limit}.',
    powerLeftNode: 'Tekoälysaldoasi on jäljellä {left}.', powerLow: 'Virta on vähissä.',
    payerOwn: 'Maksat omalla avaimellasi.', payerNode: 'Tämä palvelin maksaa.', payerAgent: 'Agentin oma avain maksaa.',
    canHead: 'Käytettävissä nyt', needHead: 'Sovelluksen käytössä',
    capVision: 'Kuvan tulkinta', capImage: 'Kuvien teko',
    capTranscription: 'Kuuntelu (puhe tekstiksi)', capSpeech: 'Puhe (teksti ääneksi)',
    capOn: 'Käytössä', capOff: 'Ei käytössä', aiSettings: 'Tekoälyasetukset',
    needRole: 'Kytke tämän sovelluksen tekoälyroolit tekoälyasetuksissa.',
    whoEmail: 'Sähköposti: {email}', whoUnconfirmed: 'ei vahvistettu', whoNoEmail: 'Sähköposti: ei vielä',
  },
  es: {
    loggedIn: 'sesión iniciada', logoutBtn: 'Cerrar sesión', signInBtn: '❤️ Iniciar sesión', account: 'Cuenta',
    consentBtn: '❤️ Aceptar permiso nuevo',
    federated: 'Federado', manageAccess: 'Gestionar permisos',
    lightMode: 'Modo claro', darkMode: 'Modo oscuro', themeLabel: 'Claro u oscuro',
    autoMode: 'Automático: sigue el ajuste de tu dispositivo', autoShort: 'Auto',
    fixedRegister: 'Esta página solo tiene modo claro',
    styleLightOnly: 'Este estilo solo tiene modo claro', styleDarkOnly: 'Este estilo solo tiene modo oscuro',
    lookThemes: 'Temas', lookStyles: 'Estilos de este tema', modeOnly: 'solo',
    chooseLook: 'Elige el aspecto', switchLanguage: 'Idioma', pageSettings: 'Configuración',
    homeSettings: 'Configuración de Inicio',
    toDark: 'Cambiar a oscuro', toLight: 'Cambiar a claro',
    aiOn: 'Tu IA está conectada', aiOff: 'Aún no hay ninguna IA conectada', aiAgents: 'Agentes: {n}',
    aiLatest: 'Activa por última vez: {name}', aiChat: 'El chat de este servidor está listo', aiConnect: 'Conecta tu IA',
    aiShow: 'Ver conexiones', aiOwnStill: 'Tu IA conectada sigue funcionando con su propia suscripción.',
    powerName: 'Energía de IA', powerOk: 'Hay energía de IA', powerOver: 'Se alcanzó el límite de hoy',
    powerNone: 'No hay energía de IA aquí', powerLeft: 'Quedan {left} hoy. Límite diario: {limit}.',
    powerLeftNode: 'Te quedan {left} de tu saldo de IA.', powerLow: 'Queda poca.',
    payerOwn: 'Pagas con tu propia clave.', payerNode: 'Paga este servidor.', payerAgent: 'Paga la clave propia del agente.',
    canHead: 'Disponible ahora', needHead: 'Usado por esta aplicación',
    capVision: 'Leer imágenes', capImage: 'Crear imágenes',
    capTranscription: 'Escuchar (voz a texto)', capSpeech: 'Hablar (texto a voz)',
    capOn: 'Activo', capOff: 'Inactivo', aiSettings: 'Configuración de IA',
    needRole: 'Vincula los roles de IA de esta aplicación en tu configuración de IA.',
    whoEmail: 'Correo: {email}', whoUnconfirmed: 'sin confirmar', whoNoEmail: 'Correo: aún ninguno',
  },
};

/** The pill's labels for one language, falling back to English per key. */
export function pillStrings(lang) {
  var base = PILL_STRINGS.en;
  var over = PILL_STRINGS[lang] || {};
  var out = {};
  for (var k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = over[k] || base[k];
  return out;
}
