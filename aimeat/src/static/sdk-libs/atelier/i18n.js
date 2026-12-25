/**
 * @file atelier/i18n.js
 * @description Translation for the aimeat-atelier kit's OWN handful of strings, and the merge
 *   point for the host's. The kit ships English, Finnish and Spanish for the words it puts on
 *   screen itself (Loading, Retry, Nothing here yet, …); everything else — every label in your
 *   app — comes from the host, because the kit has no idea what your things are called.
 *
 *   Each language is written in that language, not as translated English.
 *
 *   It follows the PLATFORM language choice rather than inventing a second one: the current
 *   language is resolved by _core/lang.js (pageLang), the same resolver AIMEAT.auth.getLang() uses:
 *   ?lang=, the `aimeat-lang` storage key, the cookie, then the browser, kept to the page's
 *   declared languages when it declares two or more. It re-renders on the platform's
 *   `aimeat-lang-change` event. There is no language switch in this kit — the login pill has one.
 *   The language it draws in goes on <html lang> at load and on every change (markPage), when the
 *   page declares that language or, declaring none, the person chose it.
 * @structure BASE (en/fi/es) · KIT_KEYS · declared/chosen/markPage · lang/setLang · use(dict) · t(key, vars) · onChange
 * @usage  AIMEAT.atelier.i18n.use({ fi: { addTask: 'Lisää tehtävä' }, en: { addTask: 'Add task' } });
 *         AIMEAT.atelier.i18n.t('addTask');
 * @version-history
 *   2026-12-23 — The approved vocabulary in the three languages.
 *   v0.18.0 — 2026-12-21 — signInAction, consentAction and consentAskSeeFirst (en/fi/es): the sign-in
 *     card's own button and its words; signInHint and consentAskHint, which sent the person to the
 *     account button in the corner, are gone. English signIn says "Sign in", the word the button uses.
 *   v0.17.0 — 2026-12-12 — consentAsk and consentAskHint (en/fi/es): the shell's card when an updated
 *     app asks for a new permission, in place of the sign-in words.
 *   v0.16.1 — 2026-12-07 — promptNoJson says "no JSON" (en/fi/es): an array is accepted too now.
 *   v0.16.0 — 2026-11-22 — aideShowAgain and aideSuggests (en/fi/es): the aide lights the places it
 *     tells the person to press, and the button that does what it proposes (tour.js point()).
 *   v0.15.0 — 2026-11-21 — use(dict, { kit: false }) keeps an app's words to the app: i18n.t() reads
 *     them and the kit's components never do, so an app key named like a kit word ("chosen") no
 *     longer replaces it. A plain use() that rewords a kit word warns once per word, and
 *     use(dict, { kit: true }) rewords on purpose without the warning. The kit's own lookup is `t`.
 *   v0.14.0 — 2026-10-11 — pacingAmount (en/fi/es): an amount in morsels where a price would stand,
 *     "pacing {amount}" / "kulutus {amount}" / "{amount} de ritmo". A morsel paces use; it is not a price.
 *   v0.13.1 — 2026-10-05 — The language comes from _core/lang.js, the one resolver (secaudit 2026-10, M7).
 *   v0.13.0 — 2026-10-05 — fillFirst and formIncomplete (en/fi/es): the line under a held button
 *     that names the fields still missing (form gate).
 *   v0.12.1 — 2026-10-04 — delegateDeclined (en/fi/es): the agent refused the delegated task.
 *   v0.12.0 — 2026-10-01 — The words of crew, palette, compare and tour (en/fi/es): crewLive (the
 *     count of who is here now), paletteLabel, palettePlaceholder, paletteEmpty, compareLabel and
 *     tourSkip; the tour's Next and Done use the existing next and done. English is the text those
 *     parts drew before.
 *   v0.11.0 — 2026-10-01 — The shop and flow parts' words (en/fi/es): priceTable (price*), cart
 *     (cart*), checkout (co*), thread (thread*), sortable, notices, facets, the calendar's weekday
 *     names (wd0 to wd6), yesterday and earlier. English is the text those parts drew before.
 *     KIT_KEYS exports the key list per language for the parity test.
 *   v0.10.0 — 2026-10-01 — morsels and morsel1 (en/fi/es): the word after a morsel count in the
 *     price parts. Finnish says murunen (1 murunen, {n} murusta), the word the locales use (Jouni,
 *     2026-10-01); English and Spanish say morsels.
 *   v0.9.0 — 2026-10-01 — markPage: <html lang> follows the kit's language from the first paint.
 *     Nothing in the kit set it, so the Design Book preview drew Finnish under lang="en".
 *   v0.8.0 — 2026-09-29 — promptLine1 (en/fi/es): the prompt panel says "1 line", not "1 lines".
 *   v0.7.0 — 2026-09-29 — The prompt panel's words (en/fi/es): its two steps, copy, show and hide,
 *     the paste box, the apply button and the refusal when no JSON object is in the answer.
 *   v0.6.0 — 2026-09-28 — working and done (en/fi/es): what the state button's status says to a
 *     screen reader while the work runs and when it has finished.
 *   v0.5.0 — 2026-09-28 — The workbench pieces' words (en/fi/es): chosen, now, ofTotal and the
 *     five check states a screen reader hears before a tile's title.
 *   v0.4.0 — 2026-09-05 — ambient, ambientOff, ambientCalm, ambientFull (en/fi/es): the weather
 *     switch's name and its three levels, each language composed as itself.
 *   v0.3.0 — 2026-09-02 — lessMotion (en/fi/es): the label of the bar's less-motion switch.
 *   v0.2.1 — 2026-08-28 — copilot* keys become aide* (the component was renamed before any app
 *     uses it), visible titles per language: Aide / Apuri / Ayudante.
 *   v0.2.0 — 2026-08-28 — The aide's words (title, notice, no-AI state, run/confirm) and the
 *     explain-screen title, in all three languages (TARGET-074 phase 6).
 *   v0.1.1 — 2026-08-28 — +signInHint, the shell's default hint on the designed sign-in state.
 *   v0.1.0 — 2026-08-27 — Initial (TARGET-074 phase 1, slice 1).
 */
import { pageLang, storedLang, writeLang } from '../_core/lang.js';

/** The kit's own strings. A host dictionary of the same shape is merged over this. */
const BASE = {
  en: {
    loading: 'Loading…',
    lessMotion: 'Less motion',
    ambient: 'Ambient',
    ambientOff: 'Off',
    ambientCalm: 'Calm',
    ambientFull: 'Full',
    ready: 'Ready.',
    retry: 'Try again',
    close: 'Close',
    back: 'Back',
    cancel: 'Cancel',
    save: 'Save',
    confirm: 'Confirm',
    search: 'Search',
    menu: 'Menu',
    more: 'More',
    open: 'Open',
    empty: 'Nothing here yet',
    emptyHint: 'What you add will appear here.',
    noResults: 'Nothing matched',
    noResultsHint: 'Try a different word.',
    loadFailed: 'Loading failed',
    loadFailedHint: 'Check your connection and try again.',
    signIn: 'Sign in to continue.',
    signInAction: 'Sign in',
    consentAsk: 'This app was updated and asks for a new permission.',
    consentAskSeeFirst: 'You see first what it asks for.',
    consentAction: 'Review and allow',
    required: 'Required',
    optional: 'Optional',
    fillFirst: 'Complete or correct these first: {fields}.',
    formIncomplete: 'the details above',
    total: 'Total',
    you: 'You',
    next: 'Next',
    previous: 'Previous',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    fitView: 'Fit to view',
    send: 'Send',
    aideTitle: 'Aide',
    aidePlaceholder: 'Ask, or say what to do…',
    opsOk: 'up',
    opsWarn: 'degraded',
    opsDown: 'down',
    'queue.waiting': 'waiting',
    'queue.running': 'running',
    'queue.done': 'done',
    'queue.failed': 'failed',
    consoleEmpty: 'Nothing logged yet',
    atlasDown: 'The map could not load',
    heatLess: 'less',
    heatMore: 'more',
    today: 'Today',
    m1: 'JAN', m2: 'FEB', m3: 'MAR', m4: 'APR', m5: 'MAY', m6: 'JUN',
    m7: 'JUL', m8: 'AUG', m9: 'SEP', m10: 'OCT', m11: 'NOV', m12: 'DEC',
    aideNotice: 'You are talking with an AI. Answers can be wrong; actions run only when you confirm them.',
    aideNoAi: 'AI is not set up on this account yet. Connect a key under Profile, and the aide is ready.',
    aideFailed: 'The request failed. Try again.',
    aideRun: 'Run',
    aideShowAgain: 'Show again',
    aideSuggests: 'The aide suggests this. This button does the same.',
    aideUnknownAction: 'The model proposed an action this app does not have. Nothing was run.',
    explainTitle: 'Contents of this screen',
    delegateGo: 'Delegate to AI',
    delegateHanded: 'Handed over',
    delegateFailed: 'The agent could not finish the task.',
    delegateDeclined: 'The agent declined the task.',
    delegateNoAgents: 'No agent is connected to this account yet.',
    agentActivityNone: 'No agent activity yet.',
    chosen: 'Chosen',
    now: 'Now',
    ofTotal: '{value} of {total}',
    checkOk: 'Done',
    checkTodo: 'Waiting for you',
    checkFail: 'Failed',
    checkWait: 'In progress',
    checkOptional: 'Optional',
    promptStepCopy: '1. Copy the prompt',
    promptStepCopyOnly: 'Copy the prompt for your AI',
    promptStepPaste: '2. Paste the answer from your AI',
    promptCopy: 'Copy the prompt',
    promptShowAll: 'Show the whole prompt',
    promptHide: 'Hide the prompt',
    promptApply: 'Show the changes',
    promptPastePh: 'Paste the answer here',
    promptLines: '{n} lines', promptLine1: '1 line',
    promptCopied: 'Copied',
    promptNoJson: 'The answer has no JSON in it. Paste the whole answer.',
    working: 'Working…',
    done: 'Done',
    morsels: '{n} morsels', morsel1: '1 morsel', pacingAmount: 'pacing {amount}',
    yesterday: 'Yesterday',
    earlier: 'Earlier',
    wd0: 'Sun', wd1: 'Mon', wd2: 'Tue', wd3: 'Wed', wd4: 'Thu', wd5: 'Fri', wd6: 'Sat',
    priceMonth: 'Month', priceYear: 'Year',
    pricePerMonth: '/month', pricePerYear: '/year',
    priceChoose: 'Choose',
    priceMostChosen: 'Most chosen',
    pricePeriods: 'Billing period',
    sortMove: 'Move {label}',
    sortEmpty: 'Nothing to put in order',
    cartRemove: 'Remove',
    cartCheckout: 'Checkout',
    cartFewer: 'One fewer',
    cartMore: 'One more',
    cartEmpty: 'Your cart is empty',
    cartEmptyHint: 'Anything you add shows up here.',
    noticesMarkAll: 'Mark all read',
    noticesEmpty: 'Nothing new',
    noticesEmptyHint: 'Notices appear here as they arrive.',
    facetsClear: 'Clear',
    facetsNone: 'No filters', facets1: '1 filter', facetsN: '{n} filters',
    facetsEmpty: 'Nothing to filter by',
    threadSent: 'Sent', threadRead: 'Read', threadFailed: 'Not sent',
    threadLabel: 'Discussion',
    threadRefused: 'The message was not sent.',
    threadEmpty: 'No messages yet',
    threadEmptyHint: 'Write the first one.',
    threadPlaceholder: 'Write a message…',
    coOrder: 'Your order', coDetails: 'Details', coDelivery: 'Delivery', coReview: 'Review',
    coSteps: 'Order steps',
    coName: 'Full name',
    coEmail: 'Email',
    coEmailHint: 'Where the receipt goes.',
    coAddress: 'Street address',
    coPostcode: 'Postcode',
    coCity: 'City',
    coCountry: 'Country',
    coContinue: 'Continue to delivery',
    coItems: 'Items',
    coNoShipping: 'Delivery is agreed after the order is in.',
    coShipLater: 'Chosen after the order',
    coNote: 'A note with the order',
    coNotePlaceholder: 'Anything we should know?',
    coPlace: 'Place order',
    coPlaced: 'Order placed. The receipt is on its way to your email.',
    coNeeded: '{field} is needed before the order can go.',
    coEmailAt: 'An email address has an @ in it.',
    coFailed: 'The order did not go through. Try once more.',
    coEmpty: 'Nothing in the order',
    coEmptyHint: 'Add something and it appears here.',
    crewLive: '{n} here now',
    paletteLabel: 'Commands',
    palettePlaceholder: 'go to, run, adopt…',
    paletteEmpty: 'Nothing matches.',
    compareLabel: 'Compare',
    tourSkip: 'Skip',
  },
  fi: {
    loading: 'Ladataan…',
    lessMotion: 'Vähemmän liikettä',
    ambient: 'Taustaliike',
    ambientOff: 'Ei käytössä',
    ambientCalm: 'Rauhallinen',
    ambientFull: 'Täysi',
    ready: 'Valmis.',
    retry: 'Yritä uudelleen',
    close: 'Sulje',
    back: 'Takaisin',
    cancel: 'Peruuta',
    save: 'Tallenna',
    confirm: 'Vahvista',
    search: 'Hae',
    menu: 'Valikko',
    more: 'Lisää',
    open: 'Avaa',
    empty: 'Täällä ei ole vielä mitään',
    emptyHint: 'Lisäämäsi asiat näkyvät tässä.',
    noResults: 'Ei osumia',
    noResultsHint: 'Kokeile toista sanaa.',
    loadFailed: 'Lataus epäonnistui',
    loadFailedHint: 'Tarkista yhteys ja yritä uudelleen.',
    signIn: 'Kirjaudu sisään jatkaaksesi.',
    signInAction: 'Kirjaudu sisään',
    consentAsk: 'Sovellus on päivittynyt ja pyytää uuden oikeuden.',
    consentAskSeeFirst: 'Näet ensin, mitä se pyytää.',
    consentAction: 'Katso ja hyväksy',
    required: 'Pakollinen',
    optional: 'Valinnainen',
    fillFirst: 'Täydennä tai korjaa ensin: {fields}.',
    formIncomplete: 'yllä olevat tiedot',
    total: 'Yhteensä',
    you: 'Sinä',
    next: 'Seuraava',
    previous: 'Edellinen',
    zoomIn: 'Lähennä',
    zoomOut: 'Loitonna',
    fitView: 'Sovita näkymään',
    send: 'Lähetä',
    aideTitle: 'Apuri',
    aidePlaceholder: 'Kysy tai sano, mitä tehdään…',
    opsOk: 'toiminnassa',
    opsWarn: 'häiriöitä',
    opsDown: 'ei toiminnassa',
    'queue.waiting': 'jonossa',
    'queue.running': 'käynnissä',
    'queue.done': 'valmis',
    'queue.failed': 'epäonnistui',
    consoleEmpty: 'Ei vielä lokirivejä',
    atlasDown: 'Kartta ei latautunut',
    heatLess: 'vähän',
    heatMore: 'paljon',
    today: 'Tänään',
    m1: 'TAM', m2: 'HEL', m3: 'MAA', m4: 'HUH', m5: 'TOU', m6: 'KES',
    m7: 'HEI', m8: 'ELO', m9: 'SYY', m10: 'LOK', m11: 'MAR', m12: 'JOU',
    aideNotice: 'Keskustelet tekoälyn kanssa. Vastaus voi olla väärin. Toiminnot ajetaan vasta, kun vahvistat ne.',
    aideNoAi: 'Tälle tilille ei ole vielä yhdistetty tekoälyä. Lisää avain profiilissa, niin apuri on käytössä.',
    aideFailed: 'Pyyntö epäonnistui. Yritä uudelleen.',
    aideRun: 'Aja',
    aideShowAgain: 'Näytä uudelleen',
    aideSuggests: 'Apuri ehdottaa tätä. Tämä painike tekee saman.',
    aideUnknownAction: 'Malli ehdotti toimintoa, jota sovelluksessa ei ole. Mitään ei ajettu.',
    explainTitle: 'Näytön sisältö',
    delegateGo: 'Anna tekoälyn hoitaa',
    delegateHanded: 'Annettu hoidettavaksi',
    delegateFailed: 'Agentti ei saanut tehtävää valmiiksi.',
    delegateDeclined: 'Agentti kieltäytyi tehtävästä.',
    delegateNoAgents: 'Tähän tiliin ei ole vielä yhdistetty agenttia.',
    agentActivityNone: 'Ei agenttitoimintaa vielä.',
    chosen: 'Valittu',
    now: 'Nyt',
    ofTotal: '{value} / {total}',
    checkOk: 'Kunnossa',
    checkTodo: 'Odottaa sinua',
    checkFail: 'Epäonnistui',
    checkWait: 'Kesken',
    checkOptional: 'Valinnainen',
    promptStepCopy: '1. Kopioi kehote',
    promptStepCopyOnly: 'Kopioi kehote tekoälyllesi',
    promptStepPaste: '2. Liitä tekoälyn vastaus',
    promptCopy: 'Kopioi kehote',
    promptShowAll: 'Näytä koko kehote',
    promptHide: 'Piilota kehote',
    promptApply: 'Näytä muutokset',
    promptPastePh: 'Liitä vastaus tähän',
    promptLines: '{n} riviä', promptLine1: '1 rivi',
    promptCopied: 'Kopioitu',
    promptNoJson: 'Vastauksessa ei ole JSON-tietoa. Liitä koko vastaus.',
    working: 'Käsitellään…',
    done: 'Valmis',
    morsels: '{n} murusta', morsel1: '1 murunen', pacingAmount: 'kulutus {amount}',
    yesterday: 'Eilen',
    earlier: 'Aiemmin',
    wd0: 'Su', wd1: 'Ma', wd2: 'Ti', wd3: 'Ke', wd4: 'To', wd5: 'Pe', wd6: 'La',
    priceMonth: 'Kuukausi', priceYear: 'Vuosi',
    pricePerMonth: '/kk', pricePerYear: '/vuosi',
    priceChoose: 'Valitse',
    priceMostChosen: 'Suosituin',
    pricePeriods: 'Laskutusjakso',
    sortMove: 'Siirrä: {label}',
    sortEmpty: 'Ei mitään järjestettävää',
    cartRemove: 'Poista',
    cartCheckout: 'Kassalle',
    cartFewer: 'Yksi vähemmän',
    cartMore: 'Yksi lisää',
    cartEmpty: 'Ostoskori on tyhjä',
    cartEmptyHint: 'Lisäämäsi tuotteet näkyvät tässä.',
    noticesMarkAll: 'Merkitse kaikki luetuiksi',
    noticesEmpty: 'Ei uusia ilmoituksia',
    noticesEmptyHint: 'Uudet ilmoitukset näkyvät tässä.',
    facetsClear: 'Tyhjennä',
    facetsNone: 'Ei suodattimia', facets1: '1 suodatin', facetsN: '{n} suodatinta',
    facetsEmpty: 'Ei mitään suodatettavaa',
    threadSent: 'Lähetetty', threadRead: 'Luettu', threadFailed: 'Ei lähetetty',
    threadLabel: 'Keskustelu',
    threadRefused: 'Viestiä ei lähetetty.',
    threadEmpty: 'Ei vielä viestejä',
    threadEmptyHint: 'Kirjoita ensimmäinen viesti.',
    threadPlaceholder: 'Kirjoita viesti…',
    coOrder: 'Tilauksesi', coDetails: 'Yhteystiedot', coDelivery: 'Toimitus', coReview: 'Yhteenveto',
    coSteps: 'Tilauksen vaiheet',
    coName: 'Koko nimi',
    coEmail: 'Sähköposti',
    coEmailHint: 'Lähetämme kuitin tähän osoitteeseen.',
    coAddress: 'Katuosoite',
    coPostcode: 'Postinumero',
    coCity: 'Postitoimipaikka',
    coCountry: 'Maa',
    coContinue: 'Jatka toimitukseen',
    coItems: 'Tuotteet',
    coNoShipping: 'Toimituksesta sovitaan, kun tilaus on tehty.',
    coShipLater: 'Valitaan tilauksen jälkeen',
    coNote: 'Lisätietoja tilaukseen',
    coNotePlaceholder: 'Onko jotain, mitä meidän pitää tietää?',
    coPlace: 'Tilaa',
    coPlaced: 'Tilaus on tehty. Kuitti tulee sähköpostiisi.',
    coNeeded: 'Täytä tämä kenttä ennen tilaamista.',
    coEmailAt: 'Sähköpostiosoitteessa on @-merkki.',
    coFailed: 'Tilaus epäonnistui. Yritä uudelleen.',
    coEmpty: 'Tilauksessa ei ole tuotteita',
    coEmptyHint: 'Lisää tuote, niin se näkyy tässä.',
    crewLive: '{n} paikalla nyt',
    paletteLabel: 'Komennot',
    palettePlaceholder: 'siirry, suorita, ota käyttöön…',
    paletteEmpty: 'Ei osumia.',
    compareLabel: 'Vertaa',
    tourSkip: 'Ohita',
  },
  es: {
    loading: 'Cargando…',
    lessMotion: 'Menos movimiento',
    ambient: 'Ambiente',
    ambientOff: 'Desactivado',
    ambientCalm: 'Suave',
    ambientFull: 'Completo',
    ready: 'Listo.',
    retry: 'Inténtalo otra vez',
    close: 'Cerrar',
    back: 'Atrás',
    cancel: 'Cancelar',
    save: 'Guardar',
    confirm: 'Confirmar',
    search: 'Buscar',
    menu: 'Menú',
    more: 'Más',
    open: 'Abrir',
    empty: 'Aquí todavía no hay nada',
    emptyHint: 'Lo que agregues aparecerá aquí.',
    noResults: 'Sin coincidencias',
    noResultsHint: 'Prueba con otra palabra.',
    loadFailed: 'No se pudo cargar',
    loadFailedHint: 'Revisa tu conexión e inténtalo otra vez.',
    signIn: 'Inicia sesión para continuar.',
    signInAction: 'Iniciar sesión',
    consentAsk: 'Esta aplicación se actualizó y pide un permiso nuevo.',
    consentAskSeeFirst: 'Antes verás qué pide.',
    consentAction: 'Revisar y aceptar',
    required: 'Obligatorio',
    optional: 'Opcional',
    fillFirst: 'Completa o corrige primero: {fields}.',
    formIncomplete: 'los datos de arriba',
    total: 'Total',
    you: 'Tú',
    next: 'Siguiente',
    previous: 'Anterior',
    zoomIn: 'Acercar',
    zoomOut: 'Alejar',
    fitView: 'Ajustar a la vista',
    send: 'Enviar',
    aideTitle: 'Ayudante',
    aidePlaceholder: 'Pregunta, o di qué hacer…',
    opsOk: 'en marcha',
    opsWarn: 'degradado',
    opsDown: 'caído',
    'queue.waiting': 'en cola',
    'queue.running': 'en curso',
    'queue.done': 'hecho',
    'queue.failed': 'falló',
    consoleEmpty: 'Sin líneas de registro todavía',
    atlasDown: 'El mapa no se cargó',
    heatLess: 'menos',
    heatMore: 'más',
    today: 'Hoy',
    m1: 'ENE', m2: 'FEB', m3: 'MAR', m4: 'ABR', m5: 'MAY', m6: 'JUN',
    m7: 'JUL', m8: 'AGO', m9: 'SEP', m10: 'OCT', m11: 'NOV', m12: 'DIC',
    aideNotice: 'Estás hablando con una IA. Las respuestas pueden fallar; las acciones solo se ejecutan cuando las confirmas.',
    aideNoAi: 'Esta cuenta aún no tiene IA configurada. Conecta una clave en el perfil y el ayudante queda listo.',
    aideFailed: 'La solicitud falló. Inténtalo otra vez.',
    aideRun: 'Ejecutar',
    aideShowAgain: 'Mostrar de nuevo',
    aideSuggests: 'El ayudante sugiere esto. Este botón hace lo mismo.',
    aideUnknownAction: 'El modelo propuso una acción que esta aplicación no tiene. No se ejecutó nada.',
    explainTitle: 'Contenido de esta pantalla',
    delegateGo: 'Delegar a la IA',
    delegateHanded: 'Encargado',
    delegateFailed: 'El agente no pudo terminar la tarea.',
    delegateDeclined: 'El agente rechazó la tarea.',
    delegateNoAgents: 'Esta cuenta aún no tiene ningún agente conectado.',
    agentActivityNone: 'Sin actividad de agentes todavía.',
    chosen: 'Elegida',
    now: 'Ahora',
    ofTotal: '{value} de {total}',
    checkOk: 'Listo',
    checkTodo: 'Te espera',
    checkFail: 'Falló',
    checkWait: 'En curso',
    checkOptional: 'Opcional',
    promptStepCopy: '1. Copia el prompt',
    promptStepCopyOnly: 'Copia el prompt para tu IA',
    promptStepPaste: '2. Pega la respuesta de tu IA',
    promptCopy: 'Copiar el prompt',
    promptShowAll: 'Ver el prompt completo',
    promptHide: 'Ocultar el prompt',
    promptApply: 'Ver los cambios',
    promptPastePh: 'Pega aquí la respuesta',
    promptLines: '{n} líneas', promptLine1: '1 línea',
    promptCopied: 'Copiado',
    promptNoJson: 'La respuesta no contiene JSON. Pega la respuesta entera.',
    working: 'Procesando…',
    done: 'Hecho',
    morsels: '{n} morsels', morsel1: '1 morsel', pacingAmount: '{amount} de ritmo',
    yesterday: 'Ayer',
    earlier: 'Antes',
    wd0: 'Dom', wd1: 'Lun', wd2: 'Mar', wd3: 'Mié', wd4: 'Jue', wd5: 'Vie', wd6: 'Sáb',
    priceMonth: 'Mensual', priceYear: 'Anual',
    pricePerMonth: '/mes', pricePerYear: '/año',
    priceChoose: 'Elegir',
    priceMostChosen: 'El más elegido',
    pricePeriods: 'Periodo de facturación',
    sortMove: 'Mover {label}',
    sortEmpty: 'No hay nada que ordenar',
    cartRemove: 'Quitar',
    cartCheckout: 'Ir a pagar',
    cartFewer: 'Uno menos',
    cartMore: 'Uno más',
    cartEmpty: 'Tu carrito está vacío',
    cartEmptyHint: 'Lo que agregues aparece aquí.',
    noticesMarkAll: 'Marcar todo como leído',
    noticesEmpty: 'Nada nuevo',
    noticesEmptyHint: 'Los avisos aparecen aquí cuando llegan.',
    facetsClear: 'Limpiar',
    facetsNone: 'Sin filtros', facets1: '1 filtro', facetsN: '{n} filtros',
    facetsEmpty: 'No hay nada para filtrar',
    threadSent: 'Enviado', threadRead: 'Leído', threadFailed: 'No enviado',
    threadLabel: 'Conversación',
    threadRefused: 'El mensaje no se envió.',
    threadEmpty: 'Todavía no hay mensajes',
    threadEmptyHint: 'Escribe el primero.',
    threadPlaceholder: 'Escribe un mensaje…',
    coOrder: 'Tu pedido', coDetails: 'Tus datos', coDelivery: 'Envío', coReview: 'Resumen',
    coSteps: 'Pasos del pedido',
    coName: 'Nombre completo',
    coEmail: 'Correo electrónico',
    coEmailHint: 'Aquí te llega el recibo.',
    coAddress: 'Dirección',
    coPostcode: 'Código postal',
    coCity: 'Ciudad',
    coCountry: 'País',
    coContinue: 'Continuar al envío',
    coItems: 'Productos',
    coNoShipping: 'El envío se acuerda cuando el pedido está hecho.',
    coShipLater: 'Se elige después del pedido',
    coNote: 'Una nota para el pedido',
    coNotePlaceholder: '¿Hay algo que debamos saber?',
    coPlace: 'Realizar pedido',
    coPlaced: 'Pedido realizado. El recibo va en camino a tu correo.',
    coNeeded: 'Completa este dato antes de hacer el pedido.',
    coEmailAt: 'Un correo electrónico lleva una @.',
    coFailed: 'El pedido no se pudo enviar. Inténtalo otra vez.',
    coEmpty: 'El pedido está vacío',
    coEmptyHint: 'Agrega algo y aparece aquí.',
    crewLive: 'Aquí ahora: {n}',
    paletteLabel: 'Comandos',
    palettePlaceholder: 'ir a, ejecutar, adoptar…',
    paletteEmpty: 'Sin coincidencias.',
    compareLabel: 'Comparar',
    tourSkip: 'Omitir',
  },
};

/** Every key the kit ships, per language, for the parity check. */
export const KIT_KEYS = {
  en: Object.keys(BASE.en),
  fi: Object.keys(BASE.fi),
  es: Object.keys(BASE.es),
};

/** Host dictionaries merged in by `use()`, keyed by language. The kit's components read these too,
 *  which is how an app replaces a kit word or adds a language the kit does not ship. */
const HOST = { en: {}, fi: {}, es: {} };

/** The app's own words, merged in by `use(dict, { kit: false })`. Only `i18n.t()` reads them; the
 *  kit's components never do, so an app key named like a kit word cannot replace that word. */
const APP = { en: {}, fi: {}, es: {} };

/** The kit words a `use()` already warned about, so a re-render does not repeat the warning.
 *  @type {Record<string, boolean>} */
const warned = {};

/**
 * Warn once per word when a plain `use()` replaces one of the kit's own words. The replacement is
 * the documented way to reword the kit, and also the way an app's own `chosen` or `back` came to
 * stand in a kit component with no sign: the warning names the word and the two ways out.
 * @param {string} lang @param {Record<string, any>} words
 */
function warnKitWords(lang, words) {
  const base = /** @type {Record<string, any>} */ (BASE)[lang] || BASE.en;
  const hit = Object.keys(words).filter(function (k) {
    return Object.prototype.hasOwnProperty.call(base, k) && words[k] !== base[k] && !warned[lang + ':' + k];
  });
  if (!hit.length) return;
  for (const k of hit) warned[lang + ':' + k] = true;
  console.warn('[aimeat-atelier] i18n.use(): ' + hit.map(function (k) { return '"' + k + '"'; }).join(', ')
    + (hit.length === 1 ? ' is one of the kit\'s own words' : ' are the kit\'s own words')
    + ' (' + lang + '), so kit components now show your text there. For words of your own app, call '
    + 'i18n.use(dict, { kit: false }) or give your keys a prefix; to reword the kit on purpose, call '
    + 'i18n.use(dict, { kit: true }).');
}

/** @type {Array<(lang: string) => void>} */
const listeners = [];

let current = detect();

/** Resolve the platform language, the one way every served library does (_core/lang.js). */
function detect() {
  return pageLang();
}

/** The languages the page declares in its aimeat-locales meta, or null when it declares none. */
function declared() {
  try {
    const m = /** @type {HTMLMetaElement|null} */ (document.querySelector('meta[name="aimeat-locales"]'));
    if (!m || !m.content) return null;
    return m.content.split(/[\s,]+/).map(function (c) { return c.trim().toLowerCase(); }).filter(Boolean);
  } catch {
    return null;
  }
}

/** Whether the person chose a language on this origin (the shared `aimeat-lang` key). */
function chosen() {
  return !!storedLang();
}

/**
 * Put the language the kit draws in on <html lang>. A page that declares its languages is marked
 * only with one of them; a page that declares none (the Design Book preview) only when the person
 * chose one. A one-language page keeps what the server wrote, and the browser default alone
 * changes nothing.
 * @param {string} lang
 */
function markPage(lang) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const list = declared();
  if (list ? (list.length < 2 || list.indexOf(lang) < 0) : !chosen()) return;
  try { document.documentElement.setAttribute('lang', lang); } catch { /* no document */ }
}

/** @param {string} lang */
function announce(lang) {
  markPage(lang);
  for (const cb of listeners.slice()) {
    try { cb(lang); } catch { /* one bad listener never stops the rest */ }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('aimeat-lang-change', function (ev) {
    const detail = /** @type {any} */ (ev).detail;
    const lang = (detail && detail.lang) || detect();
    if (lang === current) return;
    current = String(lang).slice(0, 2);
    announce(current);
  });
  // At load, and again once the document is parsed when the meta may still lie below this script.
  markPage(current);
  if (typeof document !== 'undefined' && document.readyState === 'loading' && document.addEventListener) {
    document.addEventListener('DOMContentLoaded', function () { markPage(current); });
  }
}

export const i18n = {
  /** The languages the kit itself ships. A host may add more via `use()`. */
  langs: ['en', 'fi', 'es'],

  /** The language in force right now. @returns {string} */
  lang() { return current; },

  /**
   * Set the language for the kit AND the platform (one key, `aimeat-lang`, shared with the site).
   * @param {string} lang
   */
  setLang(lang) {
    const next = String(lang).slice(0, 2);
    if (next === current) return;
    current = next;
    try {
      const ns = /** @type {any} */ (window).AIMEAT;
      if (ns && ns.auth && typeof ns.auth.setLang === 'function') ns.auth.setLang(next);
      else writeLang(next);
    } catch { /* storage blocked — the in-memory language still changed */ }
    announce(current);
  },

  /**
   * Merge the host's dictionary over the kit's. Either `{ en: {...}, fi: {...} }` or a flat
   * object for the current language.
   *
   * THREE WAYS, ONE CALL. A plain `use(dict)` merges over the kit as it always has, so a key the
   * kit also uses rewords that kit word in every component, and the first time that happens the
   * console names the word. `{ kit: false }` keeps the dictionary to the app: `t()` finds it, the
   * kit's components never do, so the app's own `chosen` cannot stand where the kit's should.
   * `{ kit: true }` says the rewording is meant, and warns about nothing.
   * @param {Record<string, any>} dict
   * @param {{ kit?: boolean }} [opts]
   */
  use(dict, opts) {
    if (!dict) return;
    const mode = opts && opts.kit === false ? 'app' : opts && opts.kit === true ? 'kit' : 'plain';
    const into = mode === 'app' ? APP : HOST;
    const looksNested = Object.keys(dict).every(function (k) {
      return dict[k] && typeof dict[k] === 'object' && !Array.isArray(dict[k]);
    });
    /** @param {string} lang @param {Record<string, any>} words */
    const merge = function (lang, words) {
      if (mode === 'plain') warnKitWords(lang, words);
      into[lang] = Object.assign({}, into[lang] || {}, words);
    };
    if (looksNested) {
      for (const lang in dict) merge(lang, dict[lang]);
    } else {
      merge(current, dict);
    }
    announce(current);
  },

  /**
   * Look up a string: app(current) → host(current) → kit(current) → app(en) → host(en) → kit(en)
   * → the key itself. `{name}` in the text is replaced from `vars`.
   * @param {string} key
   * @param {Record<string, any>} [vars]
   * @returns {string}
   */
  t(key, vars) {
    return fill((APP[current] && APP[current][key])
      || (HOST[current] && HOST[current][key])
      || (BASE[current] && BASE[current][key])
      || (APP.en && APP.en[key])
      || (HOST.en && HOST.en[key])
      || BASE.en[key]
      || key, vars);
  },

  /**
   * Run a callback whenever the language changes (host `use()` counts — new words arrived).
   * @param {(lang: string) => void} cb
   * @returns {() => void}  stop listening
   */
  onChange(cb) {
    listeners.push(cb);
    return function () {
      const i = listeners.indexOf(cb);
      if (i >= 0) listeners.splice(i, 1);
    };
  },
};

/** Replace `{name}` in a text from `vars`. @param {any} text @param {Record<string, any>} [vars] */
function fill(text, vars) {
  if (!vars) return String(text);
  return String(text).replace(/\{(\w+)\}/g, function (whole, name) {
    return vars[name] == null ? whole : String(vars[name]);
  });
}

/**
 * The lookup the kit's own components use: host(current) → kit(current) → host(en) → kit(en) → the
 * key. The same as `i18n.t()` without the app's own words (`use(dict, { kit: false })`), so those
 * never stand in a kit component.
 * @type {(key: string, vars?: any) => string}
 */
export const t = function (key, vars) {
  return fill((HOST[current] && HOST[current][key])
    || (BASE[current] && BASE[current][key])
    || (HOST.en && HOST.en[key])
    || BASE.en[key]
    || key, vars);
};
