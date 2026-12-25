import { createHash } from 'node:crypto';
import type { Db } from 'mongodb';

export interface CollectionPrint {
	count: number;
	sha256: string;
	indexes: string[];
}
export type Fingerprint = Record<string, CollectionPrint>;

/** Count, hash and index names of every collection. Two databases with the same fingerprint hold the same data. */
export async function fingerprint(db: Db): Promise<Fingerprint> {
	const names = (await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray()).map(({ name }) => name).filter((name) => !name.startsWith('system.'));
	const prints: Fingerprint = {};
	for (const name of names.toSorted()) {
		const collection = db.collection(name);
		const hash = createHash('sha256');
		let count = 0;
		// Raw bytes, so a changed type or field order is noticed too
		for await (const doc of collection.find({}, { raw: true, sort: { _id: 1 } })) {
			hash.update(doc as unknown as Uint8Array);
			count += 1;
		}
		prints[name] = { count, sha256: hash.digest('hex'), indexes: (await collection.indexes()).map((index) => index.name ?? '').toSorted() };
	}
	return prints;
}

/** Every difference in plain words. Empty when both hold the same data. */
export function differences(expected: Fingerprint, actual: Fingerprint): string[] {
	const names = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].toSorted();
	return names.flatMap((name) => {
		const [a, b] = [expected[name], actual[name]];
		if (!a) return [`${name} should not be there`];
		if (!b) return [`${name} is missing`];
		if (a.count !== b.count) return [`${name} has ${b.count} documents instead of ${a.count}`];
		if (a.sha256 !== b.sha256) return [`${name} has the same number of documents, but different content`];
		if (a.indexes.join() !== b.indexes.join()) return [`${name} has other indexes`];
		return [];
	});
}
