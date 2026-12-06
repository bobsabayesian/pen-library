import { emptyLibrary, type Library } from './validate';

/** The slice of an R2 bucket that is used here. */
export interface Bucket {
  get(key: string): Promise<{ etag: string; text(): Promise<string> } | null>;
  put(key: string, value: string, options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string }; httpMetadata?: { contentType: string } }): Promise<unknown>;
}

const JSON_TYPE = { contentType: 'application/json' };
const ATTEMPTS = 3;

/** Where one person's library lives: named by a hash, so the bucket's keys hold no addresses. */
export async function libraryKey(email: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email.toLowerCase()));
  return `pens/${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')}.json`;
}

export async function readLibrary(bucket: Bucket, key: string): Promise<Library> {
  const o = await bucket.get(key);
  return o ? (JSON.parse(await o.text()) as Library) : emptyLibrary();
}

/** A change either leaves a new library to write (with what to answer), or just an answer. */
export type Change<T> = { write: Library; result: T } | { write?: undefined; result: T };

/**
 * Read, change and write back, only if nobody else wrote in between; otherwise start again from what is there now.
 * The library as it was is kept beside it. Returns null if it kept losing the race.
 */
export async function updateLibrary<T>(bucket: Bucket, key: string, change: (library: Library) => Change<T>): Promise<{ result: T } | null> {
  for (let i = 0; i < ATTEMPTS; i++) {
    const o = await bucket.get(key);
    const before = o ? await o.text() : null;
    const next = change(before === null ? emptyLibrary() : (JSON.parse(before) as Library));
    if (!next.write) return { result: next.result };
    if (before !== null) await bucket.put(key.replace(/\.json$/, '.previous.json'), before, { httpMetadata: JSON_TYPE });
    const onlyIf = o ? { etagMatches: o.etag } : { etagDoesNotMatch: '*' };
    if (await bucket.put(key, JSON.stringify(next.write), { onlyIf, httpMetadata: JSON_TYPE })) return { result: next.result };
  }
  return null;
}
