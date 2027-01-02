/**
 * @file src/utils/text-fields.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The type checks a route makes on a request body before it calls a service: a field the
 *   API description names as text holds text, and a list of text holds only text. A field that is absent
 *   or null counts as not given, and whether it is required is the route's own question. No length is set.
 * @structure notText · isTextList
 * @usage
 *   const wrong = notText(req.body, ['subject', 'body']);
 *   if (wrong) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `${wrong} must be text`)); return; }
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */

/** The first of `names` that is given in `body` and is not text, or null when there is none. */
export function notText(body: unknown, names: readonly string[]): string | null {
  if (body === null || typeof body !== 'object') return null;
  return names.find((name) => {
    const value = (body as Record<string, unknown>)[name];
    return value !== undefined && value !== null && typeof value !== 'string';
  }) ?? null;
}

/** Whether the value is a list that holds only text. */
export function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
