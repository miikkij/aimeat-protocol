/**
 * @file src/utils/schema-cost.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much work a JSON schema can ask of one value (security review portion 98, V8-3).
 *
 *   A schema is a graph: a `$ref` applies the schema it names again. Without a cycle the work for one value
 *   is at most the schema with every `$ref` written out, times the size of the value. Definitions that each
 *   name the next one twice double at every step: 22 of them are 1.7 kB of schema and four million nodes
 *   written out, and one value took 16 s.
 *
 *   - schemaCost(): the schema written out, in nodes, each definition measured once, so this takes one pass.
 *     `bounded` is false when a `$ref` goes round (a tree, a rich text document) or names something this
 *     file does not resolve: the work then depends on the value in a way that is not counted here.
 *   - schemaBranchesRefusal(): where a schema is written, one with more than SCHEMA_NODES_MAX nodes written
 *     out is refused. A cycle is counted once round, so a recursive schema of ordinary size is taken.
 *   - isCheapCheck(): whether one value and one schema are small enough together that the check needs no
 *     time limit. Every other check runs under one (services/schema-validator.ts).
 * @structure SCHEMA_TOO_BRANCHED · SCHEMA_NODES_MAX · SchemaCost · schemaCost() · schemaBranchesRefusal() · isCheapCheck()
 * @usage const cost = schemaCost(schema); if (isCheapCheck(cost, value)) return validate(value);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-3).
 */

import { regexStepBound } from './regex-safety.js';

/** The code a schema with too many branches is refused with. */
export const SCHEMA_TOO_BRANCHED = 'SCHEMA_TOO_BRANCHED' as const;

/**
 * The most nodes a schema may have when every `$ref` in it is written out. A schema of 800 fields has a few
 * thousand; one value takes about half a second at this number.
 */
export const SCHEMA_NODES_MAX = 500_000;

/** Schema nodes times value nodes that one check may take without a time limit: some 20 ms at the most. */
const CHEAP_STEPS = 1_000_000;
/** A pattern matched without a limit of its own may take 50 000 steps (utils/schema-pattern.ts), about 50 µs: as much as this many nodes. */
const PATTERN_WEIGHT = 1000;
const STEPS_PER_NODE = 50;
/** `minLength` and the formats read a text a character at a time: this many count as one node. */
const CHARS_PER_NODE = 32;
/** The longest text a `format` is checked on without a time limit; some format expressions read it more than once. */
const FORMAT_TEXT_MAX = 4096;

export interface SchemaCost {
  /** The nodes of the schema with every `$ref` written out. */
  nodes: number;
  /** The work of its patterns on one text, as a number of nodes, counted the same way. */
  patterns: number;
  /** False when the work also depends on how deep the value goes, or on a `$ref` not resolved here. */
  bounded: boolean;
  /** Whether it checks a `format`. */
  formats: boolean;
}

const isNode = (v: unknown): v is object => typeof v === 'object' && v !== null;

/** Whether a schema inside `root` has a `$id` of its own; a `$ref` under it is read from there. */
function hasInnerId(root: object): boolean {
  const open: object[] = Object.values(root).filter(isNode);
  for (let node = open.pop(); node; node = open.pop()) {
    if (typeof (node as { $id?: unknown }).$id === 'string') return true;
    for (const child of Object.values(node)) if (isNode(child)) open.push(child);
  }
  return false;
}

/** The node a `$ref` names in `root`, or undefined when it is not `#`, `#/a/b` or the root's own `$id` with one of them. */
function targetOf(ref: string, root: object): object | undefined {
  const id = (root as { $id?: unknown }).$id;
  const [base, pointer = ''] = ref.split('#', 2) as [string, string?];
  if (base !== '' && (typeof id !== 'string' || base !== id.split('#', 1)[0])) return undefined;
  if (pointer === '') return root;
  if (!pointer.startsWith('/')) return undefined;
  let at: unknown = root;
  for (const part of pointer.slice(1).split('/')) {
    let key = part;
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer: a name with a bare % is the name as written
    try { key = decodeURIComponent(part); } catch { /* as written */ }
    key = key.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isNode(at) || !Object.hasOwn(at, key)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return isNode(at) ? at : undefined;
}

/** What matching one pattern can cost: a pattern of fixed size (an address, a date) takes the steps it has at most. */
function patternWeight(pattern: string): number {
  if (!pattern.startsWith('^')) return PATTERN_WEIGHT;
  return Math.min(PATTERN_WEIGHT, Math.ceil(regexStepBound(pattern, 'u') / STEPS_PER_NODE));
}

/** A node being measured: what it holds itself, and what is still to be added to it. */
interface Frame { node: object; next: object[]; nodes: number; patterns: number }

/**
 * The work one schema can ask for. Each definition is measured once and the walk does not recurse, so neither
 * the depth of the schema nor a long chain of `$ref` matters.
 */
export function schemaCost(schema: unknown): SchemaCost {
  const cost: SchemaCost = { nodes: 1, patterns: 0, bounded: true, formats: false };
  if (!isNode(schema)) return cost;
  const ownIds = hasInnerId(schema);
  const done = new Map<object, Frame>();
  const inWork = new Set<object>();

  const open = (node: object): Frame => {
    const frame: Frame = { node, next: [], nodes: 1, patterns: 0 };
    for (const [key, child] of Object.entries(node)) {
      if (isNode(child)) {
        frame.next.push(child);
        if (key === 'patternProperties') for (const name of Object.keys(child)) frame.patterns += patternWeight(name);
        continue;
      }
      frame.nodes += 1;
      if (typeof child !== 'string') continue;
      if (key === 'pattern') frame.patterns += patternWeight(child);
      else if (key === 'format') cost.formats = true;
      else if (key === '$ref') {
        const target = ownIds ? undefined : targetOf(child, schema);
        if (target) frame.next.push(target);
        else cost.bounded = false;
      }
    }
    inWork.add(node);
    return frame;
  };

  const frames: Frame[] = [open(schema)];
  for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
    const child = frame.next.pop();
    if (child === undefined) {
      done.set(frame.node, frame);
      inWork.delete(frame.node);
      frames.pop();
      const above = frames.at(-1);
      if (above) { above.nodes += frame.nodes; above.patterns += frame.patterns; }
      else { cost.nodes = frame.nodes; cost.patterns = frame.patterns; }
    } else if (inWork.has(child)) {
      cost.bounded = false;
      frame.nodes += 1;
    } else {
      const known = done.get(child);
      if (known) { frame.nodes += known.nodes; frame.patterns += known.patterns; }
      else frames.push(open(child));
    }
  }
  return cost;
}

/** The refusal for storing a schema whose branches multiply, or null. `what` names it for the reader. */
export function schemaBranchesRefusal(schema: unknown, what = 'The schema'): { status: 400; code: typeof SCHEMA_TOO_BRANCHED; message: string } | null {
  if (schemaCost(schema).nodes <= SCHEMA_NODES_MAX) return null;
  return {
    status: 400,
    code: SCHEMA_TOO_BRANCHED,
    message: `${what} has more than ${SCHEMA_NODES_MAX} parts when each $ref in it is written out, because its definitions `
      + 'name other definitions several times over. Checking one value against it could stop the node for everyone. '
      + 'Name each definition once in an anyOf, oneOf or allOf, and send the schema again.',
  };
}

/**
 * Whether checking `value` against a schema of this cost needs no time limit. Reads the value only as far
 * as the answer needs, so it costs a small record a few microseconds.
 */
export function isCheapCheck(cost: SchemaCost, value: unknown): boolean {
  if (!cost.bounded) return false;
  let left = Math.floor(CHEAP_STEPS / (cost.nodes + cost.patterns));
  const open: unknown[] = [value];
  while (open.length > 0) {
    const v = open.pop();
    if (--left < 0) return false;
    if (typeof v === 'string') {
      if (cost.formats && v.length > FORMAT_TEXT_MAX) return false;
      left -= Math.floor(v.length / CHARS_PER_NODE);
    } else if (isNode(v)) {
      const items: unknown[] = Array.isArray(v) ? v : Object.values(v);
      if (items.length > left) return false;
      for (const item of items) open.push(item);
    }
  }
  return left >= 0;
}
