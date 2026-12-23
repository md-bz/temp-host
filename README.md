# Temp Host

A self-hosted temporary file and text sharing service built with **Bun** and **Hono**. Files and texts expire automatically after a configured time or download limit, and can optionally be password protected.

## Features

- Temporary file and text sharing with expiry and download-count limits
- Password-protected shares with CAPTCHA + argon2 verification
- JWT authentication with signup, login, logout, and profile editing
- Admin dashboard with user search, quotas, text limits, blocking, invite-only signups, and bulk content deletion
- Redis-backed CAPTCHA and rate limiting, with optional `X-Forwarded-For` support behind a trusted proxy
- Local filesystem storage (default) or S3-compatible object storage
- Automatic cleanup of expired content and orphaned files/objects
- Server-rendered HTML UI with CSRF protection and security headers
- JSON API with Bearer tokens and in-app API docs at `/api`
- Pagination and search, with configurable page size

## Tech Stack

- **Runtime**: [Bun](https://bun.sh)
- **Framework**: [Hono](https://hono.dev)
- **Database**: SQLite / libSQL via [Drizzle ORM](https://orm.drizzle.team)
- **CAPTCHA / Rate Limit Store**: Redis or Valkey (required)
- **CAPTCHA Rendering**: `captcha-canvas` + `@napi-rs/canvas`
- **Frontend**: Hono JSX + vanilla JS in `static/`

## Requirements

- [Bun](https://bun.sh)
- Redis or Valkey (required for CAPTCHA and rate limiting)
- SQLite or another libSQL-compatible database

## Setup

```bash
git clone https://github.com/md-bz/temp-host.git
cd temp-host
bun install

cp .env.example .env
# edit .env for your environment
mkdir -p data files

bun dev
```

## Environment Variables

| Variable                                                                                   | Description                                                         |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `DATABASE_URL`                                                                             | libSQL database URL, e.g. `file:./data/db.sqlite`                   |
| `JWT_SECRET`                                                                               | Secret used to sign JWTs                                            |
| `REDIS_URL`                                                                                | Redis/Valkey URL for CAPTCHA and rate limiting                      |
| `MAX_AGE`                                                                                  | Default share TTL, e.g. `1d`, `2h`, `30m`                           |
| `MAX_DOWNLOAD_COUNT`                                                                       | Default max downloads per file                                      |
| `MAX_FILE_SIZE`                                                                            | Max upload size in MB (optional)                                    |
| `DEFAULT_STORAGE_QUOTA`                                                                    | Default per-user storage quota in MB (optional, unlimited if unset) |
| `MAX_TEXTS_PER_USER`                                                                       | Default saved-text limit per user (optional, unlimited if unset)    |
| `PAGE_SIZE`                                                                                | Items per page in admin, profile, and API lists (default `20`)      |
| `SKIP_AUTH`                                                                                | `true` to disable auth middleware (intended for local development)  |
| `RATE_LIMIT_WINDOW`                                                                        | Rate-limit window, e.g. `15m`                                       |
| `RATE_LIMIT_COUNT`                                                                         | Allowed requests per window                                         |
| `RATE_LIMIT_SKIP`                                                                          | `true` to disable rate limiting                                     |
| `TRUST_PROXY`                                                                              | `true` to use the first `X-Forwarded-For` IP behind a reverse proxy |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD`                                                           | Creates or promotes that account to admin on startup                |
| `S3_BUCKET`                                                                                | Enables S3-compatible storage instead of local `./files`            |
| `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_SESSION_TOKEN` | S3 connection settings                                              |

When `S3_BUCKET` is set, uploads go to S3 and rows store the key in `files.storage_path`; otherwise files are stored in `./files/`. S3 credentials need read/write access plus `ListBucket` and `DeleteObject` for orphan cleanup.

## Usage

### Web UI

- `/auth/signup` and `/auth/login` — create an account and sign in
- `/` — upload a file or save a text
- `/file/:id` and `/text/:id` — view a share, or unlock it with its password + CAPTCHA
- `/profile` and `/profile/files` — edit your account, view, search, and delete your shares
- `/admin` — admin dashboard (requires an admin account)
- `/api` — API reference page

Share results include a copyable link and QR code.

### JSON API

- Send `Authorization: Bearer <token>` for authenticated routes.
- Request bodies can be JSON or form data; uploads use `multipart/form-data`.
- Errors return `{ "error": "..." }` with the matching HTTP status.

Flow:

1. `GET /api/auth/captcha` returns `{ id, image }` (a PNG data URL).
2. `POST /api/auth/login` with `email`, `password`, `captchaId`, `captchaText` returns `{ token, user }`.
3. Use the token on file/text, account, and admin routes.
4. Password-protected files/texts require a fresh CAPTCHA via their `POST /api/file/:id` or `POST /api/text/:id` unlock endpoint. File unlock returns an `access` token to pass as `?access=...` on download.

Example upload:

```bash
curl -X POST "http://localhost:3000/api/file" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@./example.txt" \
  -F "age=1d" \
  -F "downloadCount=10"
```

See `/api` in the app or `src/api.ts` for the full route list.

## Storage & Cleanup

A daily cron job (5:00 AM) deletes expired and over-downloaded content, then sweeps local `./files` and S3 `files/` objects that no database row references after a 1-hour grace period.

## Build & Production

```bash
bun run build
bun run prod
```

`bun run build` bundles the app into `./dist`; `bun run prod` runs the built entrypoint. Set `NODE_ENV=production` for secure cookies.

## Tests

```bash
bun test
bun run typecheck
```

Tests use a temporary SQLite database and an in-memory Redis mock, so no external services are required.

## License

GPL3
