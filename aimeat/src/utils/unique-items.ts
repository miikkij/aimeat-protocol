/**
 * @file src/utils/unique-items.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `uniqueItems` keyword of a JSON schema in one pass over the list. Ajv's own compares every
 *   pair of items unless the schema says that they are plain values: 20 000 one-item lists took 3 s and
 *   40 000 took 14 s. The answer, the two places it names, the message and the order among the other
 *   violations are Ajv's (compared in test/unit/schema-check-bounded.test.ts).
 * @structure repeatedItem() · registerUniqueItems(ajv)
 * @usage registerUniqueItems(ajv);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-3).
 */

/** A value as text, the same for two values Ajv holds equal: the order of an object's keys does not matter. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(textOf).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const held = value as Record<string, unknown>;
    return `{${Object.keys(held).sort().map(k => `${JSON.stringify(k)}:${textOf(held[k])}`).join(',')}}`;
  }
  return String(value);
}

/** Finds a value again: a plain value by itself (a Map holds NaN and -0 as Ajv does), the rest by its text. */
class Seen {
  private readonly plain = new Map<unknown, number>();
  private readonly texts = new Map<string, number>();
  /** The place `item` was last seen at, or undefined; it stands at `place` from now on. */
  put(item: unknown, place: number): number | undefined {
    const [map, key] = item !== null && typeof item === 'object' ? [this.texts, textOf(item)] as const : [this.plain, item] as const;
    const before = (map as Map<unknown, number>).get(key);
    (map as Map<unknown, number>).set(key, place);
    return before;
  }
}

const IS_TYPE: Record<string, (v: unknown) => boolean> = {
  string: v => typeof v === 'string',
  // NaN is not one for the node's validators, which are strict about numbers (Ajv's default).
  number: v => typeof v === 'number' && Number.isFinite(v),
  integer: v => Number.isInteger(v),
  boolean: v => typeof v === 'boolean',
  null: v => v === null,
};

/** The plain types the schema says the items have, or null when it does not say, or says a list or an object. */
function plainTypes(items: unknown): string[] | null {
  if (!items || typeof items !== 'object' || Array.isArray(items)) return null;
  const { type, nullable } = items as { type?: unknown; nullable?: unknown };
  const types = Array.isArray(type) ? type.map(String) : typeof type === 'string' ? [type] : [];
  if (types.length === 0 || types.some(t => !Object.hasOwn(IS_TYPE, t))) return null;
  return nullable === true && !types.includes('null') ? [...types, 'null'] : types;
}

/**
 * Two places in `list` that hold the same item, or null. `items` is the schema of the items: when it names
 * plain types only, an item of another type is not compared (its own violation says so), as in Ajv.
 */
export function repeatedItem(list: readonly unknown[], items?: unknown): { i: number; j: number } | null {
  const seen = new Seen();
  const types = plainTypes(items);
  if (types) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!types.some(t => IS_TYPE[t]?.(list[i]))) continue;
      const j = seen.put(list[i], i);
      if (j !== undefined) return { i, j };
    }
    return null;
  }
  let last: { i: number; j: number } | null = null;
  for (let i = 0; i < list.length; i++) {
    const j = seen.put(list[i], i);
    if (j !== undefined) last = { i, j };
  }
  return last;
}

interface KeywordHost {
  getKeyword: (keyword: string) => unknown;
  removeKeyword: (keyword: string) => unknown;
  addKeyword: (def: Record<string, unknown>) => unknown;
}

/** Put this `uniqueItems` in the place of Ajv's own. */
export function registerUniqueItems(ajv: KeywordHost): void {
  ajv.removeKeyword('uniqueItems');
  ajv.addKeyword({
    keyword: 'uniqueItems',
    type: 'array',
    schemaType: 'boolean',
    // The rule Ajv runs next, so the violations keep their order: the last one of a list, except in the
    // drafts that have unevaluatedItems.
    ...(ajv.getKeyword('unevaluatedItems') ? { before: 'unevaluatedItems' } : {}),
    compile(wanted: boolean, parent: { items?: unknown }) {
      const check = (list: readonly unknown[]): boolean => {
        const found = wanted ? repeatedItem(list, parent.items) : null;
        check.errors = found ? [{
          keyword: 'uniqueItems',
          message: `must NOT have duplicate items (items ## ${found.j} and ${found.i} are identical)`,
          params: found,
        }] : null;
        return found === null;
      };
      check.errors = null as object[] | null;
      return check;
    },
  });
}
