/**
 * @file atelier-2/words.js
 * @description The words of Atelier 2's own pages (all projects, what happened, the start of an AI, the default
 *   tour) in the kit's languages, and what a text of the app or a person is called on the page.
 *
 *   A person is stored as an account ("alice@node") and an AI as "claude#alice@node": the page says "alice" and
 *   "claude (alice)", never the address.
 * @structure t2(key, vars) · inEach(key, vars) · said(value) · nameOf(who) · isAi(who) · meNow() · isMine(who) · blockOf()
 * @usage import { t2, nameOf } from './words.js'; t2('evAdded', { who: nameOf(origin.who), what: 'Paint the fence' });
 * @version-history
 *   v2.0.1 — 2026-12-28 — The words of finished records, and isMine().
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { i18n } from '../atelier/i18n.js';

/** @type {Record<string, Record<string, string>>} */
const STRINGS = {
  en: {
    projects: 'All projects', project: 'Project', waitsForYou: 'Waits for you', nothingWaits: 'Nothing waits for you.',
    noProjects: 'No projects yet', noProjectsHint: 'Make the first one, or ask somebody to invite you to theirs.',
    newProject: 'New project', newProjectText: 'The project gets its own people. Nobody else sees it.', make: 'Make the project', projectName: 'Name of the project',
    yourPlaces: 'You are already a member here', openIt: 'Open', invited: 'You are invited', seeInvite: 'Read the invitation', invitedBy: 'Invited by {who}', nWait: '{n} waiting', editIt: 'Edit',
    describe: 'Say what this project is for', describeText: 'Everybody in the project, and every AI, reads this first.', write: 'Write it',
    notFound: 'This project was not found. You may have no access to it.', readFailed: 'The projects could not be read: {why}',
    personStep: 'Waits for a person: {what}', proposed: 'Proposed: {what}', proposedWord: 'Proposed',
    underWay: 'Open', finished: 'Finished', whichOnes: 'Open or finished', noneOpen: 'Nothing is open here.', noneFinished: 'Nothing is finished yet.',
    happened: 'What has happened', nothingYet: 'Nothing has happened yet.', evAdded: '{who} added: {what}', evChanged: '{who} changed: {what}', evStep: '{step}: {what}', somebody: 'Somebody',
    firstVisit: 'This is your first visit. Here is the latest that has happened.', sinceN: '{n} new since your last visit, {at}.', sinceNone: 'Nothing new since your last visit, {at}.',
    ai: 'Start an AI', aiLead: 'Choose the AI you use, and give it the text below. After that it knows the rules, sees what the others do and takes work of its own.',
    whichAi: 'Which AI', aiClaude: 'Claude Code', aiAgents: 'Codex and others', aiChat: 'AI chat', aiAway: 'No connection',
    connectTitle: '1. Connect it once', connectText: 'Run this in a terminal. The AI then asks you to sign in.', fileTitle: '2. Put this in {file}', fileText: 'Put it in the file in the root of your project folder. The AI reads it at every start.',
    chatTitle: 'Paste this into the chat', chatText: 'For an AI chat where AIMEAT is connected. Paste it at the start of a new conversation.',
    awayTitle: 'An AI that cannot be connected', awayText: 'Take a task for yourself first. Then copy its text to the AI, and bring the answer back here.', awayTake: 'Free to take', awayMine: 'Yours now', awayNone: 'Nothing is free just now.',
    awayBring: 'Save the answer', awayBad: 'The answer is not in the form the text asked for. Ask the AI to answer with the JSON object alone.', awayDone: 'Saved: {what}', whichTool: 'Name of the AI',
    peopleTitle: 'People', invites: 'Invites people', aisHere: 'AIs that have worked here', noAis: 'No AI has worked here yet', noAisHint: 'The page "Start an AI" says how to begin.',
    tourTitle: 'Get to know {app}', tourProjects: 'Every project you are in, and what waits for you in them. Make a new one here.', tourOverview: 'Where things stand: what waits for you and what has happened since you were last here.',
    tourKind: 'Here are all of these: {what}. Open one to read it and to take the next step.', tourAi: 'Here you get a ready text that starts your own AI on this work.', tourPeople: 'Invite the others here.', tourWhat: 'What this is', chooseFirst: 'Open a project first.',
  },
  fi: {
    projects: 'Kaikki projektit', project: 'Projekti', waitsForYou: 'Odottaa sinua', nothingWaits: 'Mikään ei odota sinua.',
    noProjects: 'Ei vielä projekteja', noProjectsHint: 'Tee ensimmäinen, tai pyydä joltakulta kutsu hänen projektiinsa.',
    newProject: 'Uusi projekti', newProjectText: 'Projekti saa omat jäsenensä. Muut eivät näe sitä.', make: 'Tee projekti', projectName: 'Projektin nimi',
    yourPlaces: 'Olet jo jäsen täällä', openIt: 'Avaa', invited: 'Sinut on kutsuttu', seeInvite: 'Lue kutsu', invitedBy: 'Kutsuja: {who}', nWait: '{n} odottaa', editIt: 'Muokkaa',
    describe: 'Kerro, mitä varten projekti on', describeText: 'Jokainen projektin jäsen ja jokainen tekoäly lukee tämän ensin.', write: 'Kirjoita',
    notFound: 'Projektia ei löytynyt. Sinulla ei ehkä ole siihen pääsyä.', readFailed: 'Projekteja ei voitu lukea: {why}',
    personStep: 'Odottaa ihmistä: {what}', proposed: 'Ehdotettu: {what}', proposedWord: 'Ehdotettu',
    underWay: 'Kesken', finished: 'Valmiit', whichOnes: 'Kesken vai valmiit', noneOpen: 'Täällä ei ole mitään kesken.', noneFinished: 'Mitään ei ole vielä valmiina.',
    happened: 'Mitä on tapahtunut', nothingYet: 'Mitään ei ole vielä tapahtunut.', evAdded: '{who} lisäsi: {what}', evChanged: '{who} muutti: {what}', evStep: '{step}: {what}', somebody: 'Joku',
    firstVisit: 'Tämä on ensimmäinen käyntisi. Tässä on viimeisin, mitä on tapahtunut.', sinceN: '{n} uutta viime käyntisi jälkeen, {at}.', sinceNone: 'Ei uutta viime käyntisi jälkeen, {at}.',
    ai: 'Ota tekoäly mukaan', aiLead: 'Valitse tekoäly, jota käytät, ja anna sille alla oleva teksti. Sen jälkeen se tietää ohjeet, näkee mitä muut tekevät ja ottaa omia töitä.',
    whichAi: 'Mikä tekoäly', aiClaude: 'Claude Code', aiAgents: 'Codex ja muut', aiChat: 'Tekoälykeskustelu', aiAway: 'Ei yhteyttä',
    connectTitle: '1. Yhdistä kerran', connectText: 'Aja tämä komentorivillä. Tekoäly pyytää sen jälkeen sinua kirjautumaan.', fileTitle: '2. Laita tämä tiedostoon {file}', fileText: 'Tiedosto tulee projektikansiosi juureen. Tekoäly lukee sen joka kerta, kun se aloittaa.',
    chatTitle: 'Liitä tämä keskusteluun', chatText: 'Tekoälykeskustelulle, johon AIMEAT on yhdistetty. Liitä teksti uuden keskustelun alkuun.',
    awayTitle: 'Tekoäly, jota ei voi yhdistää', awayText: 'Ota ensin tehtävä itsellesi. Kopioi sitten sen teksti tekoälylle ja tuo vastaus takaisin tähän.', awayTake: 'Vapaana', awayMine: 'Sinulla nyt', awayNone: 'Mitään ei ole juuri nyt vapaana.',
    awayBring: 'Tallenna vastaus', awayBad: 'Vastaus ei ole siinä muodossa, jota teksti pyysi. Pyydä tekoälyä vastaamaan pelkällä JSON-oliolla.', awayDone: 'Tallennettu: {what}', whichTool: 'Tekoälyn nimi',
    peopleTitle: 'Ihmiset', invites: 'Kutsuu jäseniä', aisHere: 'Täällä työskennelleet tekoälyt', noAis: 'Yksikään tekoäly ei ole vielä työskennellyt täällä', noAisHint: 'Sivu "Ota tekoäly mukaan" kertoo, miten aloitat.',
    tourTitle: 'Tutustu: {app}', tourProjects: 'Kaikki projektisi ja se, mikä niissä odottaa sinua. Uuden projektin teet täällä.', tourOverview: 'Missä mennään: mikä odottaa sinua ja mitä on tapahtunut viime käyntisi jälkeen.',
    tourKind: 'Täällä ovat kaikki nämä: {what}. Avaa yksi, niin voit lukea sen ja ottaa seuraavan askeleen.', tourAi: 'Täältä saat valmiin tekstin, jolla oma tekoälysi aloittaa tämän työn.', tourPeople: 'Kutsu muut mukaan täältä.', tourWhat: 'Mikä tämä on', chooseFirst: 'Avaa ensin projekti.',
  },
  es: {
    projects: 'Todos los proyectos', project: 'Proyecto', waitsForYou: 'Te espera', nothingWaits: 'Nada te espera.',
    noProjects: 'Todavía no hay proyectos', noProjectsHint: 'Crea el primero o pide a alguien que te invite al suyo.',
    newProject: 'Proyecto nuevo', newProjectText: 'El proyecto tiene sus propias personas. Nadie más lo ve.', make: 'Crear el proyecto', projectName: 'Nombre del proyecto',
    yourPlaces: 'Ya eres parte de estos grupos', openIt: 'Abrir', invited: 'Tienes una invitación', seeInvite: 'Leer la invitación', invitedBy: 'Te invita {who}', nWait: '{n} en espera', editIt: 'Editar',
    describe: 'Cuenta para qué es este proyecto', describeText: 'Todas las personas del proyecto y cada IA leen esto primero.', write: 'Escribirlo',
    notFound: 'No se encontró este proyecto. Quizá no tienes acceso.', readFailed: 'No se pudieron leer los proyectos: {why}',
    personStep: 'Espera a una persona: {what}', proposed: 'Propuesto: {what}', proposedWord: 'Propuesto',
    underWay: 'En curso', finished: 'Terminados', whichOnes: 'En curso o terminados', noneOpen: 'No hay nada en curso.', noneFinished: 'Todavía no hay nada terminado.',
    happened: 'Qué ha pasado', nothingYet: 'Todavía no ha pasado nada.', evAdded: '{who} agregó: {what}', evChanged: '{who} cambió: {what}', evStep: '{step}: {what}', somebody: 'Alguien',
    firstVisit: 'Es tu primera visita. Esto es lo último que ha pasado.', sinceN: '{n} novedades desde tu última visita, {at}.', sinceNone: 'Sin novedades desde tu última visita, {at}.',
    ai: 'Sumar una IA', aiLead: 'Elige la IA que usas y dale el texto de abajo. Después conoce las reglas, ve qué hacen los demás y toma su propio trabajo.',
    whichAi: 'Qué IA', aiClaude: 'Claude Code', aiAgents: 'Codex y otras', aiChat: 'Chat de IA', aiAway: 'Sin conexión',
    connectTitle: '1. Conéctala una vez', connectText: 'Ejecuta esto en una terminal. Después la IA te pide iniciar sesión.', fileTitle: '2. Pon esto en {file}', fileText: 'Va en la raíz de la carpeta de tu proyecto. La IA lo lee cada vez que empieza.',
    chatTitle: 'Pega esto en el chat', chatText: 'Para un chat de IA con AIMEAT conectado. Pégalo al inicio de una conversación nueva.',
    awayTitle: 'Una IA que no se puede conectar', awayText: 'Primero toma una tarea para ti. Después copia su texto a la IA y trae la respuesta aquí.', awayTake: 'Libre', awayMine: 'A tu cargo', awayNone: 'No hay nada libre ahora.',
    awayBring: 'Guardar la respuesta', awayBad: 'La respuesta no tiene la forma que pidió el texto. Pide a la IA que responda solo con el objeto JSON.', awayDone: 'Guardado: {what}', whichTool: 'Nombre de la IA',
    peopleTitle: 'Personas', invites: 'Invita a personas', aisHere: 'IA que han trabajado aquí', noAis: 'Ninguna IA ha trabajado aquí todavía', noAisHint: 'La página "Sumar una IA" dice cómo empezar.',
    tourTitle: 'Conoce {app}', tourProjects: 'Todos tus proyectos y lo que te espera en ellos. Aquí creas uno nuevo.', tourOverview: 'Cómo va todo: qué te espera y qué ha pasado desde tu última visita.',
    tourKind: 'Aquí están todos: {what}. Abre uno para leerlo y dar el siguiente paso.', tourAi: 'Aquí tienes un texto listo para que tu propia IA empiece este trabajo.', tourPeople: 'Invita aquí a los demás.', tourWhat: 'Qué es esto', chooseFirst: 'Primero abre un proyecto.',
  },
};

/** One text in the page's language. @param {string} key @param {Record<string, any>} [vars] @returns {string} */
export function t2(key, vars) {
  let s = (STRINGS[i18n.lang()] || STRINGS.en)[key] || STRINGS.en[key] || key;
  Object.keys(vars || {}).forEach(function (k) { s = s.split('{' + k + '}').join(String(/** @type {any} */ (vars)[k])); });
  return s;
}

/** The same text in every language of the kit, for a part that chooses the language itself. @param {string} key @param {(lang: string) => Record<string, any>} [vars] */
export function inEach(key, vars) {
  return Object.fromEntries(Object.keys(STRINGS).map(function (lang) {
    const v = vars ? vars(lang) : {};
    return [lang, Object.keys(v).reduce(function (s, k) { return s.split('{' + k + '}').join(String(v[k])); }, STRINGS[lang][key])];
  }));
}

/** A text of the app: as it is, from a function, or one per language. @param {any} v @returns {any} */
export function said(v) { return typeof v === 'function' ? v() : v && typeof v === 'object' ? v[i18n.lang()] || v.en || Object.values(v)[0] : v; }

/** @param {any} who */
const bare = (who) => String(who || '').split('@')[0];

/** Whether a stored name is an AI's: it says whose it is after a #. @param {any} who */
export function isAi(who) { return bare(who).indexOf('#') > 0; }

/** The signed-in person's account name, '' for nobody. */
export function meNow() {
  const auth = /** @type {any} */ (window).AIMEAT && /** @type {any} */ (window).AIMEAT.auth;
  const s = auth && auth.getSession && auth.getSession();
  return s ? bare(s.ghii || s.owner) : '';
}

/** Whether a stored name is the signed-in person's, or that of an AI of theirs. @param {any} who */
export function isMine(who) {
  const me = meNow().toLowerCase(), p = bare(who).toLowerCase();
  return !!me && (p === me || p.split('#')[1] === me);
}

/** A person or an AI as the page calls them. @param {any} who */
export function nameOf(who) {
  const p = bare(who).split('#');
  return p[1] ? p[0] + ' (' + p[1] + ')' : p[0];
}

/** The app's data model as the page declares it (#aimeat-model), {} without one. @returns {any} */
export function blockOf() {
  const node = document.getElementById('aimeat-model');
  try { return (node && JSON.parse(node.textContent || '')) || {}; } catch (e) { console.warn('[aimeat-atelier] #aimeat-model is not JSON:', e); return {}; }
}
