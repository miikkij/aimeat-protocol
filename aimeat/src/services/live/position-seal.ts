/**
 * @file src/services/live/position-seal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The position of the change journal as a stream sends it. The journal numbers every
 *   change of the node (./change-journal.ts), a private write of one person included, so the number in
 *   clear told every stream, a visitor's too, how much is written here and when. The stream sends the
 *   number encrypted under a key made at start, and reads its own back when a page reopens with
 *   `since` (security review portion 32, F-f6156a53ce).
 *
 *   THE FORM STAYS `<boot>.<digits>`, which is what a page and an older client keep and send back. It
 *   is new for every frame, so two frames with no change between them do not say so either. A position
 *   this process did not give, or one that was altered, reads as null, and the page reloads everything.
 * @structure createPositionSeal() → { seal(position), open(sealed) }
 * @usage const seal = createPositionSeal(); seal.open(seal.seal(journal.position())) === journal.position()
 * @version-history
 *   2026-12-22 — Initial (security review portion 32).
 */
import { randomBytes } from 'node:crypto';
import { gcmOpen, gcmSeal } from '../../utils/aes-gcm.js';
import { logger } from '../../utils/logger.js';

const NONCE = 12;
const NUMBER = 8;
const TAG = 16;
/** A leading byte that is never zero, so the digits keep every byte of what they stand for. */
const LEAD = 1;

export interface PositionSeal {
  seal(position: string): string;
  /** The position that was sealed, or null for anything this process did not seal. */
  open(sealed: string): string | null;
}

export function createPositionSeal(): PositionSeal {
  const key = randomBytes(32);
  return {
    seal(position) {
      const dot = position.lastIndexOf('.');
      const number = Buffer.alloc(NUMBER);
      number.writeBigUInt64BE(BigInt(position.slice(dot + 1)));
      const { iv, ct, tag } = gcmSeal(key, number, Buffer.from(position.slice(0, dot)));
      const bytes = Buffer.concat([Buffer.from([LEAD]), iv, ct, tag]);
      return `${position.slice(0, dot)}.${BigInt(`0x${bytes.toString('hex')}`)}`;
    },
    open(sealed) {
      const dot = sealed.lastIndexOf('.');
      const digits = sealed.slice(dot + 1);
      if (dot <= 0 || !/^\d{1,100}$/.test(digits)) return null;
      const hex = BigInt(digits).toString(16);
      const bytes = Buffer.from(hex.padStart(hex.length + (hex.length % 2), '0'), 'hex');
      if (bytes.length !== 1 + NONCE + NUMBER + TAG || bytes[0] !== LEAD) return null;
      const boot = sealed.slice(0, dot);
      try {
        const sealedBytes = { iv: bytes.subarray(1, 1 + NONCE), ct: bytes.subarray(1 + NONCE, 1 + NONCE + NUMBER), tag: bytes.subarray(1 + NONCE + NUMBER) };
        const number = gcmOpen(key, sealedBytes, Buffer.from(boot));
        return `${boot}.${number.readBigUInt64BE()}`;
      } catch (err) {
        logger.debug('live: a stream reopened with a position of another process, its page reloads everything', { error: String(err) });
        return null;
      }
    },
  };
}
