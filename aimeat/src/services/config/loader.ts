/**
 * @file src/services/config/loader.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Unified config loader that reads raw config values from environment variables and
 *   config files (aimeat.ini / aimeat.json / .env), normalizing each source to a dot-path keyed
 *   string map; typed parsing happens later via parseConfigValue().
 *
 * @structure
 *   - loadEnvSource: maps AIMEAT_* env vars to dot-path string values
 *   - loadFileSource: locates and parses an ini/json/.env config file into dot-path values
 *   - readConfigFile: one file, or why it could not be read; unreadConfigFiles: the files a start
 *     passed over because they could not be read
 *   - envFileText: a value as parseEnvFile reads it back
 *   - flattenToStrings/parseEnvFile (helpers): normalize nested/env formats to dot-paths
 *
 * @version-history
 *   2026-12-23 — readConfigFile(): a config file that is there and cannot be read says so, with the reason
 *     and never a piece of the text; unreadConfigFiles() names the ones a start passed over
 *     (security review portion 50, F-a16d8ed388). A quoted value in a .env file may span lines, and
 *     envFileText() writes the values one plain line does not hold (portion 50, C1).
 *   2026-12-23 — A setting that is a list or a JSON object is read from a file as one value: a list of
 *     objects became `[object Object]` and an object a group of unknown names (security review portion 50, C1).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

/**
 * Unified config loader — reads values from env vars and config files.
 *
 * Each source normalizes to Record<string, string> keyed by dot-path.
 * Typed parsing happens later via parseConfigValue() when values are
 * applied to the AimeatConfig object.
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseIni } from 'ini';
import { ALL_CONFIG_MAP, ENV_TO_DOT_PATH, isImmutable, settingFileText } from './schema.js';

/** Load env vars as raw string values keyed by dot-path */
export function loadEnvSource(): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [envVar, dotPath] of Object.entries(ENV_TO_DOT_PATH)) {
    const val = process.env[envVar];
    if (val !== undefined) values[dotPath] = val;
  }
  return values;
}

/**
 * Load aimeat.ini or aimeat.json as raw string values keyed by dot-path.
 *
 * Search order:
 *  1. explicit configPath (from --config CLI arg)
 *  2. aimeat.ini in cwd
 *  3. aimeat.json in cwd
 *
 * Returns null if no config file found or parse fails.
 */
export function loadFileSource(configPath?: string): FileSource | null {
  // Explicit path (from --config CLI arg)
  if (configPath) return readConfigFile(configPath).source ?? null;

  for (const name of WORKING_FOLDER_FILES) {
    const path = resolve(process.cwd(), name);
    if (!existsSync(path)) continue;
    const { source } = readConfigFile(path);
    if (source) return source;
  }
  return null;
}

/** One config file's settings, keyed by dot-path. */
export interface FileSource { name: string; values: Record<string, string> }

/** The files the node looks for by name when no --config is given, in this order. */
const WORKING_FOLDER_FILES = ['aimeat.ini', 'aimeat.json'];

/** Why a file could not be read. The parser's own text quotes the file, which holds secrets, so only the place is kept. */
function unreadReason(err: unknown): string {
  if (err instanceof SyntaxError) {
    const at = /line \d+ column \d+/.exec(err.message)?.[0] ?? /position \d+/.exec(err.message)?.[0];
    return `it is not valid JSON${at ? ` (${at})` : ''}`;
  }
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return `it cannot be read${code ? ` (${code})` : ''}`;
}

/** The settings in a config file, or why there are none: a .json file, a .env file, or INI for every other name. */
export function readConfigFile(configPath: string): { source: FileSource; problem?: undefined } | { source?: undefined; problem: string } {
  const path = resolve(configPath);
  if (!existsSync(path)) return { problem: 'there is no such file' };
  const from = (values: Record<string, string>) => ({ source: { name: `file:${path}`, values } });
  try {
    const raw = readFileSync(path, 'utf8');
    // .env files use AIMEAT_* env var names — convert to dot-paths
    if (path.endsWith('.env')) return from(parseEnvFile(raw));
    if (!path.endsWith('.json')) return from(flattenToStrings(parseIni(raw)));
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { problem: 'it is not a JSON object' };
    return from(flattenToStrings(parsed as Record<string, unknown>));
  } catch (err) { return { problem: unreadReason(err) }; }
}

/** A config file the start did not use, and why. */
export interface UnreadConfigFile { path: string; problem: string }

/**
 * The files loadFileSource passed over because they could not be read: the one named with --config, or
 * those in the working folder before `usedFile`, the name of the source it did use.
 */
export function unreadConfigFiles(configPath: string | undefined, usedFile: string | null): UnreadConfigFile[] {
  const unread: UnreadConfigFile[] = [];
  for (const path of configPath ? [resolve(configPath)] : WORKING_FOLDER_FILES.map(name => resolve(process.cwd(), name))) {
    if (usedFile === `file:${path}`) break;
    if (!configPath && !existsSync(path)) continue;
    const { problem } = readConfigFile(path);
    if (problem) unread.push({ path, problem });
  }
  return unread;
}

/**
 * Flatten a nested object into dot-path keys with raw string values.
 * Used for both INI and JSON sources — consistent serialization.
 */
export function flattenToStrings(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const field = ALL_CONFIG_MAP[path];
    if (field && typeof val === 'object' && val !== null) {
      // A setting that is a list or a JSON object is one value, not a group of settings.
      result[path] = settingFileText(field, val);
    } else if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
      Object.assign(result, flattenToStrings(val as Record<string, unknown>, path));
    } else {
      result[path] = String(val);
    }
  }
  return result;
}

/** Filter out immutable fields from a config values map */
export function filterMutableOnly(values: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    if (!isImmutable(k)) result[k] = v;
  }
  return result;
}

// ── Minimal INI Parser ──
// Supports [section] headers and key=value pairs.
// Avoids external dependency — when the `ini` package is available (Task 12)
// this can be swapped for `parse()` from 'ini'.

/**
 * Parse a simple INI file into a nested object.
 * Supports [section] headers (mapped to dot-path parents) and key=value lines.
 * Comments start with ; or #. Inline comments are stripped.
 */
export function parseSimpleIni(raw: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let currentSection = '';

  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();

    // Skip empty lines and comments
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;

    // Section header: [section_name]
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      continue;
    }

    // Key=value pair
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;

    const key = line.substring(0, eqIdx).trim();
    let value = line.substring(eqIdx + 1).trim();

    // Strip inline comments (but not if inside quotes)
    if (!value.startsWith('"') && !value.startsWith("'")) {
      const commentIdx = value.search(/\s[;#]/);
      if (commentIdx >= 0) value = value.substring(0, commentIdx).trim();
    } else {
      // Remove surrounding quotes
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
    }

    // Place into nested structure
    if (currentSection) {
      if (!result[currentSection] || typeof result[currentSection] !== 'object') {
        result[currentSection] = {};
      }
      (result[currentSection] as Record<string, unknown>)[key] = value;
    } else {
      result[key] = value;
    }
  }

  return result;
}

const ENV_QUOTES = ["'", '"', '`'];

/**
 * A value as the text after `NAME=` in a .env file, or null when no form of it reads back. One plain
 * line stays as it is; a line break, a number sign, outer spaces or a quote sign at the start go
 * inside a quote sign the value does not hold, which `node --env-file` reads the same way. Node reads
 * the characters \n inside double quotes as a line break, so a value that holds them never gets those.
 */
export function envFileText(value: string): string | null {
  if (!/[\n\r#]/.test(value) && value === value.trim() && !ENV_QUOTES.includes(value[0])) return value;
  const quote = ENV_QUOTES.find(q => !value.includes(q) && !(q === '"' && value.includes('\\n')));
  return quote ? `${quote}${value}${quote}` : null;
}

/**
 * The lines of a .env file, with a quoted value that spans lines as one. It ends at the first line
 * that holds its quote sign again, and only when that is the line's last character: a lone quote sign
 * at the start of a value is part of a value that ends with its line, as it always was.
 */
function envLines(raw: string): string[] {
  const lines = raw.split('\n');
  const joined: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const value = line.startsWith('#') ? '' : line.substring(line.indexOf('=') + 1).trimStart();
    const quote = line.includes('=') && ENV_QUOTES.includes(value[0]) && !value.includes(value[0], 1) ? value[0] : '';
    const end = quote ? lines.findIndex((l, n) => n > i && l.includes(quote)) : -1;
    if (end > i && lines[end].trimEnd().indexOf(quote) === lines[end].trimEnd().length - 1) {
      joined.push([lines[i].trimStart(), ...lines.slice(i + 1, end), lines[end].trimEnd()].map(l => l.replace(/\r$/, '')).join('\n'));
      i = end;
    } else joined.push(line);
  }
  return joined;
}

/**
 * Parse a .env file and convert AIMEAT_* env var names to dot-path keys.
 * Lines without a matching ENV_TO_DOT_PATH entry are silently skipped.
 */
export function parseEnvFile(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of envLines(raw)) {
    if (!line || line.startsWith('#')) continue;

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;

    const key = line.substring(0, eqIdx).trim();
    let value = line.substring(eqIdx + 1).trim();

    // Strip surrounding quotes
    if (value.length > 1 && ENV_QUOTES.includes(value[0]) && value.endsWith(value[0])) value = value.slice(1, -1);

    // Convert env var name to dot-path
    const dotPath = ENV_TO_DOT_PATH[key];
    if (dotPath) {
      result[dotPath] = value;
    }
  }
  return result;
}
