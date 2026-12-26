/**
 * @file test/helpers/sanctions-list-shape.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sanctions list of the real size and shape, with invented people and companies, and the
 *   ordinary customer names that a list like it is screened with.
 *
 *   SHAPE. About 5 800 entries with about 25 000 names: three quarters are persons. A Russian or
 *   Belarusian person is written as given name, patronymic and surname, often again in Cyrillic, with a
 *   second transliteration and sometimes without the patronymic; an Arabic person has three to six name
 *   parts, an "Abu" alias and often a single-word alias; the rest are Korean, Persian and Western names.
 *   Every surname is put together from syllables, so no real person is listed; given names are ordinary
 *   ones, because a screening's false alarms come from them.
 * @structure realShapeList() · nameCount() · finnishNames() · russianNames() · arabicNames() · finnishCompanies()
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import type { SanctionsEntry, SanctionsList } from '../../src/services/kyc/screening/internal/index.js';

function random(seed: number): (n: number) => number {
  let s = seed;
  return (n) => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return (s >>> 8) % n; };
}

const RU_GIVEN = ['Sergei', 'Aleksandr', 'Dmitry', 'Andrei', 'Aleksei', 'Vladimir', 'Igor', 'Oleg', 'Yuri', 'Evgeny', 'Mikhail', 'Nikolai', 'Viktor', 'Pavel', 'Roman', 'Maksim', 'Konstantin', 'Anatoly', 'Valery', 'Boris', 'Ivan', 'Denis', 'Anton', 'Vadim', 'Elena', 'Olga', 'Natalia', 'Irina', 'Tatiana', 'Maria', 'Anna', 'Marina'];
const RU_VARIANT: Record<string, string> = { Sergei: 'Sergey', Aleksandr: 'Alexander', Dmitry: 'Dmitri', Andrei: 'Andrey', Aleksei: 'Alexey', Yuri: 'Yury', Evgeny: 'Yevgeny', Nikolai: 'Nikolay', Maksim: 'Maxim', Anatoly: 'Anatoli', Valery: 'Valeri', Natalia: 'Nataliya', Tatiana: 'Tatyana', Maria: 'Mariya' };
const PATRONYMIC = ['Aleksandrovich', 'Sergeevich', 'Vladimirovich', 'Nikolaevich', 'Viktorovich', 'Ivanovich', 'Mikhailovich', 'Yurievich', 'Anatolievich', 'Petrovich', 'Alekseevich', 'Borisovich', 'Olegovich', 'Pavlovich', 'Andreevich', 'Leonidovich', 'Igorevich', 'Evgenievich', 'Valerievich', 'Dmitrievich'];
const RU_STEM_A = ['Bel', 'Chern', 'Gor', 'Dub', 'Kras', 'Lom', 'Mor', 'Nov', 'Ozer', 'Pol', 'Rog', 'Sok', 'Tar', 'Uvar', 'Vor', 'Zav', 'Kuz', 'Shil', 'Gus', 'Yar', 'Med', 'Lap', 'Ryb', 'Star'];
const RU_STEM_B = ['ak', 'en', 'il', 'ol', 'ush', 'ych', 'ar', 'im', 'ot', 'ur', 'ent', 'ad'];
const RU_END = ['ov', 'ev', 'in', 'sky', 'enko', 'ovich'];
const AR_GIVEN = ['Mohammed', 'Ahmed', 'Ali', 'Hassan', 'Hussein', 'Abdullah', 'Khalid', 'Omar', 'Ibrahim', 'Yusuf', 'Mustafa', 'Mahmoud', 'Saleh', 'Said', 'Nasser', 'Tariq', 'Walid', 'Faisal', 'Karim', 'Hamid', 'Jamal', 'Samir', 'Bashar', 'Adel', 'Imad'];
const AR_ROOT = ['Tik', 'Shar', 'Zaw', 'Mas', 'Bagh', 'Kub', 'Nuw', 'Raf', 'Qas', 'Haw', 'Dul', 'Jab', 'Sam', 'Far', 'Ghur'];
const AR_END = ['riti', 'ahiri', 'awi', 'rani', 'dadi', 'aysi', 'ammi', 'imi', 'oudi', 'illi'];
const FA_GIVEN = ['Reza', 'Mehdi', 'Hossein', 'Ali', 'Mohammad', 'Saeed', 'Majid', 'Hamid', 'Javad', 'Abbas'];
const KO = ['Kim', 'Ri', 'Pak', 'Choe', 'Jong', 'Kang', 'Chol', 'Yong', 'Su', 'Hyok', 'Song', 'Nam', 'Il', 'Ho', 'Myong', 'Chun', 'Kwang', 'Tae'];
const WEST_GIVEN = ['Jean', 'Pierre', 'Joseph', 'Peter', 'Maria', 'Anna', 'Alexander', 'Mikael', 'Johan', 'Stefan', 'Milan', 'Daniel', 'David', 'Robert', 'Paul', 'Laura', 'Emma', 'Martin', 'Thomas', 'Elias'];
const SYL = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'to', 'vi', 'ze', 'da', 'ri', 'po', 'gu', 'he', 'bo', 'lan', 'mar', 'sen', 'tal', 'vek'];
const CO_HEAD = ['Al', 'Nor', 'Gol', 'Mer', 'Star', 'Vol', 'Ural', 'Balt', 'Cas', 'Ori', 'Kav', 'Sib', 'Pet', 'Tek', 'Dar'];
const CO_MID = ['tika', 'mash', 'neft', 'line', 'tron', 'avia', 'stroy', 'prom', 'dan', 'gaz', 'kon', 'lux', 'port', 'vek'];
const CO_TAIL = ['Trading LLC', 'Shipping Company', 'General Trading FZE', 'Engineering', 'Industries', 'Holding', 'Bank', 'Logistics Ltd', 'Research Institute', 'Group', 'Energy', 'Plant', 'Technologies LLC', 'International'];

const CYR: Record<string, string> = { shch: 'щ', zh: 'ж', kh: 'х', ch: 'ч', sh: 'ш', yu: 'ю', ya: 'я', a: 'а', b: 'б', v: 'в', g: 'г', d: 'д', e: 'е', z: 'з', i: 'и', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', r: 'р', s: 'с', t: 'т', u: 'у', f: 'ф', y: 'й', x: 'кс', h: 'х', c: 'ц', j: 'ж' };
const cyrillic = (s: string): string => s.toLowerCase().replace(/shch|zh|kh|ch|sh|yu|ya|[a-z]/g, (m) => CYR[m] ?? m);

function pick<T>(r: (n: number) => number, a: readonly T[]): T { return a[r(a.length)]; }

/** The invented surnames, the same for the list and for the customers, so surnames do meet. */
function ruSurname(r: (n: number) => number): string { return pick(r, RU_STEM_A) + pick(r, RU_STEM_B) + pick(r, RU_END); }
function arSurname(r: (n: number) => number): string { return pick(r, AR_ROOT) + pick(r, AR_END); }

/** One list of about 5 800 entries and 25 000 names. */
export function realShapeList(version = 'real-shape'): SanctionsList {
  const r = random(20261223);
  const entries: SanctionsEntry[] = [];
  const person = (names: string[], country: string): void => {
    entries.push({ source: 'eu-fsf', id: `gen-${entries.length}`, kind: 'person', names: [...new Set(names)], birthDates: [String(1940 + r(60))], countries: [country], programme: 'TEST' });
  };
  for (let i = 0; i < 2300; i++) {
    const g = pick(r, RU_GIVEN); const p = pick(r, PATRONYMIC); const s = ruSurname(r); const g2 = RU_VARIANT[g] ?? g;
    const names = [`${g} ${p} ${s.toUpperCase()}`, `${g2} ${p} ${s}`, `${cyrillic(g)} ${cyrillic(p)} ${cyrillic(s)}`];
    if (i % 2 === 0) names.push(`${g} ${s}`);
    if (i % 3 === 0) names.push(`${s} ${g2}`, `${g2} ${p} ${s.replace(/sky$/, 'skiy').replace(/ev$/, 'yev')}`);
    person(names, 'RU');
  }
  for (let i = 0; i < 1200; i++) {
    const parts = Array.from({ length: 2 + r(3) }, () => pick(r, AR_GIVEN)); const s = arSurname(r);
    const names = [`${parts.join(' ')} al-${s}`, `${parts[0]} ${parts[1]} Al ${s}`, `Abu ${pick(r, AR_GIVEN)}`, `${parts[0]} al-${s}`];
    if (i % 2 === 0) names.push(pick(r, AR_GIVEN), `${parts[0].replace('Mohammed', 'Muhammad')} ${parts.slice(1).join(' ')} ${s}`, `Abu ${pick(r, AR_GIVEN)} al-${s}`);
    person(names, 'SY');
  }
  for (let i = 0; i < 500; i++) {
    const s = pick(r, SYL) + pick(r, SYL) + pick(r, ['zadeh', 'pour', 'i', 'ian', 'nejad']);
    const g = pick(r, FA_GIVEN);
    person([`${g} ${s}`, `${g} ${pick(r, FA_GIVEN)} ${s}`, `${s} ${g}`], 'IR');
  }
  for (let i = 0; i < 200; i++) { const n = [pick(r, KO), pick(r, KO), pick(r, KO)]; person([n.join(' '), `${n[0]} ${n[1]}-${n[2].toLowerCase()}`], 'KP'); }
  for (let i = 0; i < 300; i++) {
    const s = pick(r, SYL) + pick(r, SYL) + pick(r, SYL); const g = pick(r, WEST_GIVEN);
    person([`${g} ${pick(r, WEST_GIVEN)} ${s}`, `${g} ${s}`, s], 'CD');
  }
  for (let i = 0; i < 1300; i++) {
    const w = pick(r, CO_HEAD) + pick(r, CO_MID); const t = pick(r, CO_TAIL); const w2 = pick(r, CO_HEAD) + pick(r, CO_MID);
    entries.push({ source: 'eu-fsf', id: `ent-${i}`, kind: 'entity', names: [...new Set([`${w} ${t}`, `${w} ${w2} ${pick(r, CO_TAIL)}`, `JSC ${w} ${t}`, i % 4 === 0 ? w : `${w} ${pick(r, CO_TAIL)}`])], birthDates: [], countries: ['RU'], programme: 'TEST' });
  }
  return { source: 'eu-fsf', version, entries };
}

export function nameCount(list: SanctionsList): number { return list.entries.reduce((n, e) => n + e.names.length, 0); }

const FI_GIVEN = ['Matti', 'Juha', 'Mikko', 'Timo', 'Kari', 'Seppo', 'Jari', 'Jukka', 'Reijo', 'Pekka', 'Mika', 'Janne', 'Eino', 'Veikko', 'Ville', 'Maria', 'Anna', 'Liisa', 'Helena', 'Johanna', 'Kaisa', 'Marja', 'Tuula', 'Laura', 'Elina', 'Alexander', 'Mikael', 'Johannes', 'Olavi', 'Tapani', 'Emilia', 'Sofia', 'Aino', 'Aune', 'Ritva', 'Elias', 'Oliver', 'Leo', 'Peter', 'Daniel'];
const FI_SURNAME = ['Korhonen', 'Virtanen', 'Mäkinen', 'Nieminen', 'Mäkelä', 'Hämäläinen', 'Laine', 'Heikkinen', 'Koskinen', 'Järvinen', 'Lehtonen', 'Lehtinen', 'Saarinen', 'Salminen', 'Heinonen', 'Niemi', 'Heikkilä', 'Kinnunen', 'Salonen', 'Turunen', 'Salo', 'Laitinen', 'Tuominen', 'Rantanen', 'Karjalainen', 'Jokinen', 'Mattila', 'Savolainen', 'Lahtinen', 'Ahonen', 'Johansson', 'Karlsson', 'Lindström', 'Nyman', 'Holm', 'Sandberg', 'Aalto', 'Harju', 'Kallio', 'Koski'];

/** 200 ordinary Finnish names: common given names with common surnames, every third with a second given name. */
export function finnishNames(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 200; i++) {
    const g = FI_GIVEN[i % 40]; const s = FI_SURNAME[(i * 7 + Math.floor(i / 40)) % 40];
    out.push(i % 3 === 0 ? `${g} ${FI_GIVEN[(i * 11 + 5) % 40]} ${s}` : `${g} ${s}`);
  }
  return out;
}
/** 100 invented customers with Russian names from the same name stock as the list, half with a patronymic. */
export function russianNames(): string[] {
  const r = random(77);
  return Array.from({ length: 100 }, (_, i) => (i % 2 ? `${pick(r, RU_GIVEN)} ${ruSurname(r)}` : `${pick(r, RU_GIVEN)} ${pick(r, PATRONYMIC)} ${ruSurname(r)}`));
}
/** 100 invented customers with Arabic names from the same name stock as the list. */
export function arabicNames(): string[] {
  const r = random(78);
  return Array.from({ length: 100 }, (_, i) => (i % 2 ? `${pick(r, AR_GIVEN)} ${pick(r, AR_GIVEN)} ${arSurname(r)}` : `${pick(r, AR_GIVEN)} Al-${arSurname(r)}`));
}
/** 100 ordinary Finnish company names. */
export function finnishCompanies(): string[] {
  const tail = ['Oy', 'Rakennus Oy', 'Trading Oy', 'Group Oyj', 'Kuljetus Oy', 'International Oy', 'Logistics Oy', 'Invest Oy', 'Engineering Oy', 'Palvelut Oy'];
  return Array.from({ length: 100 }, (_, i) => `${i % 2 ? FI_SURNAME[i % 40] : ['Pohjola', 'Nordic Star', 'Baltic', 'Lahden', 'Suomen', 'Saimaa', 'Lappi', 'Turun'][i % 8]} ${tail[(i * 3) % 10]}`);
}
