/**
 * @file _core/account-name.js
 * @description The name a member list, an address book row and a grant know a person by: the bare
 *   account name for a person of this node, and the full identity (`bob@other-node`) for a person of
 *   another node. The same rule as localAccountName on the server (src/utils/gaii.ts): cut at the
 *   first '@', a person of another node becomes the account of this node that has the same name.
 *
 *   Whether an identity is the signed-in person is asked of the full name too: a visitor from another
 *   node has the bare name in `session.owner` and the full one only in `session.ghii`.
 * @structure accountName(identity) · fullName(identity) · isPerson(session, identity)
 * @usage import { accountName, isPerson } from '../_core/account-name.js';
 *   accountName('bob@this-node') === 'bob'; accountName('bob@other-node') === 'bob@other-node';
 *   isPerson({ owner: 'bob', ghii: 'bob@other-node' }, 'bob') === false;
 * @version-history
 *   v1.1.0 — 2026-12-25 — fullName() and isPerson() (security review portion 56).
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

/**
 * An account name with its node: a bare name ('alice') is an account of this node. An identity with
 * '@' and a namespace such as 'ext:quiz' stay as they are, and so does everything while this node's
 * id is not known.
 * @param {string|null|undefined} identity
 * @param {string} [here]
 * @returns {string}
 */
export function fullName(identity, here = NODE_ID) {
  const s = String(identity == null ? '' : identity);
  return !s || !here || s.indexOf('@') >= 0 || s.indexOf(':') >= 0 ? s : s + '@' + here;
}

/**
 * Whether an identity ('alice' or 'alice@node') is the signed-in person. An agent of theirs is not.
 * A page that does not know its node's id has only the account name to compare a bare name with.
 * @param {{ owner?: any, ghii?: any }|null|undefined} session
 * @param {string|null|undefined} identity
 * @param {string} [here]
 * @returns {boolean}
 */
export function isPerson(session, identity, here = NODE_ID) {
  const id = fullName(identity, here);
  if (!session || !id) return false;
  const ghii = typeof session.ghii === 'string' ? session.ghii : '';
  const owner = typeof session.owner === 'string' ? session.owner : '';
  if (ghii && id.indexOf('@') >= 0) return ghii === id;
  return !!owner && fullName(owner, here) === id;
}
