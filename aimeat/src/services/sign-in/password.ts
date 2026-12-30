import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * @file password.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Password hashing with scrypt. Uses versioned hash format for forward
 *   compatibility: v2 hashes use stronger parameters (N=32768), legacy hashes (no prefix)
 *   use Node.js defaults (N=16384). Transparent upgrade on successful login.
 * @version-history
 *   v1.0.0 -- 2026-03-01 -- Initial implementation with Node.js default scrypt params
 *   v2.0.0 -- 2026-05-21 -- Versioned hash format with stronger N=32768 params
 *   v2.1.0 -- 2026-12-25 -- costOfComparison: the work of a comparison with no hash to compare (Core AUTH-06)
 *   v2.2.0 -- 2026-12-30 -- A password is hashed in its composed Unicode form (NFC), and accepted in either
 *     form (security review portion 98)
 */

const SCRYPT_V2 = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    return new Promise((resolve, reject) => {
        scrypt(password.normalize('NFC'), salt, 64, SCRYPT_V2, (err, derivedKey) => {
            if (err) reject(err);
            else resolve('v2:' + salt.toString('hex') + ':' + derivedKey.toString('hex'));
        });
    });
}

/**
 * The texts a typed password is compared as: its composed form (NFC), and the text as it was typed when
 * that is another one, because a hash made before v2.2.0 is of the text as it was typed. Almost every
 * password is one text in both forms and costs one hash.
 */
const formsOf = (password: string): string[] => {
    const composed = password.normalize('NFC');
    return composed === password ? [password] : [composed, password];
};

/** Does the password belong to the hash, in either Unicode form? */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
    for (const form of formsOf(password)) if (await isHashOf(form, hash)) return true;
    return false;
}

async function isHashOf(password: string, hash: string): Promise<boolean> {
    const isV2 = hash.startsWith('v2:');
    const parts = isV2 ? hash.slice(3).split(':') : hash.split(':');
    const salt = Buffer.from(parts[0], 'hex');
    const storedKey = Buffer.from(parts[1], 'hex');
    const opts = isV2 ? SCRYPT_V2 : {};
    return new Promise((resolve, reject) => {
        scrypt(password, salt, 64, opts, (err, derivedKey) => {
            if (err) reject(err);
            else resolve(timingSafeEqual(storedKey, derivedKey));
        });
    });
}

/**
 * The work of one comparison and no answer, for a refusal that has no hash to compare: the time then
 * does not say so. `legacy` costs what a comparison with an old hash costs, half of a current one. A
 * password that verifyPassword compares in two forms costs two here too.
 */
export async function costOfComparison(password: string, legacy = false): Promise<void> {
    for (const form of formsOf(password)) {
        await new Promise<void>((resolve, reject) => {
            scrypt(form, randomBytes(16), 64, legacy ? {} : SCRYPT_V2, err => (err ? reject(err) : resolve()));
        });
    }
}

export function isLegacyHash(hash: string): boolean {
    return !hash.startsWith('v2:');
}
