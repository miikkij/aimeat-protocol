/**
 * @file src/utils/read-yaml.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one reader of YAML that an account, an app, a package or a skill sends: a manifest of an
 *   extension, a cortex or a package, a CSM or MSM, the front matter of a SKILL.md, a Sigma rule.
 *
 *   The `yaml` library's own parse() is not used on such text. It compares each key of a map with every
 *   earlier key, and it writes the message of every error it finds, both on the main thread: 128 kB of
 *   keys took 6 s and 256 kB of commas 43 s (measured 2026-12-30). Here the time grows with the text:
 *   - the size is asked first, then for a large text the number of its tokens, before anything is composed;
 *   - a key written twice in one map is refused as the library refuses it, with a Set for each map;
 *   - only the first error is given its line, column and excerpt, in the library's own words;
 *   - aliases keep the library's limit of 100 uses of one anchor. The aliases of a document are counted
 *     too, and what they add to it when they are written out: the library counts an empty list as nothing,
 *     so lists of empty lists had no limit.
 *
 *   Everything else reads as the library reads it. One tag differs: `!!omap` gives its list of one-key maps
 *   instead of a JavaScript Map, which JSON cannot hold.
 *
 *   A file this node ships, and a file on a person's own computer (src/cli), are read with the library.
 * @structure YAML_MAX_BYTES · YAML_FRONT_MATTER_MAX_BYTES · YAML_MAX_TOKENS · YamlTooLargeError ·
 *   readYaml() · readYamlDocument() · readYamlStream()
 * @usage try { manifest = readYaml(text); } catch (err) { return refuse(400, 'INVALID_MANIFEST', (err as Error).message); }
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-1, V6-5).
 */
import {
  Lexer, LineCounter, YAMLParseError, isAlias, isCollection, isMap, isPair, isScalar, parseAllDocuments, parseDocument,
  type CollectionTag, type Document, type ParseOptions, type DocumentOptions, type SchemaOptions, type Tags,
} from 'yaml';
import { trimEndOf } from './trim-end.js';

/**
 * The largest manifest or definition, in bytes. The largest one in this repository is 13 kB, and a cortex
 * may carry its prompts and seed data in its manifest. The same size as one memory value by default.
 */
export const YAML_MAX_BYTES = 1024 * 1024;

/** The largest front matter of a SKILL.md: names, a description of 1024 characters and metadata. */
export const YAML_FRONT_MATTER_MAX_BYTES = 64 * 1024;

/**
 * The most tokens (keys, values, line breaks, signs) in one text. The time a text takes follows its tokens
 * and not its bytes: a prompt of 900 kB is one token. An ordinary 700 kB schema of short fields has 200 000.
 */
export const YAML_MAX_TOKENS = 200_000;

/** The most aliases (`*name`) in one document. */
const ALIASES_MAX = 1000;
/** What the aliases of a document may add to it when each is written out, in characters. */
const ALIASES_ADD_MAX = 1024 * 1024;
/** The library's own words for its alias limit. */
const TOO_MANY_ALIASES = 'Excessive alias count indicates a resource exhaustion attack';

/** The text is over the size or the token limit, so it was not parsed. */
export class YamlTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YamlTooLargeError';
  }
}

const OMAP = 'tag:yaml.org,2002:omap';
/** `!!omap` as the list it is written as. The library's own tag compares each key with all earlier ones. */
const OMAP_AS_LIST: CollectionTag = { collection: 'seq', tag: OMAP, default: false };
const withLinearOmap = (tags: Tags): Tags => [...tags.filter(t => typeof t === 'string' || Array.isArray(t) || t.tag !== OMAP), OMAP_AS_LIST];

const OPTIONS: ParseOptions & DocumentOptions & SchemaOptions = {
  uniqueKeys: false, prettyErrors: false, logLevel: 'error', customTags: withLinearOmap,
};

/** Refuse a text over the limits. Lexing is linear and takes a fifth of the time of composing. */
function refuseTooLarge(text: string, maxBytes: number): void {
  // `yaml` answers a value that is no text this way, and callers read the message.
  if (typeof text !== 'string') throw new TypeError('source is not a string');
  if (text.length > maxBytes || Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new YamlTooLargeError(`The YAML is larger than ${Math.floor(maxBytes / 1024)} kB, the most this node reads`);
  }
  if (text.length <= YAML_MAX_TOKENS) return;
  let tokens = 0;
  for (const token of new Lexer().lex(text)) {
    if (token && ++tokens > YAML_MAX_TOKENS) {
      throw new YamlTooLargeError(`The YAML has more than ${YAML_MAX_TOKENS} keys, values and signs, the most this node reads`);
    }
  }
}

/** The message of one error with its line, its column and an excerpt, as the library writes it. */
function withPlace(err: YAMLParseError, text: string, lines: LineCounter): YAMLParseError {
  if (err.pos[0] === -1) return err;
  const [start, end] = [lines.linePos(err.pos[0]), lines.linePos(err.pos[1])];
  err.linePos = [start, end];
  const { line, col } = start;
  err.message += ` at line ${line}, column ${col}`;
  let at = col - 1;
  const from = lines.lineStarts[line - 1] as number;
  const until = lines.lineStarts[line] ?? text.length;
  // A line can be the whole text, and only what stands beside the error is shown.
  const cutFrom = at >= 60 && until - from > 80 ? Math.min(at - 39, until - from - 79) : 0;
  let shown = trimEndOf(text.slice(from + cutFrom, Math.min(until, from + cutFrom + 200)), '\n\r');
  if (cutFrom > 0) { shown = `…${shown}`; at -= cutFrom - 1; }
  if (shown.length > 80) shown = `${shown.slice(0, 79)}…`;
  if (line > 1 && /^ *$/.test(shown.slice(0, at))) {
    const before = text.slice(lines.lineStarts[line - 2], from);
    shown = (before.length > 80 ? `${before.slice(0, 79)}…\n` : before) + shown;
  }
  if (/[^ ]/.test(shown)) {
    const marks = end.line === line && end.col > col ? Math.max(1, Math.min(end.col - col, 80 - at)) : 1;
    err.message += `:\n\n${shown}\n${' '.repeat(at)}${'^'.repeat(marks)}\n`;
  }
  return err;
}

/**
 * One pass over a composed document: the first key written twice in one map, and the limits on aliases.
 * `size` of a node is its length in characters with every alias in it written out.
 */
function checkNodes(doc: Document.Parsed | Document, onRepeatedKey: (start: number) => void): void {
  const sizeOfAnchor = new Map<string, number>();
  let aliases = 0;
  let added = 0;
  const sizeOf = (node: unknown): number => {
    if (isAlias(node)) {
      // An alias inside its own anchor finds no size: the value would hold itself.
      const size = sizeOfAnchor.get(node.source);
      added += size ?? 0;
      if (++aliases > ALIASES_MAX || added > ALIASES_ADD_MAX) throw new ReferenceError(TOO_MANY_ALIASES);
      if (size === undefined) throw new ReferenceError(`Unresolved alias (the anchor must be set before the alias): ${node.source}`);
      return size;
    }
    let size = 1;
    if (isPair(node)) return sizeOf(node.key) + sizeOf(node.value);
    if (isCollection(node)) {
      const keys = isMap(node) ? new Set<unknown>() : null;
      for (const item of node.items) {
        if (keys && isPair(item) && isScalar(item.key)) {
          const { value, range } = item.key;
          // NaN is not equal to itself, so the library lets `.nan` stand twice.
          if (keys.has(value) && !Number.isNaN(value)) onRepeatedKey(range?.[0] ?? -1);
          keys.add(value);
        }
        size += sizeOf(item);
      }
    } else if (isScalar(node)) {
      size += typeof node.value === 'string' ? node.value.length : 8;
    }
    const { anchor } = (node ?? {}) as { anchor?: string };
    if (anchor) sizeOfAnchor.set(anchor, size);
    return size;
  };
  sizeOf(doc.contents);
}

/**
 * One YAML document that is to be changed and written again, with its comments. Throws like readYaml.
 */
export function readYamlDocument(text: string, maxBytes = YAML_MAX_BYTES): Document.Parsed {
  refuseTooLarge(text, maxBytes);
  const lines = new LineCounter();
  const doc = parseDocument(text, { ...OPTIONS, lineCounter: lines });
  const [first] = doc.errors;
  if (first) throw withPlace(first, text, lines);
  checkNodes(doc, start => {
    throw withPlace(new YAMLParseError([start, start + 1], 'DUPLICATE_KEY', 'Map keys must be unique'), text, lines);
  });
  return doc;
}

/**
 * The value of one YAML document; null when it is empty. Throws the library's YAMLParseError (line and
 * column in the message) for a text that is not YAML or repeats a key, YamlTooLargeError over the limits,
 * and a ReferenceError for aliases that are too many or name nothing.
 */
export function readYaml(text: string, maxBytes = YAML_MAX_BYTES): unknown {
  return readYamlDocument(text, maxBytes).toJS();
}

/**
 * The values of a stream of documents (`---` between them), read as parseAllDocuments() with toJS() reads
 * them: a document with an error gives what could be read of it, and of a key written twice the last one.
 */
export function readYamlStream(text: string, maxBytes = YAML_MAX_BYTES): unknown[] {
  refuseTooLarge(text, maxBytes);
  const docs = parseAllDocuments(text, OPTIONS);
  return [...docs].map(doc => {
    checkNodes(doc, () => undefined);
    return (doc as Document).toJS() as unknown;
  });
}
