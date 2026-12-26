/**
 * @file atelier/events-lib.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the calendar parts share before anything is drawn: the served calendar library, loaded once when
 *   the page has not loaded it, the person's own time zone, and day arithmetic on 'YYYY-MM-DD' that no zone moves.
 * @structure calendarLib() · needCalendarLib() · homeZone() · todayIn(zone) · dayOn · daysBetween · weekStartOf ·
 *   weekNo · minuteOf · hourAt · wallAt
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { NODE_URL } from '../_core/config.js';

const DAY = 864e5;
const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
const ns = () => /** @type {any} */ (window).AIMEAT || {};

/** AIMEAT.calendar, or null while the page does not have it. @returns {any} */
export function calendarLib() {
  const lib = ns().calendar;
  return lib && typeof lib.occurrences === 'function' ? lib : null;
}

/** @type {Promise<any>|null} */
let asked = null;
/** The library, loaded when it is not there. A failed load can be asked again. @returns {Promise<any>} */
export function needCalendarLib() {
  const there = calendarLib();
  if (there) return Promise.resolve(there);
  if (asked) return asked;
  asked = new Promise(function (ok, fail) {
    const s = document.createElement('script');
    const failed = function () { asked = null; s.remove(); fail(new Error('aimeat-calendar.js could not be loaded')); };
    s.src = NODE_URL + '/v1/libs/aimeat-calendar.js';
    s.onload = function () { const lib = calendarLib(); if (lib) ok(lib); else failed(); };
    s.onerror = failed;
    document.head.appendChild(s);
  });
  return asked;
}

/** The person's own zone: their setting, else the browser's. @returns {string} */
export function homeZone() {
  const fmt = ns().fmt;
  const set = fmt && typeof fmt.timezone === 'function' ? fmt.timezone() : null;
  return set || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** The day it is in a zone now. @param {string} zone @returns {string} */
export function todayIn(zone) {
  // eslint-disable-next-line aimeat/no-raw-locale-format -- reads the numbers of a zone's day; no reader sees a text from it
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const of = (/** @type {string} */ type) => (parts.find(function (p) { return p.type === type; }) || { value: '' }).value;
  return of('year') + '-' + of('month') + '-' + of('day');
}

const noonOf = (/** @type {string} */ day) => Date.parse(day.slice(0, 10) + 'T12:00:00Z');
/** The day `n` days on. @param {string} day @param {number} n */
export const dayOn = (day, n) => new Date(noonOf(day) + n * DAY).toISOString().slice(0, 10);
/** How many days `b` is after `a`. @param {string} a @param {string} b */
export const daysBetween = (a, b) => Math.round((noonOf(b) - noonOf(a)) / DAY);
/** The first day of a day's week. @param {string} day @param {number} [start]  0 for Sunday, 1 for Monday */
export const weekStartOf = (day, start) => dayOn(day, -((new Date(noonOf(day)).getUTCDay() - (start === 0 ? 0 : 1) + 7) % 7));
/** The number of a week as calendars count it: the week of the year's first Thursday is the first. @param {string} day */
export function weekNo(day) {
  const thursday = dayOn(weekStartOf(day), 3);
  return Math.floor(daysBetween(thursday.slice(0, 4) + '-01-01', thursday) / 7) + 1;
}
/** Minutes from midnight of 'YYYY-MM-DDTHH:mm' or 'HH:mm'. @param {string} at */
export function minuteOf(at) { const hour = at.slice(-5); return Number(hour.slice(0, 2)) * 60 + Number(hour.slice(3, 5)); }
/** 'HH:mm' of a number of minutes; 1440 is '24:00'. @param {number} minute */
export const hourAt = (minute) => two(Math.floor(minute / 60)) + ':' + two(minute % 60);
/** The clock time `minutes` after a day's midnight. @param {string} day @param {number} minutes */
export const wallAt = (day, minutes) => dayOn(day, Math.floor(minutes / 1440)) + 'T' + hourAt(((minutes % 1440) + 1440) % 1440);
