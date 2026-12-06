# pen-store

A private library of plotter pens and calibrations, shared by several apps. The format is public.

- [docs/spec.md](docs/spec.md): format rules, API, access, storage, how each app maps the fields
- [schema/pen-v1.schema.json](schema/pen-v1.schema.json): served at `/schema/pen-v1.json`; the Worker validates with this same file

## The page

`https://pens.bobsabayesian.io/` lists the pens and their calibrations, adds and deletes pens, imports and exports library
files, and makes a calibration sheet (up to 5 pens on A4) whose readings it saves back. The last sheet is remembered in
the browser that downloaded it, so enter the readings there. Source is in `web/`; `npm run build` writes `dist/`.

## Develop

```bash
npm install
npm test
npm run typecheck
```

The tests sign their own tokens and use Wrangler's local R2. `npm run dev` serves the schema, but `/api/pens` needs a real
Cloudflare Access token, so use the tests for it.

## Set up (once)

1. Create the bucket. No other project should bind it.

```bash
npx wrangler r2 bucket create pen-library
```

2. In Zero Trust, add a self-hosted Access application that allows only your email, with the paths `api/pens` and
   `api/pens/*` on each app's host.
3. Put its Audience tag in `ACCESS_AUDS` in `wrangler.toml`.
4. Deploy.

```bash
npm run deploy
```

5. Set who may use it (the address you sign in to Access with).

```bash
npx wrangler secret put OWNER_EMAILS
```

Until the audience tag and the email are both set, `/api/pens` answers 503.

## Connect an app

This Worker must be deployed before an app with a binding to it can be. moire's code is connected. Each app's host also
needs its `api/pens` paths in an Access application, with that application's tag in `ACCESS_AUDS`.

In the app's wrangler config:

```toml
[[services]]
binding = "PEN_STORE"
service = "pen-store"
```

In its Worker, before its other `/api/` handling, pass the request on unchanged:

```ts
if (path === '/api/pens' || path.startsWith('/api/pens/')) return env.PEN_STORE.fetch(req);
```

An app on a new origin also needs adding to `ALLOWED_ORIGINS`, or it can read but not write.
# pen-library
