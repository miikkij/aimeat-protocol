/**
 * @file living/hooks-words.js
 * @description THE WORDS THE HOOKS SAY, IN THE THREE LANGUAGES, IN ONE PLACE. Everything else in a
 *   living document takes its words from the record: a label, a sentence, a machine's advice are
 *   all the author's own. These are not — they are the LIBRARY talking, about a road out of the
 *   browser that the author did not write and cannot be expected to translate: a refusal from the
 *   node, a reading that did not refresh, the two gear dialogs and their fields.
 *
 *   SO THEY ARE COMPOSED IN EACH LANGUAGE RATHER THAN TRANSLATED FROM ONE, the way every other
 *   piece of text on this platform is, and they are read through the same page-first resolution
 *   order as the record's own words (i18n.js), so one switch moves all of it at once.
 *
 *   A REFUSAL PREFERS THE NODE'S OWN SENTENCE. The extension answers with a message that names the
 *   host and says how to add it; that sentence is better than anything this file could write,
 *   because it knows the configuration. What is here is the fallback for a refusal that arrived
 *   with a code and no words, and the frame the node's sentence is set into.
 * @structure WORDS · say(key, langs) · fill(text, values) · refusalWords(refusal, langs)
 * @usage
 *   import { say, fill } from './hooks-words.js';
 *   say('inward.title', ['fi']);   // 'Arvon lähde'
 * @version-history
 *   v0.9.0 — 2026-12-25 — The words of the permission question (security review portion 57, decisions).
 *   v0.8.2 — 2026-12-25 — The other recipients of one machine, in three languages.
 *   v0.8.7 -- 2026-12-23 -- Spanish, English for a language the table does not carry (the first
 *     language in the table, Finnish, answered before), and the approved vocabulary.
 *   v0.8.6 -- 2026-11-15 -- inward.lead ends "You choose which one." (fi "Sinä valitset, mitä niistä käytät."), not a road.
 *   v0.8.5 -- 2026-11-08 -- inward.keyPlaceholder and inward.tokenPlaceholder: the call's placeholders
 *     in the dialog's language; secret.unavailable and secret.see: the picker on a page whose sign-in
 *     cannot list the vault (secaudit2026nov08b round 15c).
 *   v0.8.4 -- 2026-11-08 -- inward.signInWhy and inward.signIn: the program road says its address
 *     needs the person signed in, and offers the sign-in (secaudit2026nov08b round 15c).
 *   v0.8.3 -- 2026-11-08 -- The program road says incoming webhook and API key where it said receiver
 *     and receiver key; the outgoing hook's refusal says recipient (secaudit2026nov08b round 15b).
 *   v0.8.2 -- 2026-11-08 -- inward.keyWhere and inward.ownerWhere: where the key of the program road's
 *     call comes from, and what goes in place of the account name when the page does not know it
 *     (secaudit2026nov08b round 15b).
 *   v0.8.1 -- 2026-11-08 -- The words that name the shell a curl line is for (shell.*), and the two
 *     steps of the Windows form (secaudit2026nov08b round 15).
 *   v0.8.0 — 2026-11-07 — The words of the program road (inward.receiverWhy, inward.receiverMake,
 *     inward.receiverCall); the memory road's own call says it writes with one's own sign-in.
 *   v0.7.0 — 2026-09-06 — The words the header editor, the secret picker and the agent pick say,
 *     including the two sentences a person reads when the list they are picking from is empty:
 *     an account with no secrets and an account with no agents are ordinary, and a pick with
 *     nothing in it reads as a broken control.
 *   v0.6.0 — 2026-09-06 — Initial (the living document, stage 5: hooks).
 */
import { pickLang } from './i18n.js';

/** Every string this library says about a hook, composed in each language it is offered in. */
export const WORDS = {
  fi: {
    'gear.in': 'Arvon lähde',
    'gear.out': 'Ilmoitus muutoksesta',
    'inward.title': 'Arvon lähde',
    'inward.lead': 'Arvon voi asettaa käsin, lukea osoitteesta tai kirjoittaa muistiin. Sinä valitset, mitä niistä käytät.',
    'inward.road': 'Lähde',
    'inward.road.hand': 'Käsin, tältä sivulta',
    'inward.road.url': 'Osoitteesta',
    'inward.road.key': 'Muistiavaimesta',
    'inward.url': 'Osoite',
    'inward.path': 'Polku vastauksen sisällä',
    'inward.every': 'Lukuväli sekunteina',
    'inward.key': 'Muistiavain',
    'inward.expected': 'Vastauksen muoto',
    'inward.testRead': 'Kokeile lukemista',
    'inward.write': 'Kirjoita arvo omalla tunnuksellasi',
    'inward.receiverWhy': 'Ohjelma, kuten anturi tai pilvifunktio, kirjoittaa arvon saapuvan webhookin kautta. Webhookin API-avain kirjoittaa vain tähän muistiavaimeen.',
    'inward.receiverMake': 'Luo saapuva webhook tälle arvolle',
    'inward.receiverCall': 'Ohjelman kutsu saapuvaan webhookiin',
    'shell.posix': 'macOS ja Linux',
    'shell.windows': 'Windowsissa: PowerShell tai komentokehote',
    'shell.windowsFile': 'Tallenna tämä tiedostoon {file}',
    'shell.windowsRun': 'Aja sitten tämä komento samassa kansiossa',
    'inward.keyWhere': 'Liitä API-avain kutsuun kohtaan {placeholder}. Yllä oleva linkki avaa sivun, joka näyttää avaimen vain kerran, kun luot sen. Kopioi avain silloin.',
    'inward.ownerWhere': 'Kirjoita käyttäjätunnuksesi kohtaan {placeholder}.',
    'inward.signInWhy': 'Ohjelman osoitteessa pitää olla käyttäjätunnuksesi, ja tämä sivu tietää sen vasta, kun olet kirjautunut. Kirjaudu sisään, niin tunnuksesi tulee alla olevaan kutsuun kohdan {placeholder} tilalle.',
    'inward.signIn': 'Kirjaudu sisään',
    'inward.keyPlaceholder': '<API-avaimesi>',
    'inward.tokenPlaceholder': '<käyttöavaimesi>',
    'inward.agent': 'Kehote tekoälylle:',
    'inward.range': 'Sallittu väli',
    'outward.title': 'Ilmoitus muutoksesta',
    'outward.lead': 'Jokaisesta siirtymästä lähtee yksi viesti, joka sisältää koko asiakirjan tilan.',
    'outward.kind': 'Vastaanottaja',
    'outward.kind.url': 'Osoite',
    'outward.kind.agent': 'Oma agentti',
    'outward.url': 'Osoite',
    'outward.method': 'Menetelmä',
    'outward.agent': 'Agentin nimi',
    'outward.enabled': 'Käytössä',
    'outward.states': 'Tilat',
    'outward.watching': 'Seurattava tilakone',
    'outward.payload': 'Lähtevä viesti',
    'outward.testSend': 'Kokeile lähetystä',
    'outward.others': 'Muut vastaanottajat',
    'outward.others.open': 'Muokkaa',
    'outward.off': 'pois käytöstä',
    'headers': 'Otsakkeet',
    'headers.lead': 'Otsakkeet lähtevät kutsun mukana. Avainta ei kirjoiteta tähän: nimeä salaisuus arvossa, niin palvelin panee arvon paikalleen kutsun lähtiessä.',
    'headers.add': 'Lisää otsake',
    'headers.name': 'Otsakkeen nimi',
    'headers.value': 'Arvo',
    'headers.remove': 'Poista',
    'headers.none': 'Ei yhtään otsaketta.',
    'secret.pick': 'Lisää salaisuus',
    'secret.none': 'Ei salaisuuksia.',
    'secret.add': 'Lisää salaisuus Pääsy ja turvallisuus -sivulla',
    'secret.unavailable': 'Tämä sivu ei näe salaisuuksiesi luetteloa. Kirjoita salaisuuden nimi arvoon muodossa {{secret:NIMI}}.',
    'secret.see': 'Katso salaisuutesi Pääsy ja turvallisuus -sivulla',
    'agent.pick': 'Valitse agentti',
    'agent.none': 'Yksikään agenteistasi ei voi vielä toimia.',
    'agent.connect': 'Yhdistä agentti Agentit-sivulla',
    'agent.seen': 'nähty {date}',
    'agent.unseen': 'ei vielä nähty',
    'save': 'Tallenna',
    'close': 'Sulje',
    'copy': 'Kopioi',
    'copied': 'Kopioitu',
    'guest.read': 'Kirjaudu sisään, niin arvo päivitetään lähteestä. Näytössä on viimeisin lukema.',
    'guest.send': 'Kirjaudu sisään, niin muutoksesta voidaan lähettää viesti.',
    'stale.lead': 'Lukema ei päivittynyt: ',
    'stale.tail': ' Näytössä on viimeisin, joka saatiin.',
    'ask.title': 'Asiakirja pyytää lupaasi',
    'ask.document': 'Asiakirja: {title}',
    'ask.author': 'Kirjoittaja: {author}',
    'ask.noAuthor': 'Tämä sivu ei kerro, kuka asiakirjan on kirjoittanut.',
    'ask.lead': 'Kun asiakirja muuttuu, se haluaa nimissäsi:',
    'ask.agent': 'antaa tehtäviä agentillesi {to}',
    'ask.url': 'lähettää viestin osoitteeseen {to}',
    'ask.decide': 'kysyä päätösmalliltasi arvion tekstistä',
    'ask.values': 'Viesti sisältää kaikki asiakirjan arvot, myös ne, jotka asiakirja lukee muististasi.',
    'ask.once': 'Asiakirja kysyy tätä vain kerran. Se kysyy uudelleen, jos vastaanottaja vaihtuu.',
    'ask.allow': 'Salli',
    'ask.notNow': 'Ei nyt',
    'refusal.NOT_ALLOWED': 'Et ole antanut tälle asiakirjalle lupaa lähettää viestejä.',
    'ask.again': 'Anna lupa',
    'trigger.sent': 'Lähetetty {at}',
    'refusal.ALLOWLIST_REFUSED': 'Tätä osoitetta ei ole sallittu tällä palvelimella.',
    'refusal.RATE_LIMITED': 'Kutsuja on tehty liikaa tämän minuutin aikana.',
    'refusal.PAYLOAD_TOO_LARGE': 'Viesti on liian iso lähetettäväksi.',
    'refusal.UPSTREAM_FAILED': 'Vastaanottaja ei vastannut.',
    'refusal.NO_EXTENSION': 'Tämän palvelimen living-hooks-laajennus ei vastannut.',
    'refusal.UNKNOWN': 'Kutsu epäonnistui.',
    'sentence.write': 'Kirjoita AIMEAT-muistiin avaimelle {key} arvo {sample}. Asiakirja "{title}" lukee sen sieltä.',
    'sentence.task': 'Asiakirja "{title}" siirtyi tilasta {from} tilaan {to}. Koko tila on tämän viestin mukana.',
  },
  en: {
    'gear.in': 'Value source',
    'gear.out': 'Change notification',
    'inward.title': 'Value source',
    'inward.lead': 'The value can be set by hand, read from an address, or written into memory. You choose which one.',
    'inward.road': 'Source',
    'inward.road.hand': 'By hand, on this page',
    'inward.road.url': 'From an address',
    'inward.road.key': 'From a memory key',
    'inward.url': 'Address',
    'inward.path': 'Path inside the answer',
    'inward.every': 'Interval in seconds',
    'inward.key': 'Memory key',
    'inward.expected': 'Required answer format',
    'inward.testRead': 'Test read',
    'inward.write': 'Write the value with your own sign-in',
    'inward.receiverWhy': 'A program, such as a sensor or a cloud function, writes the value through an incoming webhook. The webhook\'s API key writes into this memory key only.',
    'inward.receiverMake': 'Create an incoming webhook for this value',
    'inward.receiverCall': 'The program\'s call to the incoming webhook',
    'shell.posix': 'macOS and Linux',
    'shell.windows': 'On Windows: PowerShell or Command Prompt',
    'shell.windowsFile': 'Save this as {file}',
    'shell.windowsRun': 'Then run this command in the same folder',
    'inward.keyWhere': 'Put the API key in place of {placeholder} in the call. The link above opens the page that shows the key once, when you create it, so copy it then.',
    'inward.ownerWhere': 'Write your username in place of {placeholder}.',
    'inward.signInWhy': 'The program\'s address must have your username, and this page knows it only when you are signed in. Sign in, and the call below gets your username in place of {placeholder}.',
    'inward.signIn': 'Sign in',
    'inward.keyPlaceholder': '<your API key>',
    'inward.tokenPlaceholder': '<your token>',
    'inward.agent': 'Prompt for your AI:',
    'inward.range': 'Allowed range',
    'outward.title': 'Change notification',
    'outward.lead': 'Every transition sends one message, and it contains the whole document\'s state.',
    'outward.kind': 'Recipient',
    'outward.kind.url': 'Address',
    'outward.kind.agent': 'Own agent',
    'outward.url': 'Address',
    'outward.method': 'Method',
    'outward.agent': 'The agent\'s name',
    'outward.enabled': 'On',
    'outward.states': 'The states',
    'outward.watching': 'State machine watched',
    'outward.payload': 'Outgoing message',
    'outward.testSend': 'Test send',
    'outward.others': 'Other recipients',
    'outward.others.open': 'Edit',
    'outward.off': 'off',
    'headers': 'Headers',
    'headers.lead': 'The headers go with the call. A key is not typed here: name a secret in the value, and the server puts the value in when the call is sent.',
    'headers.add': 'Add a header',
    'headers.name': 'Header name',
    'headers.value': 'Value',
    'headers.remove': 'Remove',
    'headers.none': 'No headers.',
    'secret.pick': 'Insert a secret',
    'secret.none': 'No secrets.',
    'secret.add': 'Add a secret on the Access and security page',
    'secret.unavailable': 'This page cannot list your secrets. Write a secret\'s name into the value as {{secret:NAME}}.',
    'secret.see': 'See your secrets on the Access and security page',
    'agent.pick': 'Pick an agent',
    'agent.none': 'None of your agents can act yet.',
    'agent.connect': 'Connect an agent on the Agents page',
    'agent.seen': 'seen {date}',
    'agent.unseen': 'not seen yet',
    'save': 'Save',
    'close': 'Close',
    'copy': 'Copy',
    'copied': 'Copied',
    'guest.read': 'Sign in, and the value is updated from its source. The value shown is the last reading.',
    'guest.send': 'Sign in, and a message can be sent when the value changes.',
    'stale.lead': 'The reading did not refresh: ',
    'stale.tail': ' What you see is the last one that arrived.',
    'ask.title': 'This document asks for your permission',
    'ask.document': 'Document: {title}',
    'ask.author': 'Written by: {author}',
    'ask.noAuthor': 'This page does not say who wrote the document.',
    'ask.lead': 'When the document changes, it wants to do this in your name:',
    'ask.agent': 'give tasks to your agent {to}',
    'ask.url': 'send a message to {to}',
    'ask.decide': 'ask your decision model about a text',
    'ask.values': 'A message contains every value of the document, also the ones it reads from your memory.',
    'ask.once': 'The document asks this only once. It asks again if a recipient changes.',
    'ask.allow': 'Allow',
    'ask.notNow': 'Not now',
    'refusal.NOT_ALLOWED': 'You have not allowed this document to send messages.',
    'ask.again': 'Give permission',
    'trigger.sent': 'Sent {at}',
    'refusal.ALLOWLIST_REFUSED': 'This address is not one this server is allowed to call.',
    'refusal.RATE_LIMITED': 'Too many calls have been made this minute.',
    'refusal.PAYLOAD_TOO_LARGE': 'The message is too big to send.',
    'refusal.UPSTREAM_FAILED': 'The recipient did not answer.',
    'refusal.NO_EXTENSION': 'This server\'s living-hooks extension did not answer.',
    'refusal.UNKNOWN': 'The call failed.',
    'sentence.write': 'Write into AIMEAT memory, under the key {key}, the value {sample}. The document "{title}" reads it from there.',
    'sentence.task': 'The document "{title}" went from {from} to {to}. Its whole state is with this message.',
  },
  es: {
    'gear.in': 'Origen del valor',
    'gear.out': 'Aviso de cambio',
    'inward.title': 'Origen del valor',
    'inward.lead': 'El valor se puede escribir a mano, leer de una dirección o guardar en la memoria. Tú eliges cuál.',
    'inward.road': 'Origen',
    'inward.road.hand': 'A mano, en esta página',
    'inward.road.url': 'De una dirección',
    'inward.road.key': 'De una clave de memoria',
    'inward.url': 'Dirección',
    'inward.path': 'Ruta dentro de la respuesta',
    'inward.every': 'Intervalo en segundos',
    'inward.key': 'Clave de memoria',
    'inward.expected': 'Formato de la respuesta',
    'inward.testRead': 'Probar la lectura',
    'inward.write': 'Escribe el valor con tu propia sesión',
    'inward.receiverWhy': 'Un programa, como un sensor o una función en la nube, escribe el valor a través de un webhook entrante. La clave de API del webhook solo escribe en esta clave de memoria.',
    'inward.receiverMake': 'Crear un webhook entrante para este valor',
    'inward.receiverCall': 'La llamada del programa al webhook entrante',
    'shell.posix': 'macOS y Linux',
    'shell.windows': 'En Windows: PowerShell o el símbolo del sistema',
    'shell.windowsFile': 'Guarda esto como {file}',
    'shell.windowsRun': 'Luego ejecuta este comando en la misma carpeta',
    'inward.keyWhere': 'Pon la clave de API en lugar de {placeholder} en la llamada. El enlace de arriba abre la página que muestra la clave una sola vez, cuando la creas. Cópiala en ese momento.',
    'inward.ownerWhere': 'Escribe tu nombre de usuario en lugar de {placeholder}.',
    'inward.signInWhy': 'La dirección del programa debe llevar tu nombre de usuario, y esta página solo lo conoce cuando has iniciado sesión. Inicia sesión y la llamada de abajo tendrá tu nombre de usuario en lugar de {placeholder}.',
    'inward.signIn': 'Iniciar sesión',
    'inward.keyPlaceholder': '<tu clave de API>',
    'inward.tokenPlaceholder': '<tu token de acceso>',
    'inward.agent': 'Prompt para tu IA:',
    'inward.range': 'Rango permitido',
    'outward.title': 'Aviso de cambio',
    'outward.lead': 'Cada transición envía un mensaje, que contiene el estado completo del documento.',
    'outward.kind': 'Destinatario',
    'outward.kind.url': 'Dirección',
    'outward.kind.agent': 'Agente propio',
    'outward.url': 'Dirección',
    'outward.method': 'Método',
    'outward.agent': 'Nombre del agente',
    'outward.enabled': 'Activado',
    'outward.states': 'Estados',
    'outward.watching': 'Máquina de estados observada',
    'outward.payload': 'Mensaje saliente',
    'outward.testSend': 'Probar el envío',
    'outward.others': 'Otros destinatarios',
    'outward.others.open': 'Editar',
    'outward.off': 'desactivado',
    'headers': 'Encabezados',
    'headers.lead': 'Los encabezados van con la llamada. Aquí no se escribe ninguna clave: nombra un secreto en el valor, y el servidor pone su contenido cuando se envía la llamada.',
    'headers.add': 'Agregar un encabezado',
    'headers.name': 'Nombre del encabezado',
    'headers.value': 'Valor',
    'headers.remove': 'Quitar',
    'headers.none': 'No hay encabezados.',
    'secret.pick': 'Insertar un secreto',
    'secret.none': 'No hay secretos.',
    'secret.add': 'Agrega un secreto en la página Acceso y seguridad',
    'secret.unavailable': 'Esta página no puede mostrar la lista de tus secretos. Escribe el nombre del secreto en el valor así: {{secret:NOMBRE}}.',
    'secret.see': 'Ver tus secretos en la página Acceso y seguridad',
    'agent.pick': 'Elige un agente',
    'agent.none': 'Ninguno de tus agentes puede actuar todavía.',
    'agent.connect': 'Conecta un agente en la página Agentes',
    'agent.seen': 'visto el {date}',
    'agent.unseen': 'todavía no visto',
    'save': 'Guardar',
    'close': 'Cerrar',
    'copy': 'Copiar',
    'copied': 'Copiado',
    'guest.read': 'Inicia sesión y el valor se actualizará desde su origen. El valor que ves es la última lectura.',
    'guest.send': 'Inicia sesión y se podrá enviar un mensaje cuando el valor cambie.',
    'stale.lead': 'La lectura no se actualizó: ',
    'stale.tail': ' El valor que ves es el último que llegó.',
    'ask.title': 'Este documento pide tu permiso',
    'ask.document': 'Documento: {title}',
    'ask.author': 'Autor: {author}',
    'ask.noAuthor': 'Esta página no dice quién escribió el documento.',
    'ask.lead': 'Cuando el documento cambia, quiere hacer esto en tu nombre:',
    'ask.agent': 'dar tareas a tu agente {to}',
    'ask.url': 'enviar un mensaje a {to}',
    'ask.decide': 'consultar un texto con tu modelo de decisión',
    'ask.values': 'El mensaje contiene todos los valores del documento, también los que lee de tu memoria.',
    'ask.once': 'El documento pregunta esto una sola vez. Vuelve a preguntar si cambia un destinatario.',
    'ask.allow': 'Permitir',
    'ask.notNow': 'Ahora no',
    'refusal.NOT_ALLOWED': 'No has permitido que este documento envíe mensajes.',
    'ask.again': 'Dar permiso',
    'trigger.sent': 'Enviado: {at}',
    'refusal.ALLOWLIST_REFUSED': 'Este servidor no tiene permitido llamar a esta dirección.',
    'refusal.RATE_LIMITED': 'Se han hecho demasiadas llamadas en este minuto.',
    'refusal.PAYLOAD_TOO_LARGE': 'El mensaje es demasiado grande para enviarlo.',
    'refusal.UPSTREAM_FAILED': 'El destinatario no respondió.',
    'refusal.NO_EXTENSION': 'La extensión living-hooks de este servidor no respondió.',
    'refusal.UNKNOWN': 'La llamada falló.',
    'sentence.write': 'Escribe en la memoria de AIMEAT, en la clave {key}, el valor {sample}. El documento "{title}" lo lee de ahí.',
    'sentence.task': 'El documento "{title}" pasó de {from} a {to}. Su estado completo va con este mensaje.',
  },
};

/**
 * One of this library's own strings, in the language the page is reading. English answers when the
 * table carries none of the languages asked for.
 * @param {string} key @param {string[]} [langs]
 * @returns {string}
 */
export function say(key, langs) {
  const map = {};
  for (const lang of Object.keys(WORDS)) {
    if (WORDS[lang][key] != null) map[lang] = WORDS[lang][key];
  }
  const got = pickLang(map, (langs || []).concat('en'));
  return got ? String(got.text) : String(key);
}

/**
 * A sentence with its holes filled. The holes are `{name}`, and a name with nothing behind it is
 * left standing rather than becoming "undefined".
 * @param {string} text @param {Record<string, any>} values
 * @returns {string}
 */
export function fill(text, values) {
  return String(text).replace(/\{([A-Za-z0-9_]+)\}/g, function (whole, name) {
    const v = values ? values[name] : undefined;
    return v == null ? whole : String(v);
  });
}

/**
 * A refusal, as a person reads it. The node's own sentence wins when there is one, because it knows
 * the configuration and can say how to change it; the code's fallback is for a refusal that arrived
 * with no words at all.
 * @param {{ code?: string, message?: string }|null|undefined} refusal @param {string[]} [langs]
 * @returns {string}
 */
export function refusalWords(refusal, langs) {
  if (!refusal) return '';
  if (refusal.message) return String(refusal.message);
  const code = String(refusal.code || 'UNKNOWN');
  const known = WORDS.en['refusal.' + code] ? code : 'UNKNOWN';
  return say('refusal.' + known, langs);
}
