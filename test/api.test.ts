import { readFileSync } from 'node:fs';
import { getPlatformProxy } from 'wrangler';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handle, safeReturn, type Env } from '../worker/api';
import { libraryKey, updateLibrary, type Bucket } from '../worker/store';

const TEAM = 'team.cloudflareaccess.com';
const OWNER = 'owner@example.com';
const APP = 'https://moire.example.com';
const example = JSON.parse(readFileSync(new URL('../schema/example.json', import.meta.url), 'utf8'));

// the real R2 behaviour (conditional writes included), simulated locally
interface TestBucket extends Bucket {
  list(): Promise<{ objects: { key: string }[] }>;
  delete(keys: string[]): Promise<void>;
}
const platform = await getPlatformProxy<{ PENS: TestBucket }>({ persist: false });
const r2 = platform.env.PENS;
let bucket: Bucket;
let privateKey: CryptoKey;
let jwk: JsonWebKey;

const b64 = (v: string | ArrayBuffer) => Buffer.from(v as ArrayBuffer).toString('base64url');
const keys = async () => [{ ...jwk, kid: 'k1' } as { kid: string; kty: string; n: string; e: string }];

async function token(claims: Record<string, unknown> = {}) {
  const head = b64(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
  const body = b64(JSON.stringify({ iss: `https://${TEAM}`, aud: ['aud1'], exp: Math.floor(Date.now() / 1000) + 600, email: OWNER, ...claims }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64(sig)}`;
}

const env = (extra: Partial<Env> = {}): Env => ({ PENS: bucket, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUDS: 'other, aud1', OWNER_EMAILS: OWNER, ALLOWED_ORIGINS: APP, ...extra });

interface Opts { method?: string; body?: unknown; headers?: Record<string, string>; claims?: Record<string, unknown>; env?: Partial<Env> }
async function call(path: string, o: Opts = {}) {
  const headers: Record<string, string> = { 'cf-access-jwt-assertion': await token(o.claims), origin: APP, ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers };
  const body = o.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
  return handle(new Request(APP + path, { method: o.method ?? 'GET', headers, body }), env(o.env), keys);
}

const pen = (n = 1, extra: Record<string, unknown> = {}) => ({ ...example.pens[0], id: `p_${String(n).padStart(10, '0')}`, name: `Pen ${n}`, ...extra });
const create = (p = pen(), o: Opts = {}) => call(`/api/pens/${p.id}`, { method: 'PUT', body: p, headers: { 'if-none-match': '*' }, ...o });
const replace = (p: ReturnType<typeof pen>, rev: number) => call(`/api/pens/${p.id}`, { method: 'PUT', body: p, headers: { 'if-match': `"${rev}"` } });
const library = async () => (await (await call('/api/pens')).json()) as { pens: { id: string; name: string; rev: number }[] };

beforeAll(async () => {
  bucket = r2;
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  privateKey = pair.privateKey;
  jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
});
beforeEach(async () => {
  const all = await r2.list();
  if (all.objects.length) await r2.delete(all.objects.map((o) => o.key));
});
afterAll(() => platform.dispose());

describe('access', () => {
  it('serves the schema without a sign-in, and it is the file in schema/', async () => {
    const r = await handle(new Request('https://pens.example.com/schema/pen-v1.json'), { PENS: bucket });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(JSON.parse(readFileSync(new URL('../schema/pen-v1.schema.json', import.meta.url), 'utf8')));
  });
  it('is shut until set up', async () => {
    for (const missing of ['ACCESS_TEAM_DOMAIN', 'ACCESS_AUDS', 'OWNER_EMAILS'] as const) {
      expect((await call('/api/pens', { env: { [missing]: '' } })).status).toBe(503);
    }
  });
  it('refuses no token, a wrong audience, an expired token and one with no email', async () => {
    expect((await handle(new Request(`${APP}/api/pens`), env(), keys)).status).toBe(401);
    for (const claims of [{ aud: ['nope'] }, { exp: 1 }, { email: undefined, sub: OWNER }]) expect((await call('/api/pens', { claims })).status).toBe(401);
  });
  it('refuses a signature that does not match', async () => {
    const [h, , s] = (await token()).split('.');
    const forged = `${h}.${b64(JSON.stringify({ iss: `https://${TEAM}`, aud: 'aud1', exp: 9999999999, email: OWNER }))}.${s}`;
    expect((await call('/api/pens', { headers: { 'cf-access-jwt-assertion': forged } })).status).toBe(401);
  });
  it('refuses someone else, and writes from another origin', async () => {
    expect((await call('/api/pens', { claims: { email: 'else@example.com' } })).status).toBe(403);
    expect((await create(pen(), { headers: { 'if-none-match': '*', origin: 'https://evil.example' } })).status).toBe(403);
    expect((await create(pen(), { headers: { 'if-none-match': '*', origin: '' } })).status).toBe(403);
    expect((await library()).pens).toEqual([]);
  });
  it('only redirects within the host after signing in', async () => {
    const r = await call('/api/pens/login?return=/inks%3Fa%3D1');
    expect([r.status, r.headers.get('location')]).toEqual([302, '/inks?a=1']);
    for (const bad of [null, 'https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', '/ /x']) expect(safeReturn(bad)).toBe('/');
  });
});

describe('pens', () => {
  it('creates, replaces and deletes, counting revisions and keeping the previous library', async () => {
    const made = await create(pen(1, { rev: 99 }));
    expect(made.status).toBe(201);
    expect(made.headers.get('etag')).toBe('"1"');
    expect(made.headers.get('cache-control')).toBe('no-store');
    const changed = await replace(pen(1, { name: 'Renamed' }), 1);
    expect(changed.status).toBe(200);
    expect((await library()).pens).toMatchObject([{ name: 'Renamed', rev: 2 }]);
    const previous = await bucket.get((await libraryKey(OWNER)).replace('.json', '.previous.json'));
    expect(JSON.parse(await previous!.text()).pens[0].name).toBe('Pen 1');
    expect((await call(`/api/pens/${pen().id}`, { method: 'DELETE', headers: { 'if-match': '"2"' } })).status).toBe(204);
    expect((await library()).pens).toEqual([]);
  });
  it('refuses stale, missing and unconditional writes', async () => {
    await create();
    expect((await create()).status).toBe(412);
    expect((await replace(pen(), 7)).status).toBe(412);
    expect((await replace(pen(2), 1)).status).toBe(404);
    expect((await call(`/api/pens/${pen().id}`, { method: 'PUT', body: pen() })).status).toBe(428);
    expect((await call(`/api/pens/${pen().id}`, { method: 'DELETE' })).status).toBe(428);
    expect((await call(`/api/pens/${pen().id}`, { method: 'DELETE', headers: { 'if-match': '"7"' } })).status).toBe(412);
    expect((await call(`/api/pens/${pen(2).id}`, { method: 'DELETE', headers: { 'if-match': '"1"' } })).status).toBe(404);
    expect((await call(`/api/pens/${pen().id}`)).status).toBe(405);
  });
  it('rejects bad pens', async () => {
    const cal = example.pens[0].calibrations[0];
    const bad = [
      pen(1, { name: '   ' }), pen(1, { kind: 'isograph' }), pen(1, { tipMm: 0 }), pen(1, { color: '#ABCDEF' }), pen(1, { extra: 1 }),
      pen(1, { calibrations: [{ paper: 'x', date: '2026-01-01' }] }), pen(1, { calibrations: [{ ...cal, date: 'yesterday' }] }),
      pen(1, { calibrations: [cal, { ...cal, paper: cal.paper.toUpperCase() }] }), pen(1, { apps: { moire: 1 } }),
    ];
    for (const p of bad) expect((await create(p)).status, JSON.stringify(p)).toBe(400);
    expect((await call(`/api/pens/${pen(2).id}`, { method: 'PUT', body: pen(1), headers: { 'if-none-match': '*' } })).status).toBe(400);
    for (const body of ['{', 'null', '[]']) expect((await call(`/api/pens/${pen().id}`, { method: 'PUT', body, headers: { 'if-none-match': '*' } })).status).toBe(400);
    expect((await create(pen(), { headers: { 'if-none-match': '*', 'content-type': 'text/plain' } })).status).toBe(400);
    expect((await create(pen(1, { apps: { moire: { big: 'x'.repeat(300_000) } } }))).status).toBe(413);
    expect((await library()).pens).toEqual([]);
  });
});

describe('import', () => {
  const file = (...pens: unknown[]) => ({ format: 'pen-library', version: 1, pens });
  const load = (body: unknown) => call('/api/pens/import', { method: 'POST', body });

  it('adds new pens and skips matching ids and names without overwriting', async () => {
    await create();
    const r = await load(file(pen(1, { name: 'Other' }), pen(2, { name: 'PEN 1' }), pen(3), pen(4, { name: 'pen 3' })));
    expect(await r.json()).toMatchObject({ added: 1, skipped: [{ reason: 'id' }, { reason: 'name' }, { reason: 'name' }] });
    expect((await library()).pens.map((p) => p.name)).toEqual(['Pen 1', 'Pen 3']);
  });
  it('accepts an exported library back', async () => {
    await create();
    expect(await (await load(await library())).json()).toMatchObject({ added: 0 });
  });
  it('adds nothing from an invalid file, or one that would overfill', async () => {
    expect((await load(file(pen(1), pen(2, { tipMm: -1 })))).status).toBe(400);
    const many = Array.from({ length: 200 }, (_, i) => pen(i + 10, { calibrations: [], apps: {} }));
    expect((await load(file(...many))).status).toBe(200);
    expect((await load(file(pen(1)))).status).toBe(413);
    expect((await create(pen(1))).status).toBe(413);
    expect((await library()).pens).toHaveLength(200);
  });
});

describe('writing at the same time', () => {
  it('keeps both of two simultaneous creates', async () => {
    expect((await Promise.all([create(pen(1)), create(pen(2))])).map((r) => r.status)).toEqual([201, 201]);
    expect((await library()).pens).toHaveLength(2);
  });
  it('does not overwrite a write that landed in between, and gives up in the end', async () => {
    await create();
    const key = await libraryKey(OWNER);
    let n = 0;
    const racing: Bucket = {
      get: async (k) => {
        const o = await bucket.get(k);
        const text = o ? await o.text() : '';
        await bucket.put(k, JSON.stringify({ format: 'pen-library', version: 1, pens: [pen(++n + 1)] }));
        return o ? { etag: o.etag, text: async () => text } : null;
      },
      put: (k, v, opts) => bucket.put(k, v, opts),
    };
    expect(await updateLibrary(racing, key, (l) => ({ write: { ...l, pens: [] }, result: 0 }))).toBeNull();
    expect((await library()).pens).toHaveLength(1);
  });
  it('does not create over a library that appeared in between', async () => {
    await create();
    const blind: Bucket = { get: async () => null, put: (k, v, opts) => bucket.put(k, v, opts) };
    expect(await updateLibrary(blind, await libraryKey(OWNER), (l) => ({ write: l, result: 0 }))).toBeNull();
    expect((await library()).pens).toHaveLength(1);
  });
});
