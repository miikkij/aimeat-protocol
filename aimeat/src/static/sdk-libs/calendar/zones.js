/**
 * @file calendar/zones.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The zone names calendar programs write into ICS files, as names of the time zone database. Outlook and
 *   Exchange write Windows names ("FLE Standard Time"), some programs a path that ends in the database name
 *   ("/mozilla.org/20050126_1/Europe/Helsinki"), and others a name of their own with X-LIC-LOCATION beside it.
 *   The Windows names are the ones of the CLDR table, each with its principal zone; FLE (Finland, Lithuania, Estonia)
 *   is Helsinki here and Kyiv there, which keep the same time.
 * @structure WINDOWS · zoneName(tzid, locations)
 * @version-history
 *   v1.0.0 - 2026-12-26 - Written for files from Outlook.
 */
import { Temporal } from './time.js';

// One line a region: "Windows name=database name", without the words " Standard Time".
const WINDOWS = new Map(`Dateline=Etc/GMT+12|UTC-11=Etc/GMT+11|Aleutian=America/Adak|Hawaiian=Pacific/Honolulu|Marquesas=Pacific/Marquesas|Alaskan=America/Anchorage|UTC-09=Etc/GMT+9
Pacific=America/Los_Angeles|Pacific Standard Time (Mexico)=America/Tijuana|UTC-08=Etc/GMT+8|US Mountain=America/Phoenix|Mountain=America/Denver|Mountain Standard Time (Mexico)=America/Mazatlan|Yukon=America/Whitehorse
Central America=America/Guatemala|Central=America/Chicago|Central Standard Time (Mexico)=America/Mexico_City|Canada Central=America/Regina|Easter Island=Pacific/Easter
SA Pacific=America/Bogota|Eastern=America/New_York|Eastern Standard Time (Mexico)=America/Cancun|US Eastern=America/Indiana/Indianapolis|Haiti=America/Port-au-Prince|Cuba=America/Havana|Turks And Caicos=America/Grand_Turk
Paraguay=America/Asuncion|Atlantic=America/Halifax|Venezuela=America/Caracas|Central Brazilian=America/Cuiaba|SA Western=America/La_Paz|Pacific SA=America/Santiago|Newfoundland=America/St_Johns
Tocantins=America/Araguaina|E. South America=America/Sao_Paulo|SA Eastern=America/Cayenne|Argentina=America/Argentina/Buenos_Aires|Greenland=America/Nuuk|Montevideo=America/Montevideo|Magallanes=America/Punta_Arenas|Saint Pierre=America/Miquelon|Bahia=America/Bahia
UTC-02=Etc/GMT+2|Mid-Atlantic=Etc/GMT+2|Azores=Atlantic/Azores|Cape Verde=Atlantic/Cape_Verde|GMT=Europe/London|Greenwich=Atlantic/Reykjavik|Sao Tome=Africa/Sao_Tome|Morocco=Africa/Casablanca
W. Europe=Europe/Berlin|Central Europe=Europe/Budapest|Romance=Europe/Paris|Central European=Europe/Warsaw|W. Central Africa=Africa/Lagos|Namibia=Africa/Windhoek
Jordan=Asia/Amman|GTB=Europe/Bucharest|Middle East=Asia/Beirut|Egypt=Africa/Cairo|E. Europe=Europe/Chisinau|Syria=Asia/Damascus|West Bank=Asia/Hebron|South Africa=Africa/Johannesburg|FLE=Europe/Helsinki|Israel=Asia/Jerusalem|South Sudan=Africa/Juba|Kaliningrad=Europe/Kaliningrad|Sudan=Africa/Khartoum|Libya=Africa/Tripoli
Arabic=Asia/Baghdad|Turkey=Europe/Istanbul|Arab=Asia/Riyadh|Belarus=Europe/Minsk|Russian=Europe/Moscow|E. Africa=Africa/Nairobi|Volgograd=Europe/Volgograd|Iran=Asia/Tehran
Arabian=Asia/Dubai|Astrakhan=Europe/Astrakhan|Azerbaijan=Asia/Baku|Russia Time Zone 3=Europe/Samara|Mauritius=Indian/Mauritius|Saratov=Europe/Saratov|Georgian=Asia/Tbilisi|Caucasus=Asia/Yerevan|Afghanistan=Asia/Kabul
West Asia=Asia/Tashkent|Qyzylorda=Asia/Qyzylorda|Ekaterinburg=Asia/Yekaterinburg|Pakistan=Asia/Karachi|India=Asia/Kolkata|Sri Lanka=Asia/Colombo|Nepal=Asia/Kathmandu|Central Asia=Asia/Bishkek|Bangladesh=Asia/Dhaka|Omsk=Asia/Omsk|Myanmar=Asia/Yangon
SE Asia=Asia/Bangkok|Altai=Asia/Barnaul|W. Mongolia=Asia/Hovd|North Asia=Asia/Krasnoyarsk|N. Central Asia=Asia/Novosibirsk|Tomsk=Asia/Tomsk
China=Asia/Shanghai|North Asia East=Asia/Irkutsk|Singapore=Asia/Singapore|W. Australia=Australia/Perth|Taipei=Asia/Taipei|Ulaanbaatar=Asia/Ulaanbaatar|Aus Central W.=Australia/Eucla
Transbaikal=Asia/Chita|Tokyo=Asia/Tokyo|North Korea=Asia/Pyongyang|Korea=Asia/Seoul|Yakutsk=Asia/Yakutsk|Cen. Australia=Australia/Adelaide|AUS Central=Australia/Darwin
E. Australia=Australia/Brisbane|AUS Eastern=Australia/Sydney|West Pacific=Pacific/Port_Moresby|Tasmania=Australia/Hobart|Vladivostok=Asia/Vladivostok|Lord Howe=Australia/Lord_Howe
Bougainville=Pacific/Bougainville|Russia Time Zone 10=Asia/Srednekolymsk|Magadan=Asia/Magadan|Norfolk=Pacific/Norfolk|Sakhalin=Asia/Sakhalin|Central Pacific=Pacific/Guadalcanal|Russia Time Zone 11=Asia/Kamchatka
New Zealand=Pacific/Auckland|UTC+12=Etc/GMT-12|Kamchatka=Asia/Kamchatka|Fiji=Pacific/Fiji|Chatham Islands=Pacific/Chatham|UTC+13=Etc/GMT-13|Tonga=Pacific/Tongatapu|Samoa=Pacific/Apia|Line Islands=Pacific/Kiritimati
tzone://Microsoft/Utc=UTC|Coordinated Universal Time=UTC|Greenwich Mean Time=UTC`.split(/[|\n]/).map(pair => { const at = pair.lastIndexOf('='); return [pair.slice(0, at).toLowerCase(), pair.slice(at + 1)]; }));

const known = new Map();
/** Whether the runtime's time zone data has the name. */
function isZone(name) {
  if (known.size > 2000) known.clear();
  if (!known.has(name)) {
    let ok = true;
    try { Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(name); }
    catch (error) { if (!(error instanceof RangeError)) throw error; ok = false; }
    known.set(name, ok);
  }
  return known.get(name);
}

/**
 * The time zone database's name for a TZID, or null when it is not known. A name the runtime knows stays as written.
 * @param {string} tzid @param {Map<string, string>} [locations] X-LIC-LOCATION of the file's own zones, by TZID
 * @returns {string|null}
 */
export function zoneName(tzid, locations) {
  const name = String(tzid || '').trim();
  if (!name) return null;
  if (isZone(name)) return name;
  const plain = name.toLowerCase(), windows = WINDOWS.get(plain) || WINDOWS.get(plain.replace(/ (standard|daylight|summer) time$/, ''));
  if (windows && isZone(windows)) return windows;
  const parts = name.split('/').filter(Boolean), tail = [parts.slice(-3).join('/'), parts.slice(-2).join('/')];
  return [locations?.get(name), ...(parts.length > 2 ? tail : [])].find(zone => zone && isZone(zone)) || null;
}
