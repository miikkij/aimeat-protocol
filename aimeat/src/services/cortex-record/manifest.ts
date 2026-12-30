/**
 * @file src/services/cortex-record/manifest.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Parses and validates Cortex extension manifests (YAML): apiVersion/kind/metadata/spec,
 *   per-component validation (schema, prompt, action, board-template, ontology, seed-data, lib),
 *   static safety warnings for lib code, and namespace ownership checks.
 * @structure parseCortexManifest() entry point; validate*Component() per type; validateNamespaceOwnership().
 * @usage import { parseCortexManifest, validateNamespaceOwnership } from './manifest.js';
 * @version-history
 *   2026-12-30 — The text is read by utils/read-yaml.ts, within its limits (security review portion 98, V8-1).
 *   2026-12-30 — description, author, shortName, license, aimeatCompat, labels, the items of tags and of a
 *     prompt's variables, and a component's description are texts: a number is taken as its text, and a
 *     map or a list is a validation error naming the field (security review portion 98, V4-10).
 *   2026-12-26 — Each schema is compiled on its own by the schema validator (schemaCompileError), so a
 *     $id is a name in its own schema only and nothing of it is kept after the check. A schema that uses
 *     what a lock accepts (x-default, the node's input formats) gives no warning (security review portion 65).
 *   2026-12-19 — A lib component may say `asset: true`: a file the library needs beside its entry
 *     script, with a listed extension and no exports. A binary file's text that is not base64 is a
 *     validation error naming the file (services/cortex-record/library.ts).
 *   2026-12-17 — A schema component whose pattern has a shape that can take exponential time is a
 *     validation error (SCHEMA_PATTERN_UNSAFE, secaudit 2026-12, portion 25, F-266b9b6454).
 *   v1.2.0 — 2026-09-13 — A lib component's `api_surface` that is not a string, and `exports` that is
 *     not a list of strings, are validation errors naming the field. A list-shaped api_surface threw
 *     "apiSurface.trim is not a function" and the install failed as a processing error.
 *   v1.1.0 — 2026-07-13 — lib components without exports / api_surface now produce discovery warnings
 *     (the capability aggregator publishes exactly those fields; empty ones make the cortex
 *     undiscoverable via GET /v1/capabilities).
 *   v1.0.0 — 2026-05-02 — extracted manifest parsing for the cortex layer.
 */
import { readYaml } from '../../utils/read-yaml.js';
import { schemaPatternRefusal } from '../../utils/schema-pattern.js';
import { schemaCompileError } from '../schema-validator.js';
import { LIBRARY_FILE_TYPES, listedFileType, libFileType, binaryRefusal } from './library.js';
import type {
  CortexExtensionRecord,
  CortexComponent,
  CortexSchemaComponent,
  CortexPromptComponent,
  CortexActionComponent,
  CortexBoardTemplateComponent,
  CortexOntologyComponent,
  CortexSeedDataComponent,
  CortexLibComponent,
  CortexActivationArtifacts,
} from '../../storage/interface.js';

export interface ParseResult {
  ok: boolean;
  extension?: CortexExtensionRecord;
  errors?: string[];
  warnings?: string[];
}

const REQUIRED_API_VERSION = 'cortex.aimeat.org/v1';
const REQUIRED_KIND = 'Extension';

// Patterns that are suspicious in lib code — produce warnings, not errors
const UNSAFE_PATTERNS = [
  { pattern: /\beval\s*\(/, label: 'eval()' },
  { pattern: /\bnew\s+Function\s*\(/, label: 'new Function()' },
  { pattern: /\bdocument\.cookie\b/, label: 'document.cookie' },
  { pattern: /\bfetch\s*\(\s*['"`]https?:/, label: 'external fetch()' },
];

/** A text, number or true/false as text (an unquoted `2026` in a list of tags is a number to YAML). */
const wordOf = (raw: unknown): string | undefined =>
  typeof raw === 'string' ? raw : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : undefined;

/** The value for a message; an object has no safe text form. */
const shown = (raw: unknown): string => wordOf(raw) ?? (raw === undefined || raw === null ? '' : Array.isArray(raw) ? 'a list' : 'a map');

/** An optional text field. Absent and null are undefined, a number is its text, anything else is an error naming the field. */
function optionalText(raw: unknown, field: string, errors: string[]): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') return String(raw);
  errors.push(`${field} must be a text, got ${typeof raw === 'object' ? shown(raw) : typeof raw}`);
  return undefined;
}

/** The words of a list; null items are left out, and an item that is a map or a list is an error naming the field. */
function wordsOf(raw: readonly unknown[], field: string, errors: string[]): string[] {
  const words = raw.filter(item => item !== null && item !== undefined);
  const broken = words.find(item => wordOf(item) === undefined);
  if (broken !== undefined) errors.push(`${field} must be a list of texts, got ${shown(broken)} in it`);
  return words.map(item => wordOf(item) ?? '');
}

function labelsOf(raw: unknown, errors: string[]): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`metadata.labels must be a map of texts, got ${typeof raw === 'object' ? 'a list' : typeof raw}`);
    return {};
  }
  const entries = Object.entries(raw).filter(([, value]) => value !== null);
  const broken = entries.find(([, value]) => wordOf(value) === undefined);
  if (broken) errors.push(`metadata.labels must be a map of texts, got ${shown(broken[1])} in ${broken[0]}`);
  return Object.fromEntries(entries.map(([key, value]) => [key, wordOf(value) ?? '']));
}

/**
 * Parse and validate a Cortex extension manifest from YAML string.
 */
export function parseCortexManifest(
  yamlString: string,
  installedBy: string,
  libs?: Record<string, string>,
): ParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Parse YAML
  let doc: Record<string, unknown>;
  try {
    doc = readYaml(yamlString) as Record<string, unknown>;
  } catch (err) {
    return { ok: false, errors: [`YAML parse error: ${(err as Error).message}`] };
  }

  if (!doc || typeof doc !== 'object') {
    return { ok: false, errors: ['Manifest must be a YAML object'] };
  }

  // Validate apiVersion and kind
  if (doc.apiVersion !== REQUIRED_API_VERSION) {
    errors.push(`apiVersion must be "${REQUIRED_API_VERSION}", got "${shown(doc.apiVersion)}"`);
  }
  if (doc.kind !== REQUIRED_KIND) {
    errors.push(`kind must be "${REQUIRED_KIND}", got "${shown(doc.kind)}"`);
  }

  // Validate metadata
  const metadata = doc.metadata as Record<string, unknown> | undefined;
  if (!metadata || typeof metadata !== 'object') {
    errors.push('metadata is required and must be an object');
    return { ok: false, errors, warnings };
  }

  const name = metadata.name as string | undefined;
  const namespace = metadata.namespace as string | undefined;
  if (!name || typeof name !== 'string') {
    errors.push('metadata.name is required and must be a string');
  }
  if (!namespace || typeof namespace !== 'string') {
    errors.push('metadata.namespace is required and must be a string');
  }

  // Extract optional metadata fields
  const shortName = optionalText(metadata.shortName, 'metadata.shortName', errors)
    ?? (typeof name === 'string' ? name.split('/').pop() : undefined) ?? '';
  const labels = labelsOf(metadata.labels, errors);
  const tags = Array.isArray(metadata.tags) ? wordsOf(metadata.tags, 'metadata.tags', errors) : [];
  if (metadata.tags !== undefined && metadata.tags !== null && !Array.isArray(metadata.tags)) {
    warnings.push('metadata.tags is not a list, so this cortex has no tags. Write it as [first, second].');
  }
  const visibility = (metadata.visibility as string) === 'public' ? 'public' as const : 'private' as const;

  // Validate spec
  const spec = doc.spec as Record<string, unknown> | undefined;
  if (!spec || typeof spec !== 'object') {
    errors.push('spec is required and must be an object');
    return { ok: false, errors, warnings };
  }

  const version = spec.version as string | undefined;
  if (!version || typeof version !== 'string') {
    errors.push('spec.version is required and must be a string');
  }

  // `metadata` answers first and `spec` when it says nothing.
  const eitherText = (field: 'description' | 'author'): string => {
    const own = metadata[field];
    return (own !== undefined && own !== null
      ? optionalText(own, `metadata.${field}`, errors)
      : optionalText(spec[field], `spec.${field}`, errors)) ?? '';
  };
  const description = eitherText('description');
  const author = eitherText('author');
  const license = optionalText(spec.license, 'spec.license', errors);
  const aimeatCompat = optionalText(spec.aimeatCompat, 'spec.aimeatCompat', errors);

  const rawComponents = spec.components;
  if (!Array.isArray(rawComponents)) {
    errors.push('spec.components is required and must be an array');
    return { ok: false, errors, warnings };
  }

  // Early bail if critical errors
  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  // Validate each component
  const components: CortexComponent[] = [];
  for (let i = 0; i < rawComponents.length; i++) {
    const raw = rawComponents[i] as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') {
      errors.push(`components[${i}]: must be an object`);
      continue;
    }

    const type = wordOf(raw.type);
    if (!type) {
      errors.push(`components[${i}]: type is required`);
      continue;
    }

    switch (type) {
      case 'schema':
        validateSchemaComponent(raw, i, components, errors, warnings);
        break;
      case 'prompt':
        validatePromptComponent(raw, i, components, errors);
        break;
      case 'action':
        validateActionComponent(raw, i, components, errors, warnings);
        break;
      case 'board-template':
        validateBoardTemplateComponent(raw, i, components, errors);
        break;
      case 'ontology':
        validateOntologyComponent(raw, i, components, errors);
        break;
      case 'seed-data':
        validateSeedDataComponent(raw, i, components, errors);
        break;
      case 'lib':
        validateLibComponent(raw, i, components, errors, warnings, libs);
        break;
      default:
        warnings.push(`components[${i}]: unknown type "${type}", skipping`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  const now = new Date().toISOString();
  const emptyArtifacts: CortexActivationArtifacts = {
    schemaKeys: [],
    promptKeys: [],
    actionIds: [],
    boardIds: [],
    seedDataKeys: [],
    ontologyKeys: [],
    libFiles: [],
  };

  const extension: CortexExtensionRecord = {
    name: name!,
    namespace: namespace!,
    shortName,
    apiVersion: doc.apiVersion as string,
    version: version!,
    description,
    author,
    license,
    tags,
    labels,
    aimeatCompat,
    status: 'inactive',
    visibility,
    installedAt: now,
    installedBy,
    manifest: yamlString,
    components,
    activationArtifacts: emptyArtifacts,
  };

  return { ok: true, extension, warnings: warnings.length > 0 ? warnings : undefined };
}

function validateSchemaComponent(
  raw: Record<string, unknown>,
  index: number,
  components: CortexComponent[],
  errors: string[],
  warnings: string[],
): void {
  const comp: Partial<CortexSchemaComponent> = { type: 'schema' };

  if (!raw.name || typeof raw.name !== 'string') {
    errors.push(`components[${index}]: schema component requires name`);
    return;
  }
  comp.name = raw.name as string;

  if (!raw.key_pattern || typeof raw.key_pattern !== 'string') {
    errors.push(`components[${index}]: schema component requires key_pattern`);
    return;
  }
  comp.key_pattern = raw.key_pattern as string;

  const applyTo = raw.apply_to as string | undefined;
  if (applyTo && applyTo !== 'prefix' && applyTo !== 'exact') {
    errors.push(`components[${index}]: apply_to must be "prefix" or "exact"`);
    return;
  }
  comp.apply_to = (applyTo ?? 'exact') as 'prefix' | 'exact';

  if (!raw.schema || typeof raw.schema !== 'object') {
    errors.push(`components[${index}]: schema component requires schema object`);
    return;
  }
  comp.schema = raw.schema as Record<string, unknown>;

  // Validate the embedded JSON Schema is valid
  const broken = schemaCompileError(comp.schema);
  if (broken !== null) warnings.push(`components[${index}]: embedded JSON Schema has issues: ${broken}`);
  // The schema becomes a lock that every write under its key runs (F-266b9b6454): a pattern with a
  // shape that can take exponential time is an error, with its reason (utils/schema-pattern.ts).
  const unsafe = schemaPatternRefusal(comp.schema, `components[${index}]: the schema`);
  if (unsafe) {
    errors.push(`${unsafe.code}: ${unsafe.message}`);
    return;
  }

  components.push(comp as CortexSchemaComponent);
}

function validatePromptComponent(
  raw: Record<string, unknown>,
  index: number,
  components: CortexComponent[],
  errors: string[],
): void {
  if (!raw.name || typeof raw.name !== 'string') {
    errors.push(`components[${index}]: prompt component requires name`);
    return;
  }
  if (!raw.content || typeof raw.content !== 'string') {
    errors.push(`components[${index}]: prompt component requires content`);
    return;
  }

  const before = errors.length;
  const variables = Array.isArray(raw.variables) ? wordsOf(raw.variables, `components[${index}]: variables`, errors) : undefined;
  if (errors.length > before) return;

  const comp: CortexPromptComponent = {
    type: 'prompt',
    name: raw.name as string,
    content: raw.content as string,
    variables,
  };
  components.push(comp);
}

function validateActionComponent(
  raw: Record<string, unknown>,
  index: number,
  components: CortexComponent[],
  errors: string[],
  warnings: string[],
): void {
  if (!raw.name || typeof raw.name !== 'string') {
    errors.push(`components[${index}]: action component requires name`);
    return;
  }
  if (!raw.description || typeof raw.description !== 'string') {
    errors.push(`components[${index}]: action component requires description`);
    return;
  }
  if (!raw.input_schema || typeof raw.input_schema !== 'object') {
    errors.push(`components[${index}]: action component requires input_schema`);
    return;
  }

  // Validate input_schema is valid JSON Schema
  const broken = schemaCompileError(raw.input_schema as Record<string, unknown>);
  if (broken !== null) warnings.push(`components[${index}]: input_schema has issues: ${broken}`);

  const comp: CortexActionComponent = {
    type: 'action',
    name: raw.name as string,
    description: raw.description as string,
    input_schema: raw.input_schema as Record<string, unknown>,
  };
  components.push(comp);
}

function validateBoardTemplateComponent(
  raw: Record<string, unknown>,
  index: number,
  components: CortexComponent[],
  errors: string[],
): void {
  if (!raw.name || typeof raw.name !== 'string') {
    errors.push(`components[${index}]: board-template component requires name`);
    return;
  }
  if (!raw.title || typeof raw.title !== 'string') {
    errors.push(`components[${index}]: board-template component requires title`);
    return;
  }

  const visibility = raw.visibility as string | undefined;
  if (visibility && !['public', 'private', 'shared'].includes(visibility)) {
    errors.push(`components[${index}]: board-template visibility must be "public", "private", or "shared"`);
    return;
  }

  const comp: CortexBoardTemplateComponent = {
    type: 'board-template',
    name: raw.name as string,
    title: raw.title as string,
    description: optionalText(raw.description, `components[${index}]: description`, errors) ?? '',
    visibility: (visibility ?? 'public') as 'public' | 'private' | 'shared',
    seed_posts: Array.isArray(raw.seed_posts)
      ? (raw.seed_posts as Array<{ title: string; body: string }>).filter(
        p => typeof p?.title === 'string' && typeof p.body === 'string'
      )
      : undefined,
  };
  components.push(comp);
}

function validateOntologyComponent(
  raw: Record<string, unknown>,
  index: number,
  components: CortexComponent[],
  errors: string[],
): void {
  if (!raw.name || typeof raw.name !== 'string') {
    errors.push(`components[${index}]: ontology component requires name`);
    return;
  }
  if (!raw.concepts || typeof raw.concepts !== 'object') {
    errors.push(`components[${index}]: ontology component requires concepts`);
    return;
  }

  const comp: CortexOntologyComponent = {
    type: 'ontology',
    name: raw.name as string,
    description: optionalText(raw.description, `components[${index}]: description`, errors) ?? '',
    concepts: raw.concepts as CortexOntologyComponent['concepts'],
  };
  components.push(comp);
}

function validateSeedDataComponent(
  raw: Record<string, unknown>,
  index: number,
  components: CortexComponent[],
  errors: string[],
): void {
  if (!Array.isArray(raw.entries)) {
    errors.push(`components[${index}]: seed-data component requires entries array`);
    return;
  }

  for (let j = 0; j < raw.entries.length; j++) {
    const entry = raw.entries[j] as Record<string, unknown>;
    if (!entry || typeof entry.key !== 'string') {
      errors.push(`components[${index}].entries[${j}]: requires key string`);
      return;
    }
  }

  const comp: CortexSeedDataComponent = {
    type: 'seed-data',
    entries: raw.entries as Array<{ key: string; value: unknown }>,
  };
  components.push(comp);
}

function validateLibComponent(
  raw: Record<string, unknown>,
  index: number,
  components: CortexComponent[],
  errors: string[],
  warnings: string[],
  libs?: Record<string, string>,
): void {
  if (!raw.name || typeof raw.name !== 'string') {
    errors.push(`components[${index}]: lib component requires name`);
    return;
  }
  if (!raw.filename || typeof raw.filename !== 'string') {
    errors.push(`components[${index}]: lib component requires filename`);
    return;
  }

  const filename = raw.filename as string;

  // An asset is a file the library needs beside its entry script (services/cortex-record/library.ts): a
  // stylesheet, a worker script, a WebAssembly module. It has a listed extension, because the
  // extension decides what the address serves it as, and it declares no exports.
  if (raw.asset !== undefined && raw.asset !== null && typeof raw.asset !== 'boolean') {
    errors.push(`components[${index}]: asset must be true or false, got ${typeof raw.asset}`);
    return;
  }
  const asset = raw.asset === true;
  if (asset && !listedFileType(filename)) {
    errors.push(`components[${index}]: an asset file is one of ${Object.keys(LIBRARY_FILE_TYPES).map(e => '.' + e).join(', ')}, got "${filename}"`);
    return;
  }
  const binary = libFileType(filename).binary;

  // Check that lib content was provided
  if (libs && libs[filename]) {
    const content = libs[filename];
    const notBase64 = binaryRefusal(filename, content);
    if (notBase64) {
      errors.push(`components[${index}]: ${notBase64}`);
      return;
    }
    // Static safety checks — produce WARNINGS, not errors. A binary file is base64 text, which
    // holds no source to read.
    if (!binary) {
      for (const { pattern, label } of UNSAFE_PATTERNS) {
        if (pattern.test(content)) {
          warnings.push(`components[${index}]: lib "${filename}" contains ${label} — review before activation`);
        }
      }
    }
  }

  if (asset) {
    components.push({ type: 'lib', name: raw.name as string, filename, exports: [], api_surface: '', asset: true });
    return;
  }

  // The two discovery fields are refused BY NAME when they have the wrong shape. `api_surface`
  // written as a YAML list of {name, signature} objects used to reach `apiSurface.trim()` below and
  // throw a TypeError, so the install failed as a processing error that named no field; a
  // non-list `exports` was silently read as "no exports". Absent stays a warning, as before.
  if (raw.exports !== undefined && raw.exports !== null
    && (!Array.isArray(raw.exports) || raw.exports.some(e => typeof e !== 'string'))) {
    errors.push(`components[${index}]: exports must be a list of strings (the public function or member names), `
      + `got ${Array.isArray(raw.exports) ? 'a list with a non-string entry' : typeof raw.exports}`);
    return;
  }
  if (raw.api_surface !== undefined && raw.api_surface !== null && typeof raw.api_surface !== 'string') {
    errors.push(`components[${index}]: api_surface must be a string (write it as a YAML block scalar, \`api_surface: |\`), `
      + `got ${Array.isArray(raw.api_surface) ? 'a list' : typeof raw.api_surface}`);
    return;
  }

  const exportNames = Array.isArray(raw.exports) ? raw.exports as string[] : [];
  const apiSurface = typeof raw.api_surface === 'string' ? raw.api_surface : '';

  // Discovery contract: the capability aggregator publishes exactly these two fields as the
  // cortex's callable surface (GET /v1/capabilities). Empty ones make the lib undiscoverable
  // to agents — warn loudly, but don't block the install.
  if (exportNames.length === 0) {
    warnings.push(`components[${index}]: lib "${filename}" declares no exports — agents cannot `
      + 'discover its API via GET /v1/capabilities. List the public function/member names in "exports".');
  }
  if (!apiSurface.trim()) {
    warnings.push(`components[${index}]: lib "${filename}" has no api_surface — capability discovery `
      + 'will show no call signatures. Describe the public API (signatures + return shapes) in "api_surface".');
  }

  const comp: CortexLibComponent = {
    type: 'lib',
    name: raw.name as string,
    filename,
    exports: exportNames,
    api_surface: apiSurface,
  };
  components.push(comp);
}

/**
 * Validate that the namespace is owned by the installing user.
 * Simple check: namespace must start with the owner name or be a well-known prefix.
 */
export function validateNamespaceOwnership(namespace: string, ownerName: string): boolean {
  // Owner can use their own namespace
  if (namespace === ownerName || namespace.startsWith(`${ownerName}/`)) {
    return true;
  }
  // Operators can use any namespace — caller should check role separately
  // Well-known community namespace
  if (namespace === 'community' || namespace.startsWith('community/')) {
    return true;
  }
  return false;
}
