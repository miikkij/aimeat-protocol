/**
 * @file src/services/workspace/internal/restored-manifest.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The manifest an archive carries, with the types every other manifest write is held to
 *   (services/csm/manifest-schema.ts). Every reader of a workspace relies on them: a list of spaces that
 *   is no list, or a space whose name is no text, ends an answer that covers the whole organism.
 *
 *   ONLY THE TYPES ARE ASKED. An archive made before a field was required, or before a word was in a
 *   list, is restored as it was. A field or a space of a wrong type is left out and named, so one of
 *   them does not make a backup unrestorable; a field the schema does not name is kept.
 * @structure restoredManifest(raw)
 * @usage const { manifest, leftOut } = restoredManifest(data.manifest);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { MANIFEST_FORMAT_SCHEMA } from '../../csm/manifest-schema.js';
import { validateValueAgainstSchema } from '../../schema-validator.js';
import { objectValue } from '../../../utils/stored-value.js';

type Schema = Record<string, unknown>;

/** The types of a schema, without what else it asks: required fields, word lists, patterns and lengths. */
function typesOf(schema: Schema): Schema {
  const properties = objectValue(schema.properties);
  return {
    ...(schema.enum ? { type: 'string' } : schema.type ? { type: schema.type } : {}),
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, typesOf(v as Schema)])) } : {}),
    ...(schema.items ? { items: typesOf(schema.items as Schema) } : {}),
  };
}

const MANIFEST_TYPES = typesOf(MANIFEST_FORMAT_SCHEMA);
const FIELD_TYPES = MANIFEST_TYPES.properties as Record<string, Schema>;
const SPACE_TYPES = FIELD_TYPES.objectTypes!.items as Schema;

/** The most parts the answer names. */
const NAMED_MAX = 20;

/**
 * The manifest to store, and the fields and spaces left out of it by name. Undefined when the archive's
 * manifest is no object, which is no manifest.
 */
export function restoredManifest(raw: unknown): { manifest: Record<string, unknown>; leftOut: string[] } | undefined {
  const held = objectValue(raw);
  if (!held) return undefined;
  if (validateValueAgainstSchema(held, MANIFEST_TYPES).ok) return { manifest: held, leftOut: [] };
  const leftOut: string[] = [];
  const out = (name: string): false => { if (leftOut.length < NAMED_MAX) leftOut.push(name); return false; };
  const fits = (value: unknown, types: Schema, name: string): boolean => validateValueAgainstSchema(value, types).ok || out(name);
  const manifest = Object.fromEntries(Object.entries(held).flatMap(([field, value]) => {
    if (field === 'objectTypes' && Array.isArray(value)) {
      return [[field, value.filter((space, i) => fits(space, SPACE_TYPES, `objectTypes[${i}]`))]];
    }
    const types = Object.hasOwn(FIELD_TYPES, field) ? FIELD_TYPES[field] : undefined;
    return !types || fits(value, types, field) ? [[field, value]] : [];
  }));
  return { manifest, leftOut };
}
