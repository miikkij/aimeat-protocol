/**
 * @file public/views/appcat/app-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words a need is written with, in Finnish, English and Spanish: one row is one thing
 *   under all its names. Two readers: the search (app-search.js) finds an app described in another
 *   language than the person wrote in (`lasku` finds an app about invoices), and the category buttons
 *   (app-needs.js) read which group a word belongs to. Most published apps describe themselves in one
 *   language only, so without these rows a Finnish sentence finds an English app only by its name.
 *
 *   A row is [group, words]. The group is one of NEEDS in app-needs.js, or '' when the word belongs to
 *   none by itself (a calendar serves a family as well as a project), or `how` when the word tells how
 *   and not what (tracking), which alone finds nothing useful. Words are compared by stem, so one
 *   form of each is enough, and a word stands in one row only. Data only.
 * @structure CONCEPTS
 * @usage import { CONCEPTS } from './app-words.js';
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: the words of the new Apps view's search and categories (Jouni, 2026-12-26).
 */

/** @type {Array<[string, string]>} */
export const CONCEPTS = [
  ['sales', 'asiakas asiakkuus asiakasrekisteri customer client crm cliente'],
  ['sales', 'myynti myyjä kauppa sales selling venta ventas vendedor'],
  ['sales', 'tarjous quote quotation deals cotización'],
  ['sales', 'liidi prospekti prospecting pipeline leads prospecto'],
  ['sales', 'markkinointi mainos kampanja marketing campaign advertising mercadeo publicidad campaña'],
  ['money', 'lasku laskutus invoice invoicing bill bills factura facturación'],
  ['money', 'kirjanpito tilitoimisto accounting bookkeeping accountant contabilidad contable'],
  ['money', 'budjetti budget kassavirta cashflow presupuesto'],
  ['money', 'talous raha finance money finanzas dinero'],
  ['money', 'kulu kuitti expense receipt gasto recibo'],
  ['money', 'vero verotus alv tax vat impuesto iva'],
  ['money', 'palkka palkkalaskuri payroll salary wage nómina salario'],
  ['money', 'sijoitus osake velka investment stock debt inversión deuda'],
  ['work', 'projekti hanke project proyecto'],
  ['work', 'tehtävä työtehtävä työlista todo task kanban tarea pendientes'],
  ['work', 'työaika työtunti tuntikirjaus työvuoro timesheet'],
  ['work', 'aikataulu schedule planning suunnitelma planificación'],
  ['work', 'varasto tuotanto inventory warehouse production inventario almacén producción'],
  ['work', 'sopimus contract contrato'],
  ['work', 'taulukko spreadsheet hoja'],
  ['work', 'dokumentti asiakirja document documento'],
  ['work', 'tavoite strategia goal strategy meta estrategia'],
  ['team', 'tiimi team equipo'],
  ['team', 'päätös decision decide decisión'],
  ['team', 'kokous palaveri meeting reunión'],
  ['team', 'pöytäkirja muistio minutes acta'],
  ['team', 'äänestys vote voting poll votación encuesta'],
  ['team', 'työpaja workshop retrospective retrospektiivi taller'],
  ['team', 'palaute feedback comentarios'],
  ['team', 'yhteistyö collaboration colaboración'],
  ['own', 'perhe suku family familia'],
  ['own', 'koti kotityö home household chores hogar casa'],
  ['own', 'resepti ruoka ateria recipe food meal receta comida'],
  ['own', 'ostoslista ostos kauppalista shopping groceries compras'],
  ['own', 'päiväkirja journal diary diario'],
  ['own', 'terveys hyvinvointi health wellbeing salud bienestar'],
  ['own', 'liikunta treeni urheilu fitness workout sport ejercicio deporte'],
  ['own', 'matka loma travel trip vacation viaje vacaciones'],
  ['own', 'lapsi lapset kids children niños'],
  ['own', 'harrastus käsityö hobby crafts pasatiempo'],
  ['own', 'puutarha lemmikki garden pet jardín mascota'],
  ['own', 'opiskelu oppiminen harjoittelu studying learning estudio aprendizaje'],
  ['own', 'musiikki soitin music música'],
  ['own', 'valokuva photo fotografía'],
  ['games', 'peli videopeli game juego'],
  ['games', 'lautapeli korttipeli boardgame cardgame pasianssi solitaire'],
  ['games', 'arcade platformer roguelite'],
  ['games', 'pulma visailu tietovisa puzzle quiz trivia rompecabezas'],
  ['', 'kalenteri calendar calendario'],
  ['', 'muistiinpano notes notas apuntes'],
  ['how', 'seuranta hallinta tracking tracker seguimiento'],
  ['', 'muistutus reminder recordatorio'],
  ['', 'ajanvaraus varaus booking reservation reserva cita'],
  ['', 'kartta map mapa'],
  ['', 'sää weather clima'],
  ['', 'uutinen news noticias'],
  ['', 'raportti report informe'],
  ['', 'kysely lomake survey form formulario'],
  ['', 'kuva piirtäminen image drawing imagen dibujo'],
  ['', 'käännös kieli translation language traducción idioma'],
  ['', 'tietoturva security seguridad'],
  ['', 'koulutus kurssi training course curso capacitación'],
  ['', 'tapahtuma event evento'],
  ['', 'haastattelu interview entrevista'],
  ['', 'työhakemus ansioluettelo resume currículum'],
];
