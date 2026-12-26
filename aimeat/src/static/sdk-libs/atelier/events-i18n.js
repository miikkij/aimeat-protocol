/**
 * @file atelier/events-i18n.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of the week and the month that draw events: repeats, zones, several kinds, the day list and
 *   moving. A page replaces one through the kit's dictionary under `calendar.<key>`.
 * @structure STRINGS (en, fi, es) · te(key, vars) · dayName(day) · longDay(day) · monthName(month) ·
 *   wideHours() · hourText(hour)
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { i18n, t as kitWord } from './i18n.js';
import { calendar, time } from '../_core/format.js';

const STRINGS = {
  en: {
    'allDay': 'All day', 'more': '+{n} more', 'today': 'today', 'add': 'Add', 'addOn': 'Add on {day}', 'openDay': '{day}, events: {n}',
    'nothing': 'Nothing on these days', 'nothingDay': 'Nothing on this day.', 'loading': 'The calendar could not be loaded',
    'movable': 'Space picks this up, the arrows move it, Enter saves.', 'held': '{title}: {when}. Arrows move, Enter saves, Escape puts it back.',
    'saved': 'Saved: {title}, {when}.', 'back': '{title} is back at its earlier time.', 'notSaved': 'Not saved: {why}', 'noReason': 'the change was refused.',
    'gap': 'the clocks change and that time does not exist on that day.',
    'leftOut': 'Not shown: {names}.', 'andMore': '{names} and {n} more',
    'why.time': 'the time cannot be read', 'why.end': 'the end is before the start', 'why.zone': 'the time zone is not known', 'why.rule': 'the repeat cannot be read', 'why.many': 'it repeats too often to show',
    'unnamed': 'an event without a name', 'kinds': 'Colours',
  },
  fi: {
    'allDay': 'Koko päivä', 'more': '+{n} muuta', 'today': 'tänään', 'add': 'Lisää', 'addOn': 'Lisää päivälle {day}', 'openDay': '{day}, tapahtumia {n}',
    'nothing': 'Ei tapahtumia näinä päivinä', 'nothingDay': 'Ei tapahtumia.', 'loading': 'Kalenterin lataus epäonnistui',
    'movable': 'Välilyönti poimii tapahtuman, nuolet siirtävät sitä ja Enter tallentaa.', 'held': '{title}: {when}. Nuolet siirtävät, Enter tallentaa, Esc palauttaa.',
    'saved': 'Tallennettu: {title}, {when}.', 'back': '{title} on taas entisellä ajallaan.', 'notSaved': 'Ei tallennettu: {why}', 'noReason': 'muutosta ei hyväksytty.',
    'gap': 'kelloja siirretään, eikä tätä kellonaikaa ole sinä päivänä.',
    'leftOut': 'Ei näytetä: {names}.', 'andMore': '{names} ja {n} muuta',
    'why.time': 'aikaa ei voi lukea', 'why.end': 'loppu on ennen alkua', 'why.zone': 'aikavyöhykettä ei tunneta', 'why.rule': 'toistoa ei voi lukea', 'why.many': 'toistuu liian tiheään',
    'unnamed': 'nimetön tapahtuma', 'kinds': 'Värit',
  },
  es: {
    'allDay': 'Todo el día', 'more': '+{n} más', 'today': 'hoy', 'add': 'Añadir', 'addOn': 'Añadir el {day}', 'openDay': '{day}, eventos: {n}',
    'nothing': 'No hay nada en estos días', 'nothingDay': 'No hay nada este día.', 'loading': 'No se pudo cargar el calendario',
    'movable': 'Espacio lo toma, las flechas lo mueven e Intro lo guarda.', 'held': '{title}: {when}. Las flechas lo mueven, Intro lo guarda y Escape lo devuelve.',
    'saved': 'Guardado: {title}, {when}.', 'back': '{title} vuelve a su hora anterior.', 'notSaved': 'No se guardó: {why}', 'noReason': 'no se aceptó el cambio.',
    'gap': 'cambia la hora y ese día esa hora no existe.',
    'leftOut': 'No se muestra: {names}.', 'andMore': '{names} y {n} más',
    'why.time': 'no se puede leer la hora', 'why.end': 'termina antes de empezar', 'why.zone': 'no se conoce la zona horaria', 'why.rule': 'no se puede leer la repetición', 'why.many': 'se repite demasiado',
    'unnamed': 'un evento sin nombre', 'kinds': 'Colores',
  },
};

/** @param {string} key @param {Record<string, string|number>} [vars] @returns {string} */
export function te(key, vars) {
  const hosted = kitWord('calendar.' + key, vars);
  if (hosted !== 'calendar.' + key) return hosted;
  const table = /** @type {Record<string, string>} */ (STRINGS[/** @type {'en'|'fi'|'es'} */ (i18n.lang())] || STRINGS.en);
  const text = table[key] || /** @type {Record<string, string>} */ (STRINGS.en)[key] || '';
  return vars ? text.replace(/\{(\w+)\}/g, function (whole, name) { return vars[name] == null ? whole : String(vars[name]); }) : text;
}

const weekday = (/** @type {string} */ day) => new Date(day.slice(0, 10) + 'T12:00:00Z').getUTCDay();
/** 'ma 22.3.': the weekday in the kit's language, the date as the person writes it. @param {string} day  a day, or a clock time on it */
export const dayName = (day) => kitWord('wd' + weekday(day)) + ' ' + calendar(day.slice(0, 10), { day: 'numeric', month: 'numeric' });
/** 'Maanantai 22.3.' @param {string} day */
export function longDay(day) {
  // eslint-disable-next-line aimeat/no-raw-locale-format -- a month's or weekday's name alone is a word, and a word follows the language of the page, not the region
  const name = new Intl.DateTimeFormat(i18n.lang(), { weekday: 'long', timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));
  return name.charAt(0).toUpperCase() + name.slice(1) + ' ' + calendar(day, { day: 'numeric', month: 'numeric' });
}
/** 'Maaliskuu 2027'. @param {string} month  'YYYY-MM' */
export function monthName(month) {
  // eslint-disable-next-line aimeat/no-raw-locale-format -- a month's or weekday's name alone is a word, and a word follows the language of the page, not the region
  const name = new Intl.DateTimeFormat(i18n.lang(), { month: 'long', timeZone: 'UTC' }).format(new Date(month + '-15T12:00:00Z'));
  return name.charAt(0).toUpperCase() + name.slice(1) + ' ' + month.slice(0, 4);
}
/** Whether hours are written with am and pm, which takes more room. */
export const wideHours = () => hourText('12:00').length > 5;
/** '14:00' as the person reads hours, never broken before its PM; the clock time itself, whatever zone the browser is in. @param {string} hour */
export const hourText = (hour) => time(new Date('2026-01-05T' + (hour === '24:00' ? '00:00' : hour) + ':00Z'), { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).replace(/ /g, '\u00a0');
