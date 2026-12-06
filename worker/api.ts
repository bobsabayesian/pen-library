import schema from '../schema/pen-v1.schema.json';
import { fetchKeys, verifyAccess } from './access';
import { libraryKey, readLibrary, updateLibrary, type Bucket, type Change } from './store';
import { libraryError, penError, type Library, type Pen } from './validate';

export interface Env {
  PENS: Bucket;
  ACCESS_TEAM_DOMAIN?: string;
  /** Access audience tags, comma-separated */
  ACCESS_AUDS?: string;
  /** who may use the store, comma-separated (a secret) */
  OWNER_EMAILS?: string;
  /** the app origins that may write, comma-separated */
  ALLOWED_ORIGINS?: string;
}

export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_PENS = 200;

const list = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const NO_STORE = { 'cache-control': 'no-store' };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...NO_STORE, ...headers } });
const fail = (status: number, error: string, headers: Record<string, string> = {}) => json({ error }, status, headers);
const busy = () => fail(412, 'The library changed while saving. Reload and try again.');

/** A path on the same host, or "/". Spaces and control characters are refused because browsers drop some of them from a URL. */
export function safeReturn(path: string | null): string {
  return path && /^\/(?!\/)[\x21-\x7e]*$/.test(path) && !path.includes('\\') ? path : '/';
}

async function readJson(req: Request): Promise<{ value: unknown } | Response> {
  if (!/^application\/json\b/i.test(req.headers.get('content-type') ?? '')) return fail(400, 'Send application/json.');
  const tooBig = () => fail(413, 'The body is over 256 KB.');
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return tooBig();
  const body = await req.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) return tooBig();
  try { return { value: JSON.parse(new TextDecoder().decode(body)) }; } catch { return fail(400, 'The body is not JSON.'); }
}

/** The revision named by If-Match: "3" -> 3. */
const matchRev = (h: string | null): number | null => { const m = /^"(\d+)"$/.exec(h ?? ''); return m ? Number(m[1]) : null; };

async function putPen(req: Request, bucket: Bucket, key: string, id: string, now: Date): Promise<Response> {
  const creating = req.headers.get('if-none-match') === '*';
  const ifMatch = req.headers.get('if-match');
  if (!creating && !ifMatch) return fail(428, 'Send If-None-Match: * to create, or If-Match to replace.');
  const body = await readJson(req);
  if (body instanceof Response) return body;
  if (!body.value || typeof body.value !== 'object' || Array.isArray(body.value)) return fail(400, 'Send one pen.');
  const { rev: _rev, updatedAt: _at, ...sent } = body.value as Record<string, unknown>;
  const wrong = penError(sent);
  if (wrong) return fail(400, wrong);
  if (sent.id !== id) return fail(400, 'The id in the body is not the id in the address.');

  const done = await updateLibrary<Response | Pen>(bucket, key, (library): Change<Response | Pen> => {
    const at = library.pens.findIndex((p) => p.id === id);
    const old = library.pens[at];
    if (creating) {
      if (old) return { result: fail(412, 'That id already exists.') };
      if (library.pens.length >= MAX_PENS) return { result: fail(413, `The library is full (${MAX_PENS} pens).`) };
    } else {
      if (!old) return { result: fail(404, 'No such pen.') };
      if (matchRev(ifMatch) !== old.rev) return { result: fail(412, 'That pen has changed. Reload and try again.') };
    }
    const pen: Pen = { ...(sent as unknown as Pen), rev: (old?.rev ?? 0) + 1, updatedAt: now.toISOString() };
    const pens = old ? library.pens.map((p, i) => (i === at ? pen : p)) : [...library.pens, pen];
    return { write: { ...library, pens }, result: pen };
  });
  if (!done) return busy();
  if (done.result instanceof Response) return done.result;
  return json(done.result, creating ? 201 : 200, { etag: `"${done.result.rev}"` });
}

async function deletePen(req: Request, bucket: Bucket, key: string, id: string): Promise<Response> {
  const ifMatch = req.headers.get('if-match');
  if (!ifMatch) return fail(428, 'Send If-Match.');
  const done = await updateLibrary<Response>(bucket, key, (library) => {
    const old = library.pens.find((p) => p.id === id);
    if (!old) return { result: fail(404, 'No such pen.') };
    if (matchRev(ifMatch) !== old.rev) return { result: fail(412, 'That pen has changed. Reload and try again.') };
    return { write: { ...library, pens: library.pens.filter((p) => p.id !== id) }, result: new Response(null, { status: 204, headers: NO_STORE }) };
  });
  return done ? done.result : busy();
}

async function importPens(req: Request, bucket: Bucket, key: string, now: Date): Promise<Response> {
  const body = await readJson(req);
  if (body instanceof Response) return body;
  const wrong = libraryError(body.value);
  if (wrong) return fail(400, wrong);
  const incoming = (body.value as Library).pens;
  const done = await updateLibrary<Response>(bucket, key, (library) => {
    const ids = new Set(library.pens.map((p) => p.id));
    const names = new Set(library.pens.map((p) => p.name.toLowerCase()));
    const added: Pen[] = [];
    const skipped: { id: string; name: string; reason: 'id' | 'name' }[] = [];
    for (const pen of incoming) {
      const reason = ids.has(pen.id) ? 'id' : names.has(pen.name.toLowerCase()) ? 'name' : null;
      if (reason) { skipped.push({ id: pen.id, name: pen.name, reason }); continue; }
      ids.add(pen.id);
      names.add(pen.name.toLowerCase());
      added.push({ ...pen, rev: 1, updatedAt: now.toISOString() });
    }
    if (library.pens.length + added.length > MAX_PENS) return { result: fail(413, `That would make more than ${MAX_PENS} pens.`) };
    const result = json({ added: added.length, skipped });
    return added.length ? { write: { ...library, pens: [...library.pens, ...added] }, result } : { result };
  });
  return done ? done.result : busy();
}

export async function handle(req: Request, env: Env, keys = fetchKeys, now = new Date()): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  if (path === '/schema/pen-v1.json') {
    if (method !== 'GET' && method !== 'HEAD') return fail(405, 'Method not allowed.', { allow: 'GET, HEAD' });
    return new Response(method === 'HEAD' ? null : JSON.stringify(schema, null, 2), {
      headers: { 'content-type': 'application/schema+json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600' },
    });
  }
  if (path !== '/api/pens' && !path.startsWith('/api/pens/')) return fail(404, 'Not found.');

  const auds = list(env.ACCESS_AUDS);
  const owners = list(env.OWNER_EMAILS).map((e) => e.toLowerCase());
  if (!env.ACCESS_TEAM_DOMAIN || !auds.length || !owners.length) return fail(503, 'The pen store is not set up yet.');

  let email: string | null = null;
  for (const aud of auds) {
    const user = await verifyAccess(req, { team: env.ACCESS_TEAM_DOMAIN, aud }, keys, Math.floor(now.getTime() / 1000));
    if (user) { email = user.email; break; }
  }
  if (email === null) return fail(401, 'Not signed in.');
  if (!owners.includes(email.toLowerCase())) return fail(403, 'This pen store is private.');

  const write = method !== 'GET' && method !== 'HEAD';
  if (write && !list(env.ALLOWED_ORIGINS).includes(req.headers.get('origin') ?? '')) return fail(403, 'Writes are not allowed from this origin.');

  const key = await libraryKey(email);
  const only = (allow: string) => fail(405, 'Method not allowed.', { allow });

  if (path === '/api/pens') return method === 'GET' ? json(await readLibrary(env.PENS, key)) : only('GET');
  if (path === '/api/pens/login') {
    return method === 'GET' ? new Response(null, { status: 302, headers: { location: safeReturn(url.searchParams.get('return')), ...NO_STORE } }) : only('GET');
  }
  if (path === '/api/pens/import') return method === 'POST' ? importPens(req, env.PENS, key, now) : only('POST');

  const id = /^\/api\/pens\/(p_[a-z0-9]{10})$/.exec(path)?.[1];
  if (!id) return fail(404, 'No such pen.');
  if (method === 'PUT') return putPen(req, env.PENS, key, id, now);
  if (method === 'DELETE') return deletePen(req, env.PENS, key, id);
  return only('PUT, DELETE');
}

