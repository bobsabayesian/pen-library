# Shared pen store, version 1

Status, 2026-12-06: the pen Worker (build step 1) is written, tested and deployed. The library page (`web/`) is deployed. moire's side (step 2) is written and tested, not deployed.

One private library of pens and calibrations, used by several plotter apps. The format is public; the pens are not.

- Format: [pen-v1.schema.json](../schema/pen-v1.schema.json)
- Example (made-up pen): [example.json](../schema/example.json)

## 1. Scope

In: pen records, calibrations per paper, a sync API, import and export files.
Out: paper definitions (paper is a free-text name), sharing between people, offline editing, anything about paths.

## 2. Format

The schema defines fields and ranges. These rules go with it.

- `tipMm` is the nominal tip. `lineMm` is what was measured. Never write one into the other.
- `gainMm` is per side.
- Calibrations are matched by `paper`, ignoring case. Saving one for the same paper replaces it.
- A client must send back unchanged the calibrations and `apps` entries it does not use.
- A missing value means "use the app's default for this kind".
- Adding or changing a field means a new version, because unknown fields are rejected.

### Kinds and app fields

| Store `kind` | moire `penType` | hike-plot `kind` | Handwriter `type` |
|---|---|---|---|
| `technical` | `isograph` | `technical` | `isograph` |
| `fineliner`, `gel`, `marker`, `custom` | same | same | same |

Reading a pen for a chosen paper (`cal` is that paper's calibration, possibly absent):

| App | Mapping |
|---|---|
| moire | `widthMm = cal.lineMm ?? tipMm`; `gainMm = cal.gainMm`; `transparency = cal.transparency ?? kind default`; `fillFactor = apps.moire.fillFactor ?? kind default` |
| hike-plot | `tipMm = tipMm`; `gainMm = (cal.lineMm - tipMm) / 2`, not below 0, so its drawn width equals the measured line; without `lineMm`, `cal.gainMm ?? kind default`; `transparency` as above |
| Handwriter | `type`, `tip_mm`, `color` only. It has no per-pen calibration fields, so it ignores calibrations |

Writing back: moire stores its measured `widthMm` as `lineMm`, and keeps the nominal tip separately as the pen's `tipMm`.

## 3. API

Browsers call `/api/pens...` on the app's own host. The app's Worker forwards the request, unchanged, to the pen Worker through a service binding. Bodies are JSON.

| Request | Does | Success |
|---|---|---|
| `GET /api/pens` | The whole library, in the file format | 200 |
| `PUT /api/pens/{id}` | Create (`If-None-Match: *`) or replace (`If-Match: "<rev>"`) one pen | 201 or 200, with the stored pen |
| `DELETE /api/pens/{id}` | Delete (`If-Match: "<rev>"`) | 204 |
| `POST /api/pens/import` | Add the pens in a library file | 200, `{ "added": n, "skipped": [...] }` |
| `GET /api/pens/login?return=/path` | Sign in, then go back to the app | 302 |
| `GET /schema/pen-v1.json` | The schema, on `pens.bobsabayesian.io`, no login | 200 |

Rules:

- The client makes the `id` for a new pen: `p_` and 10 random characters from a-z and 0-9. The body's `id` must match the path.
- The store sets `rev` and `updatedAt`, ignoring what was sent.
- Import skips a pen whose `id` or name (ignoring case) already exists. It never overwrites. An invalid file adds nothing.
- Export is `GET /api/pens` saved to a file.
- `return` must be a path on the same host: it starts with a single `/` and has no backslash, space or control character. Otherwise use `/`.

Errors are `{ "error": "<message>" }`:

| Status | When |
|---|---|
| 400 | Invalid body, or two calibrations for one paper |
| 401 | No valid token |
| 403 | Valid token, but not an allowed email, or a write from a disallowed origin |
| 404 | No such pen |
| 405 | Method not allowed on that address |
| 412 | `rev` is out of date, or the id already exists. Reload and try again |
| 413 | Body over 256 KB, or more than 200 pens |
| 428 | Write without `If-Match` or `If-None-Match` |

## 4. Access

- A Cloudflare Access application covers `/api/pens/*` and `/api/pens` on each app's host, allowing only the owner's email. `/schema/*` is not covered.
- The pen Worker verifies the token on every `/api/pens` request, with a copy of moire's `worker/access.ts`. It does not trust the forwarding app.
- It accepts a list of audience tags (`ACCESS_AUDS`), in case one Access application cannot cover every host.
- It also checks the token's email against `OWNER_EMAILS`, and treats a token with no email claim as signed out (401). The copy differs from moire's here, which falls back to `sub`.
- If the team domain, audiences or emails are unset, it answers 503.
- `access.ts` also accepts the token from a cookie, so every write must carry an `Origin` header in `ALLOWED_ORIGINS` and, with a body, `Content-Type: application/json`. No CORS headers are sent for `/api/pens`.
- Responses are `Cache-Control: no-store`.

## 5. Storage

- One R2 object per person: `pens/<SHA-256 of the lower-cased email>.json`, in a new bucket, `pen-library`, bound only to the pen Worker.
- Not `project-files`: nine projects bind that bucket, and any of them could read or overwrite the pens.
- Writes are conditional on the object's ETag. On a clash the Worker re-reads, re-checks `rev` and retries, up to 3 times.
- Before each write, the previous object is copied to `pens/<hash>.previous.json`.

## 6. Client behaviour

- Signed out: moire offers only its built-in pens and a **Sign in for my pens** button. Pens an earlier version saved in the browser are offered for import after sign-in.
- Sign-in opens in a new tab, so unsaved work stays, and the app looks again when its tab regains focus.
- Keeping a pen over a record whose tip or kind differs drops that record's calibrations: they were measured on another pen.
- Detect signed out by a 401, or by a redirect (`fetch` with `redirect: "manual"`).
- Signed in: show the store's pens and cache them. If the store is unreachable, the cache is read-only.
- The app remembers the chosen paper. With no match it uses `tipMm` and kind defaults, and says the pen is not calibrated for that paper.
- Applying a pen copies values into the project. Later changes in the store do not alter saved projects.

## 7. Moving existing pens

On first sign-in each app offers to import its local library, and leaves the local copy in place.

- **moire** (`moire-pen-library`): `widthMm` may be nominal or measured, and the record does not say which. If it is a listed tip for the kind, or the kind is `custom`, use it as `tipMm`. Otherwise store it as `lineMm`, take the nearest listed tip as `tipMm`, and ask the user to confirm. `gainMm` and a non-default `transparency` go in a calibration for paper `unspecified`.
- **hike-plot** (`walk-of-frame-pen-library`): `tipMm` carries over. `gainMm` and `transparency` that differ from the kind default go in an `unspecified` calibration.
- The same pen in both apps will be skipped the second time by name. Show the skipped names so they can be merged by hand.

## 8. Build order

1. Pen Worker: validation, API, access checks, schema route. Tests for each error row.
2. moire: keep the nominal tip, add a paper name to calibration, sync *My pens*.
3. hike-plot: sync *My pens*.
4. Handwriter: read-only picker.

## 9. To check before building

- How many hosts one Access application allows on this account.
