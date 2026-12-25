import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { UserError } from '../config.ts';

// 128 MB and about a third of a second for each guess
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const LENGTH = 32;
const MIN_LENGTH = 14;

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: typeof COST) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
	if (password.length < MIN_LENGTH) throw new UserError(`Use at least ${MIN_LENGTH} characters`);
	const salt = randomBytes(16);
	const hash = await derive(password.normalize('NFKC'), salt, LENGTH, COST);
	return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), hash.toString('base64url')].join('.');
}

export async function isPassword(password: string, stored: string): Promise<boolean> {
	const [name, N, r, p, salt, hash] = stored.split('.');
	if (name !== 'scrypt' || !salt || !hash) return false;
	const expected = Buffer.from(hash, 'base64url');
	const actual = await derive(password.normalize('NFKC'), Buffer.from(salt, 'base64url'), expected.length, { ...COST, N: Number(N), r: Number(r), p: Number(p) });
	return timingSafeEqual(actual, expected);
}
