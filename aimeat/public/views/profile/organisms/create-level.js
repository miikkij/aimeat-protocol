/**
 * @file create-level.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visibility the form that makes an organism has selected (profile/organisms-tab.js).
 * @structure isClosedType(type) · createLevel(chosen, type, nodeDefault)
 * @usage const level = createLevel(formVisibility, formType, nodeVisibility);
 * @version-history
 *   v1.0.0 -- 2026-12-28 -- Initial: the form preselects the node's default level (security review portion 87).
 */

const CLOSED_TYPES = new Set(['team', 'cooperative', 'project', 'company', 'family']);

/** A type whose place is internal: the form starts it private and by invitation. */
export const isClosedType = (type) => CLOSED_TYPES.has(type);

/**
 * The level the form sends: what the person or the shape chose, else private for a closed type, else the
 * node's default. Undefined while the default is not read, and then the node applies its own.
 */
export function createLevel(chosen, type, nodeDefault) {
  return chosen || (isClosedType(type) ? 'private' : nodeDefault || undefined);
}
