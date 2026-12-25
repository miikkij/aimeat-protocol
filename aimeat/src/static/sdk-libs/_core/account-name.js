/**
 * @file _core/account-name.js
 * @description The name a member list, an address book row and a grant know a person by: the bare
 *   account name for a person of this node, and the full identity (`bob@other-node`) for a person of
 *   another node. The same rule as localAccountName on the server (src/utils/gaii.ts): cut at the
 *   first '@', a person of another node becomes the account of this node that has the same name.
 * @structure accountName
 * @usage import { accountName } from '../_core/account-name.js';
 *   accountName('bob@this-node') === 'bob'; accountName('bob@other-node') === 'bob@other-node';
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { NODE_ID } from './config.js';

/**
 * The person an identity names. An agent (`helper#bob@node`) and an ecosystem app stand for their
 * owner. Without this node's id the two cannot be told apart, and the name is taken as an account of
 * this node.
 * @param {string|null|undefined} identity
 * @param {string} [here]  this node's id; by default the one the node wrote into the library
 * @returns {string}
 */
export function accountName(identity, here = NODE_ID) {
  const s = String(identity == null ? '' : identity);
  const person = s.slice(s.lastIndexOf('#') + 1);
  const at = person.lastIndexOf('@');
  if (at < 0) return person;
  return !here || person.slice(at + 1) === here ?person.slice(0, at) : person;
}
