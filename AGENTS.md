# AGENTS.md — temp-host

## Commands

| Command                     | What it does                                       |
| --------------------------- | -------------------------------------------------- |
| `bun dev`                   | Dev server with hot-reload                         |
| `bun run build`             | Build to `./dist` (target bun)                     |
| `bun run prod`              | Run built app from `./dist`                        |
| `bun test`                  | Unit tests (temp DB + fake Redis, no services)     |
| `bun run typecheck`         | Typecheck `src` and `test` with `tsc --noEmit`     |
| `bunx drizzle-kit generate` | Generate SQLite migrations from `src/db/schema.ts` |
| `bunx drizzle-kit migrate`  | Apply migrations                                   |

No lint or format scripts exist.

## Architecture

- **Runtime**: Bun, **Framework**: Hono with JSX (`hono/jsx`), **DB**: SQLite via Drizzle ORM (turso dialect)
- **Entrypoint**: `src/index.tsx` — mounts `/api` router (JSON), `/auth` router (HTML forms), serves `/file` and `/` HTML pages
- **Shared logic**: `src/account.ts` holds the operations both the HTML routes and the JSON API call (signup/login, account update, own file/text lists + deletes, file/text unlock, admin actions), so a behavior change lands in both at once.
- **Validation**: `src/validation.tsx` holds the valibot schemas and route helpers (`htmlForm`/`htmlQuery`/`htmlParam` render a 400 page, `apiBody`/`apiQuery`/`apiParam` return `{ "error": "..." }` at 400; `apiBody` picks JSON or form from the Content-Type). Every route with input (bodies, ids, pages, search, download `access`) is validated there; read validated values with `validBody(c)`.
- **CSRF**: `src/csrf.tsx` — double-submit cookie (`csrf`, httpOnly, SameSite=Lax, no `secure` so plain-http dev works) plus a hidden `csrf` field from `CsrfInput`; `csrfCheck` (mounted after auth on the HTML routers, per-route in `src/index.tsx`) 403s any non-GET request whose field doesn't match the cookie. The JSON API is exempt because it uses `Authorization: Bearer`.
- **API router**: `src/api.ts` — JSON mirror of the HTML app: `POST /api/file` and `POST /api/text` (auth+rate-limited; optional `password` form field), `GET /api/file/:id/info`, `POST /api/file/:id` / `POST /api/text/:id` (unlock with password + captcha), `GET /api/file/:id` (stream download; locked files need `?access=<token>`), `GET /api/text/:id`, `DELETE /api/file/:id` / `DELETE /api/text/:id`, `/api/auth/*` (captcha, signup, login, logout), `/api/me` (+ `/me/files?q=&page=`, `/me/texts`, `DELETE /me/files`), and `/api/admin/*` (users list/search, quota, text limit, block, delete a user's files/texts, signups toggle, invites). Bodies can be JSON or form data; errors are `{ "error": "..." }`.
- **Protected shares**: `files.password` and `texts.password` are argon2 hashes (empty = public). `/file/:id` shows an unlock form; a correct password renders the info page with a 1-hour JWT `access` token in the download link (`GET /api/file/:id?access=...`, enforced by `canAccessFile` in `src/helper.ts`). `/text/:id` has the same unlock form; the unlock POST just renders the content (no token needed). Both unlock POSTs require a fresh CAPTCHA (same `src/captcha.ts` flow as signup) before the password is checked, so password guessing can't be scripted.
- **Auth**: JWT with a 7-day `exp` (cookie expires with it; tokens without `exp` are rejected). Middlewares: `htmlAuth` (token from cookie), `jsonAuth` / `adminJson` (token from `Authorization: Bearer`). All reject blocked users (`users.blocked_at`); `adminAuth`/`adminJson` also require `role = 'admin'`. Set `SKIP_AUTH=true` to disable.
- **Admin**: `src/admin.tsx` — `/admin` dashboard (guarded by `adminAuth`, requires `users.role = 'admin'`): user list with file/text counts, storage usage/quota, block/unblock and bulk delete of a user's files or texts (`POST /admin/delete-all/:kind/:id`), search by name/email (`?q=`) and paginated 20 per page (`?page=`); block redirects back to the same search/page. Uploads store the uploader in `files.user_id`. Also toggles signup mode (`POST /admin/signups`) and creates one-time invite codes (`POST /admin/invites`, nanoid) and revokes unused ones (`POST /admin/invites/:id/revoke`, deletes the row).
- **Signup modes**: `settings` is a key/value table (`key` unique, `value` text). `signupRestricted` holds `"true"`/`"false"`; add new settings as rows. When restricted, `/auth/signup` requires an unused `invites.code`; the code is marked used atomically after the user is created.
- **Storage quota**: `users.storage_quota` (bytes; null = `DEFAULT_STORAGE_QUOTA` MB from env, unset = unlimited). `saveFile` sums the uploader's `files.size` before writing and returns 413 when it would exceed the quota; deleting or expiring files frees it. Admin sets per-user quotas in the users table (`POST /admin/quota/:id`, empty field = default); `/profile/files` shows the owner `used of total` (`storageUsed` + `formatSize`).
- **Text limit**: `users.text_limit` (count; null = `MAX_TEXTS_PER_USER` from env, unset = unlimited) caps `saveText`; it counts the user's `texts` rows first and throws 413 `text limit reached (x of y texts)`. Admin sets per-user limits in the users table (`POST /admin/text-limit/:id`, empty = default). Deleting or expiring texts frees a slot.
- **Profile**: `src/profile.tsx` — `/profile` (htmlAuth): view/edit name, email, password. Changing email or password requires the current password. `/profile/files` lists the user's own files and saved texts (`files.user_id` / `texts.user_id`) and lets them delete either; each list is paginated separately (`?page=` files, `?tpage=` texts, 20 per page), and files can be filtered by filename with `?q=`.
- **Pagination**: `src/pagination.tsx` — `pageParam`/`pageCount`/`Pager`; pages are 1-based, out-of-range pages clamp to the last one; `PAGE_SIZE` env controls items per page (default 20)
- **Rate limiting**: Redis-backed (`hono-rate-limiter` + `rate-limit-redis`). Skip with `RATE_LIMIT_SKIP=true`. Authenticated requests are keyed by JWT `id`, otherwise by client IP; auth/captcha/unlock routes always key by client IP. Set `TRUST_PROXY=true` behind a reverse proxy to use the first `X-Forwarded-For` IP.
- **CAPTCHA**: Redis-backed (`captcha:<id>`, 10-min TTL, consumed on first check), generated with `captcha-canvas` + `@napi-rs/canvas` at 320x110 dark background with per-char rotation/skew/colors, trace line, decoys, speckles, and a sine-wave pixel warp. Requires fonts on system (`fontconfig` in Docker).
- **Cleanup cron**: `src/cron.ts` — deletes expired/over-downloaded files daily at 5:00 AM and sweeps `./files` plus `files/` S3 objects that no DB row points at (`sweepOrphans`).
- **File storage**: `./files/` directory by default. If `S3_BUCKET` is set, uploads go to S3-compatible storage via Bun's `S3Client` (`src/storage.ts`), with `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_SESSION_TOKEN`. S3 rows store `s3://files/<name>` in `storagePath`; downloads, deletes and cron go through `src/storage.ts`. `sweepOrphans` scans local `./files` and lists `files/` in S3 (when configured), deleting objects with no DB row after a 1-hour grace period. DB records in SQLite `files` table.
- **Security headers**: `secureHeaders` (`hono/secure-headers`) is mounted first in `src/index.tsx`: nosniff, HSTS, frame/referrer/permissions policies, and a CSP (`script-src 'self'`, `img-src 'self' data:` for captchas, `style-src` allows inline attributes). Confirm dialogs use `data-confirm` + `static/confirm.js` instead of inline `onsubmit`, since CSP blocks inline handlers.
- **Expiry presets**: `AgeField` (`src/index.tsx`) keeps the free-text `age` field and adds preset buttons (`static/agePresets.js` fills the field); presets longer than `MAX_AGE` are hidden so they can't be silently clamped.
- **Share results**: `POST /file` and `POST /text` render `shareResult` (`src/index.tsx`): absolute link, a copy button (`static/result.js`, clipboard API with a textarea fallback for plain-http pages) and a QR code (`qrcode` rendered to inline SVG).

## Environment (`.env`)

Key vars: `DATABASE_URL` (file:./db.sqlite), `JWT_SECRET`, `REDIS_URL`, `SKIP_AUTH`, `MAX_AGE`, `MAX_DOWNLOAD_COUNT`, `MAX_FILE_SIZE` (MB), `DEFAULT_STORAGE_QUOTA` (MB), `MAX_TEXTS_PER_USER`, `RATE_LIMIT_*`, `ADMIN_EMAIL` + `ADMIN_PASSWORD` (creates/promotes that account to admin on startup), optional `S3_BUCKET` + `S3_ENDPOINT`/`S3_REGION`/`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`/`S3_SESSION_TOKEN`

## Docker

`docker compose up` starts valkey + app. Dockerfile installs `fontconfig` for CAPTCHA. Mounts `./sqlite-data`, `./files` as volumes.

## Conventions

- Tests live in `test/` (`bun test`); `test/setup.ts` builds a throwaway SQLite DB in `test/tmp/` and mocks `ioredis` in memory, so no Redis is needed
- Uses Hono JSX (`react-jsx` transform, `hono/jsx` import source) for server-rendered HTML
- No client-side framework; vanilla JS in `static/`
- Pico CSS (`pico.classless.slate.min.css`) for styling via `static/`
