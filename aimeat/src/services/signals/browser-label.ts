/**
 * @file src/services/signals/browser-label.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A coarse label for the browser that sent a request, from its User-Agent: the browser
 *   family and major version, the operating system and whether it is a phone, a tablet or a
 *   computer ("Chrome 131 · Windows · desktop"). A machine reads as what it is: "bot: googlebot",
 *   "ai: claude" (visitor-class.ts decides that).
 *
 *   COARSE ON PURPOSE. The label is for an app owner reading why their page broke, so it keeps what
 *   tells browsers apart and drops what tells people apart: no minor version, no build, no device
 *   model, no language. Many visitors share one label.
 *
 *   The User-Agent is a string the client controls; nothing is granted or refused by this label.
 * @structure browserLabel(ua)
 * @usage const label = browserLabel(req.get('user-agent'));   // "Firefox 133 · Linux · desktop"
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial, for the app error reports (services/app/error-reports.ts).
 */
import { classifyVisitor } from './visitor-class.js';

/** [family, pattern whose first group is the major version]; the first match wins, so the order matters. */
const BROWSERS: Array<[string, RegExp]> = [
  ['Edge', /\bEdg(?:A|iOS)?\/(\d{1,4})/],
  ['Opera', /\bOPR\/(\d{1,4})/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d{1,4})/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d{1,4})/],
  ['Chrome', /\b(?:Chrome|CriOS)\/(\d{1,4})/],
  ['Safari', /\bVersion\/(\d{1,4})[.\d]* (?:Mobile\/\S{1,20} )?Safari\//],
];

const SYSTEMS: Array<[string, RegExp]> = [
  ['Windows', /Windows/],
  ['Android', /Android/],
  ['iOS', /iPhone|iPad|iPod/],
  ['macOS', /Mac OS X|Macintosh/],
  ['ChromeOS', /CrOS/],
  ['Linux', /Linux/],
];

/** The coarse label of the browser behind a User-Agent; "unknown" when there is none. */
export function browserLabel(userAgent: string | undefined | null): string {
  const ua = (userAgent ?? '').slice(0, 1000);
  if (!ua.trim()) return 'unknown';
  const visitor = classifyVisitor(ua);
  if (visitor.klass !== 'human') return `${visitor.klass}: ${visitor.aiAgent ?? visitor.matched ?? 'unknown'}`;
  let browser = 'other browser';
  for (const [family, re] of BROWSERS) {
    const m = re.exec(ua);
    if (m) { browser = `${family} ${m[1]}`; break; }
  }
  const os = SYSTEMS.find(([, re]) => re.test(ua))?.[0];
  const device = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'tablet'
    : /Mobi|iPhone|iPod/.test(ua) ? 'phone'
    : 'desktop';
  return [browser, os, device].filter(Boolean).join(' · ');
}
