/**
 * @file src/services/folder-share/rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which folders of a person's own computer can be shared, and which files of a shared
 *   folder leave it. Pure: it reads names only and never the disk.
 *
 *   A FILE IS LEFT OUT when its name says it holds a key, a password or settings, when it is a program,
 *   and when it or a folder above it is hidden. The person sees how many were left out and why before
 *   they share. The rule is asked again when a file is asked for, so a list made earlier opens nothing
 *   the rule refuses.
 *
 *   A FOLDER IS REFUSED when it is a whole disk, the person's home folder or one above it, or the folder
 *   where the app keeps its own data, or one above that.
 * @structure LeftOutWhy · leftOut(path) · FolderRefusal · folderRefusal(folder, places) · mediaTypeOf(name) · isTable(name)
 * @usage const why = leftOut('photos/.env'); // 'hidden'
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import path from 'node:path';

/** Why a file of the folder is not shared. */
export type LeftOutWhy = 'hidden' | 'secret' | 'program' | 'system';

const SECRET_ENDING = new Set([
  'pem', 'key', 'p12', 'pfx', 'ppk', 'jks', 'keystore', 'kdbx', 'kdb', 'agekey', 'asc', 'gpg', 'pgp', 'ovpn', 'env', 'wallet', 'rdp',
]);
const SECRET_NAME = /^(id_(rsa|dsa|ecdsa|ed25519)|credentials?|secrets?|passwords?|salasanat?|contrase(n|ñ)as?|htpasswd|netrc|npmrc|pgpass|known_hosts|authorized_keys|recovery[-_ ]?codes?|seed[-_ ]?phrase)([-_. ].*)?$/i;
const PROGRAM_ENDING = new Set([
  'exe', 'msi', 'msix', 'appx', 'com', 'scr', 'pif', 'dll', 'sys', 'drv', 'cpl', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'wsf', 'wsh', 'hta', 'jar',
  'reg', 'lnk', 'url', 'inf', 'app', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'sh', 'bash', 'zsh', 'command', 'desktop', 'so', 'dylib',
]);
const SYSTEM_NAME = new Set(['thumbs.db', 'desktop.ini', 'ntuser.dat', 'icon\r', '$recycle.bin', 'system volume information', 'node_modules', '__macosx']);

const endingOf = (name: string): string => /\.([a-z0-9]{1,12})$/i.exec(name)?.[1]?.toLowerCase() ?? '';

/** Why the file at `relative` (parts joined with `/`) stays on the computer, or null when it is shared. */
export function leftOut(relative: string): LeftOutWhy | null {
  const parts = relative.split('/');
  const name = parts[parts.length - 1]!;
  if (parts.some(p => SYSTEM_NAME.has(p.toLowerCase()))) return 'system';
  // Before `hidden`, so ".env" is told as what it is.
  if (SECRET_ENDING.has(endingOf(name)) || SECRET_NAME.test(name.replace(/^\./, '')) || /^\.env(\.|$)/i.test(name)) return 'secret';
  if (parts.some(p => p.startsWith('.') || p.startsWith('~$'))) return 'hidden';
  return PROGRAM_ENDING.has(endingOf(name)) ? 'program' : null;
}

/** A folder below the shared one that is not walked at all. */
export function folderLeftOut(name: string): boolean {
  return name.startsWith('.') || SYSTEM_NAME.has(name.toLowerCase());
}

export type FolderRefusal = 'not_absolute' | 'network' | 'disk' | 'home' | 'app_data';

const samePlace = (a: string, b: string): boolean => path.relative(a, b) === '';
/** Is `inner` the folder `outer` or below it? */
export function within(outer: string, inner: string): boolean {
  const rel = path.relative(outer, inner);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Why `folder` cannot be shared, or null. `places` are the person's home folder and the folders where the
 * app keeps its data, all of them with links resolved.
 */
export function folderRefusal(folder: string, places: { home: string; appData: readonly string[] }): FolderRefusal | null {
  if (!path.isAbsolute(folder)) return 'not_absolute';
  if (/^[\\/]{2}/.test(folder)) return 'network';
  if (samePlace(folder, path.parse(folder).root)) return 'disk';
  if (within(folder, places.home)) return 'home';
  // Above the app's data the folder would carry it; below it, it is the app's own.
  if (places.appData.some(d => within(folder, d) || within(d, folder))) return 'app_data';
  return null;
}

const MEDIA: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', mid: 'audio/midi', midi: 'audio/midi',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', geojson: 'application/geo+json', xml: 'application/xml',
  pdf: 'application/pdf', epub: 'application/epub+zip', zip: 'application/zip', rtf: 'application/rtf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', ttf: 'font/ttf', otf: 'font/otf', woff2: 'font/woff2',
};

/** The media type of a file by its ending. */
export function mediaTypeOf(name: string): string {
  return MEDIA[endingOf(name)] ?? 'application/octet-stream';
}

/** Can action import read this file as a table? */
export function isTable(name: string): boolean {
  return ['csv', 'xlsx', 'json'].includes(endingOf(name));
}
