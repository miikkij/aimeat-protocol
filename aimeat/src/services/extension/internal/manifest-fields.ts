/**
 * @file src/services/extension/internal/manifest-fields.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The top-level fields of an extension manifest that every install path stores with a type
 *   of their own: `limits` (memory_mb, timeout_ms, max_api_calls), `required_apis` and `federation`
 *   (advertise, capabilities). Read once, for manifest.ts; a value of another type is refused with the
 *   field's name, and an absent or null field takes the node's value.
 *
 *   A limit is a number of 0 or more, because the sandbox raises a small one to its own minimum
 *   (internal/ctx.ts sandboxLimits), so an extension that makes no calls writes 0. A quoted number is
 *   that number.
 * @structure describeYamlValue(v) · manifestFields(manifest) → { fields } | { problem }
 * @usage const read = manifestFields(manifest); if ('problem' in read) return fail(read.problem);
 * @version-history
 *   2026-12-30 — Initial (security review portion 98, V4-9): a limit that was no number was stored as no
 *     number, and `required_apis: 5` was stored as 5. describeYamlValue moved here from manifest.ts.
 */
import { objectValue } from '../../../utils/stored-value.js';

/**
 * Describe what a manifest field actually turned out to be, so the error names the mistake instead
 * of the type. A YAML flow map (`input: { type: object, description: a, b }`) is the usual way a
 * field silently becomes the wrong shape: the comma starts a new entry, and what the author read as
 * prose ends up as a key.
 */
export function describeYamlValue(v: unknown): string {
  if (v === undefined) return 'missing';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'object') return `a map (${Object.keys(v as object).slice(0, 4).join(', ')})`;
  return `${typeof v} (${JSON.stringify(v)})`;
}

/** What the manifest declares; a limit it does not name is undefined and takes the node's value. */
export interface ManifestFields {
  memoryMb?: number;
  timeoutMs?: number;
  maxApiCalls?: number;
  requiredApis: string[];
  advertise: boolean;
  federationCapabilities: string[];
}

const LIMIT_FIELDS = { memory_mb: 'memoryMb', timeout_ms: 'timeoutMs', max_api_calls: 'maxApiCalls' } as const;

const absent = (v: unknown): v is null | undefined => v === undefined || v === null;
const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.every(item => typeof item === 'string');

/** Name the item that does not fit, or the value itself when it is no list. */
const listProblem = (field: string, v: unknown): string => {
  const at = Array.isArray(v) ? v.findIndex(item => typeof item !== 'string') : -1;
  return `${field} must be a list of texts, got ${at < 0 ? describeYamlValue(v) : `${describeYamlValue((v as unknown[])[at])} as item ${at + 1}`}`;
};

export function manifestFields(manifest: Record<string, unknown>): { fields: ManifestFields } | { problem: string } {
  const fields: ManifestFields = { requiredApis: [], advertise: false, federationCapabilities: [] };

  if (!absent(manifest.limits)) {
    const limits = objectValue(manifest.limits);
    if (!limits) return { problem: `limits must be a map with memory_mb, timeout_ms and max_api_calls, got ${describeYamlValue(manifest.limits)}` };
    for (const [field, name] of Object.entries(LIMIT_FIELDS)) {
      const raw = limits[field];
      if (absent(raw)) continue;
      const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return { problem: `limits.${field} must be a number of 0 or more, got ${describeYamlValue(raw)}` };
      }
      fields[name] = value;
    }
  }

  if (!absent(manifest.required_apis)) {
    if (!isTextList(manifest.required_apis)) return { problem: listProblem('required_apis', manifest.required_apis) };
    fields.requiredApis = manifest.required_apis;
  }

  // `federation: false` says what `advertise: false` says.
  if (!absent(manifest.federation) && manifest.federation !== false) {
    const federation = objectValue(manifest.federation);
    if (!federation) return { problem: `federation must be a map with advertise and capabilities, got ${describeYamlValue(manifest.federation)}` };
    if (!absent(federation.advertise)) {
      if (typeof federation.advertise !== 'boolean') return { problem: `federation.advertise must be true or false, got ${describeYamlValue(federation.advertise)}` };
      fields.advertise = federation.advertise;
    }
    if (!absent(federation.capabilities)) {
      if (!isTextList(federation.capabilities)) return { problem: listProblem('federation.capabilities', federation.capabilities) };
      fields.federationCapabilities = federation.capabilities;
    }
  }
  return { fields };
}
