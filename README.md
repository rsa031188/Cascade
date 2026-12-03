# CASCADE

**Think. Connect. Organize.**

![CASCADE logo](logo.png)

CASCADE is a self-contained web application for organizing text into visual, hierarchical cascades. It combines a responsive browser interface with an Express API, authenticated workspaces, role-based access control, invitations, versioned workspace state, import/export, and SQLite persistence.

This README is the operational documentation for the repository. It describes the implementation that exists in the codebase, the deployment assumptions discovered during the code audit, and the limitations that must be understood before using the application in production.

## Contents

- [Product overview](#product-overview)
- [Technology stack](#technology-stack)
- [Features](#features)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Configuration](#configuration)
- [Local development](#local-development)
- [Testing and verification](#testing-and-verification)
- [Production deployment](#production-deployment)
- [Hostinger Web/Cloud deployment](#hostinger-webcloud-deployment)
- [Generic Linux deployment](#generic-linux-deployment)
- [Containers and process managers](#containers-and-process-managers)
- [Database, backups, and upgrades](#database-backups-and-upgrades)
- [HTTP API](#http-api)
- [Roles and permissions](#roles-and-permissions)
- [Security and audit findings](#security-and-audit-findings)
- [Operations and troubleshooting](#operations-and-troubleshooting)
- [Project structure](#project-structure)
- [Known limitations](#known-limitations)

## Product overview

A CASCADE workspace can contain:

```text
Workspace
└── Project
    ├── Nested project
    ├── Category
    │   └── Subject
    │       └── Title
    │           └── Text box
    │               └── Child text box
    └── Visual properties
        ├── Color
        ├── Badge/symbol
        └── Visibility and expansion state
```

The browser editor supports nested projects, categories, subjects, titles, and connected text boxes. Items can be renamed, colored, assigned badges, hidden, reordered, nested by drag and drop, searched, exported, imported, and restored from recent workspace snapshots.

The user interface is currently written in English.

## Technology stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| Runtime | Node.js 22.x | Application process |
| HTTP server | Express 5 | Static delivery, REST API, middleware |
| Authentication | `express-session` | Server-side sessions in signed HTTP cookies |
| Session store | Custom SQLite session store | Persistent sessions across process restarts |
| Password hashing | `bcryptjs` | Password hashing with a work factor of 12 |
| Database | SQLite through `better-sqlite3` | Users, workspaces, permissions, sessions, invites, snapshots |
| Configuration | `dotenv` | Local `.env` loading |
| Frontend | React 19 + Vite, alongside the existing HTML/CSS and browser JavaScript | Incremental UI migration; editor and data model remain on the existing implementation |
| Tests | Node.js built-in test runner | Startup and end-to-end API coverage |

The frontend migration is incremental, not a rewrite: React owns the layout switch, zoom controls, authentication/password dialogs, and recursive text-box tree in the canvas. The tree components call the existing model, autosave, connector, appearance, deadline, and drag-and-drop helpers through `window.CASCADE_UI`; the workspace/navigation hierarchy and most other dialogs remain in the legacy imperative UI. Vite builds the current entry page to `dist/`; Express serves that build and the API from the same origin. `/legacy` (also used as a safe fallback when no build exists) serves the previous interface snapshot. No API contract, database schema, workspace JSON format, authentication flow, or tenant boundary was changed in this frontend slice.

## Features

- Account registration, login, logout, and current-user lookup.
- A personal workspace created automatically during registration.
- Global administrators and workspace-level roles.
- Workspaces with create, rename, duplicate, and delete actions; duplicate creates a private copy of the saved state.
- Workspace management actions are restricted to owners and workspace administrators; deletion requires confirmation in the UI.
- Workspaces with members and one-time invitation links.
- Invitation roles: `admin`, `editor`, and `reader` in the UI; internally these map to `admin`, `member`, and `viewer`.
- Hierarchical project, category, subject, title, and text-box editing.
- Recursive nested projects and child text boxes.
- Drag-and-drop placement before, inside, or after another item.
- Custom colors and badges.
- Last-modified timestamp tracking for projects, categories, subjects, titles, and boxes.
- Optional due dates on every hierarchy level, including nested projects and boxes, chosen through a calendar date picker.
- Clickable HTTP/HTTPS links attached to text boxes.
- CASCADE brand mark exported as `logo.png`; the same mark is used for `favicon.png` and `favicon.ico`.
- Hidden-item mode and restoration of hidden items.
- Automatic debounced persistence of workspace state.
- Optimistic version checking to prevent silent overwrites by stale clients.
- Export to a versioned `.cascade.json` document.
- Import with client-side validation and confirmation before replacing workspace content.
- Up to 50 recent workspace snapshots and non-destructive snapshot restoration.
- Search and keyboard shortcuts: `Ctrl/Cmd+K` for search, `Ctrl/Cmd+E` for export, and `Ctrl/Cmd+I` for import.
- Liveness and readiness endpoints for hosting platforms and reverse proxies.

## Architecture

```text
Browser
  └── index.html, CSS, browser JavaScript
        │ same-origin HTTPS/HTTP JSON requests
        ▼
Express 5 (server.js)
  ├── Authentication and session management
  ├── Workspace authorization and invitations
  ├── Workspace state, versions, export, and restore API
  ├── Health and readiness endpoints
  └── Static application delivery
        │
        ▼
SQLite file with WAL enabled
  ├── users
  ├── sessions
  ├── workspaces
  ├── workspace_members
  ├── workspace_invites
  └── workspace_versions
```

The application is deliberately designed for **one Node.js process and one SQLite file**. Do not run multiple replicas against the same SQLite database file. SQLite is suitable for a small deployment with a persistent, writable filesystem; it is not a shared database service for horizontal scaling.

### Persistence model

The complete editor state is stored as JSON in `workspaces.state_json`. Each successful state update increments `state_version` and creates a row in `workspace_versions`. A client may send `expectedVersion`; if it is older than the current version, the API returns HTTP `409` instead of overwriting another client's changes.

On startup, `schema.sql` is executed idempotently. The server also applies the small migrations for `state_version`, `updated_at`, and `workspace_versions` that are needed by older database files.

Relative `DATABASE_PATH` values are resolved relative to the directory containing `server.js`, not relative to the shell's current directory.

## Requirements

- Node.js **22.12 or later in the 22.x line**. The repository contains `.nvmrc` with `22` and `package.json` declares `^22.12.0`.
- npm compatible with the installed Node.js release.
- A writable application or data directory.
- For production: HTTPS at the public edge, a persistent database location, and a process manager or managed Node runtime.

The native `better-sqlite3` dependency must be installed for the target operating system and CPU architecture. Do not copy `node_modules` from a different platform into a deployment.

## Configuration

Start from `.env.example` for local development:

```env
PORT=4173
SESSION_SECRET=replace-with-at-least-32-random-characters
DATABASE_PATH=./cascade.sqlite
NODE_ENV=development
```

### Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | HTTP port. Defaults to `3000` when unset. Use the port supplied by the hosting platform. |
| `SESSION_SECRET` | Production | Secret used to sign sessions. In production it must be at least 32 characters; use a unique random value. |
| `DATABASE_PATH` | No | SQLite file path. Defaults to `data/cascade.sqlite`. Relative paths are resolved from the application directory. The parent directory is created automatically. |
| `NODE_ENV` | No | Set to `production` behind HTTPS. Production enables proxy trust and secure session cookies. |

Generate a production session secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Never commit real secrets, database files, session cookies, or production logs. The ZIP contains a `.env` with placeholders only; it is ignored by Git. Configure production values in the hosting panel rather than adding credentials to the package.

### Local versus production values

Use a development port such as `4173` locally. Hostinger Web/Cloud deployments normally use `3000`, unless the platform injects a different `PORT`; always honor the value supplied by the platform. In production, use `NODE_ENV=production`, a unique secret, HTTPS, and a persistent writable database path.

## Global administrator bootstrap

Public registration always creates an ordinary account. To grant global administrator access, first create the account through the normal signup flow and verify identity through your organization’s trusted process. Then run this command directly on the server with access to the intended database:

```sh
npm run promote-admin -- admin@example.com
```

The command displays the matched account and requires typing `PROMOTE`. Restrict shell and database access to trusted operators; the command uses `DATABASE_PATH` when configured. Do not use registration email values or public profile claims as proof of identity.

## Local development

Clone or extract the project so that `package.json`, `server.js`, `schema.sql`, `index.html`, and `legacy/` are in the application root.

```bash
cd Cascade
nvm use                 # if nvm is installed; .nvmrc selects Node 22
npm ci
cp .env.example .env
```

Edit `.env` as needed. For development, start the Express API and Vite together:

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173); Vite proxies `/api` and the existing server routes to the Express port configured in `.env` (4173 in the example). For a production-like local run, execute `npm run build` and then `npm start`; Express serves the generated `dist/` app on the configured `PORT` (4173 in the example). New registrations receive ordinary user privileges. Bootstrap global administrator access only through a trusted, authenticated operator workflow; do not grant it based on public registration order or an unverified email address.

### Access the local server remotely with Localtunnel

To temporarily expose a production-like local preview, first run `npm run build` and `npm start`, then open a **second terminal** and tunnel the Express port (4173 in the example):

```bash
npx localtunnel --port 4173
```

If prompted, confirm that `npx` may download and run the `localtunnel` package. Localtunnel prints a public HTTPS URL; open that URL on the remote device. Keep the application and tunnel processes running while using the link. Stop the tunnel with `Ctrl+C`.

**Security:** this exposes your development server to the internet for as long as the tunnel is active. Use test data only, do not share the URL publicly, and stop the tunnel when finished. Do not use this as a production deployment.

`npm run dev` watches the Express process and runs Vite with hot module replacement. `npm run build` writes deployment assets to the ignored `dist/` directory; it does not change the API or database.

The default database is created automatically. To reset local data, stop the process and remove the configured SQLite file plus its WAL sidecars:

```bash
rm -f ./cascade.sqlite ./cascade.sqlite-wal ./cascade.sqlite-shm
```

If `DATABASE_PATH=./data/cascade.sqlite` is used instead, remove the corresponding files under `data/`.

## Testing and verification

Install the locked dependency tree and run the integration tests:

```bash
npm ci
npm test
```

`npm test` first builds the Vite bundle, then starts a production-mode Express server against a temporary SQLite database and verifies:

- startup, health/readiness responses, and absence of the `X-Powered-By` header;
- static application delivery without exposing private files;
- registration, login session persistence, logout, and secure cookies;
- workspace creation, permissions, invitations, and role aliases;
- optimistic version conflicts, export, history, and restore;
- malformed JSON and invalid state handling;
- startup rejection for invalid `PORT` and missing/short production `SESSION_SECRET`.

Run the dependency audit without modifying the lockfile:

```bash
npm audit --omit=dev --audit-level=moderate
```

The audited repository state passed `npm test` and reported no moderate-or-higher production dependency vulnerabilities at the time of this review. Re-run both commands after dependency changes.

Manual smoke test after deployment:

```bash
curl -fsS https://YOUR-DOMAIN/healthz
curl -fsS https://YOUR-DOMAIN/readyz
```

Expected responses:

```json
{"status":"ok"}
```

and:

```json
{"status":"ready","database":"ok"}
```

## Production deployment

A production deployment must satisfy all of the following:

1. Use Node.js 22.x and install dependencies with the lockfile (`npm ci --include=dev` while building).
2. Run `npm run build` to create `dist/`, then start Express with `npm start` (or `node server.js`).
3. Bind the process to the platform-provided `PORT`; the server listens on `0.0.0.0`.
4. Set `NODE_ENV=production` and a unique `SESSION_SECRET` of at least 32 characters.
5. Put SQLite on a persistent, writable filesystem. A deployment directory that is replaced on every release is not a safe database location.
6. Terminate HTTPS at the hosting platform or reverse proxy. Secure cookies are enabled when `NODE_ENV=production`.
7. Expose `/healthz` as the liveness check and use `/readyz` for a database-aware readiness check when supported.
8. Use one application instance for one SQLite file.
9. Back up the database consistently and verify that backups can be restored.
10. Keep the public port behind the managed proxy or reverse proxy instead of exposing the Node process directly when possible.

A frontend build is required for the React entry point. Keep build-time devDependencies installed until `npm run build` completes; after the artifact exists, deployments may prune development packages with `npm prune --omit=dev`, provided `dist/` is retained in the release.

## Hostinger Web/Cloud deployment

The repository includes [`HOSTINGER-SETUP.md`](./HOSTINGER-SETUP.md), [`hostinger.env.example`](./hostinger.env.example), and the placeholder-only `hostinger.env.example` (there is intentionally no active `.env` in the package: a production `.env` with a placeholder `SESSION_SECRET` makes Express exit at startup, which Hostinger shows as 503). The exact labels can change in the Hostinger dashboard; use the equivalent Node.js Web App settings if the UI differs.

### Recommended application settings

| Hostinger setting | Value |
| --- | --- |
| Framework/runtime preset | Express / Node.js Web App |
| Node.js version | 22.x |
| Package manager | npm |
| Root directory | The directory containing `package.json` and `server.js` directly |
| Entry file | `server.js` |
| Install/build | Include devDependencies during the build; run `npm ci --include=dev` |
| Start command | `npm start` |
| Build command | `npm run build` |
| Output directory | Empty / not applicable |
| Health check | `GET /healthz` if the dashboard offers it |
| Port | `3000`, unless Hostinger injects another `PORT` |

When uploading a ZIP, avoid the common nested-folder mistake. If the archive extracts to `Cascade-advanced-hostinger/Cascade/...`, either select that inner folder as the application root or upload its contents so the effective root directly contains `package.json`, `server.js`, `schema.sql`, `index.html`, `src/`, and `legacy/`. Build output `dist/` must also be retained in the deployed release.

### Environment variables

Set these in Hostinger's environment-variable panel. Use `hostinger.env.example` only as a template; do not include real credentials in the ZIP or commit them. Production startup rejects short secrets and known placeholders.

```env
PORT=3000
SESSION_SECRET=GENERATE_A_UNIQUE_RANDOM_SECRET
DATABASE_PATH=./data/cascade.sqlite
NODE_ENV=production
```

If Hostinger provides a documented persistent storage path, prefer its absolute path for `DATABASE_PATH`. The relative `./data/cascade.sqlite` value is acceptable only when the application directory is known to be durable and writable across redeployments. A successful process start does not prove that the database will survive a future deployment.

### Deployment checklist

1. Create or select a Hostinger Node.js Web App.
2. Connect the repository or upload the project with the correct effective root.
3. Select Node.js 22.x and npm.
4. Ensure build dependencies are installed, run `npm run build`, and configure `npm start` as the start command.
5. Set the four environment variables, replacing every placeholder and generating a unique production secret.
6. Configure a persistent writable database path.
7. Deploy and inspect build and runtime logs.
8. Confirm the runtime log contains a message similar to `CASCADE is listening on 0.0.0.0:3000` or the injected port.
9. Open `https://YOUR-DOMAIN/healthz` and `/readyz`.
10. Register the intended first administrator and verify that a workspace can be created and saved.
11. Take a tested backup before the first production data migration or upgrade.

### Common Hostinger failures

| Symptom | Likely cause | Action |
| --- | --- | --- |
| Build fails while installing `better-sqlite3` | Wrong Node version, incompatible native build, or copied `node_modules` | Select Node 22.x, install on the target platform, and do not upload local `node_modules` |
| `SESSION_SECRET must contain at least 32 characters` | Missing or short production secret | Set a unique secret in the panel and redeploy |
| `PORT must be an integer` | Invalid manually configured port | Use the numeric port supplied by Hostinger, normally `3000` |
| `SQLITE_CANTOPEN`, `EACCES`, or `permission denied` | Database parent directory is missing or not writable | Use a writable persistent path; the app creates the parent directory when permitted |
| Process starts but returns 503 | Wrong root, missing `package.json`, or wrong start command | Verify the effective root and set the start command to `npm start` |
| Data disappears after redeploy | SQLite file is in an ephemeral release directory | Move `DATABASE_PATH` to persistent storage and restore a backup if necessary |
| `/readyz` fails while `/healthz` works | SQLite integrity or filesystem problem | Inspect runtime logs, filesystem permissions, and database storage |

## Generic Linux deployment

For a VPS or a Linux server with a reverse proxy:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates build-essential
# Install Node.js 22.x using your organization’s approved method.
git clone YOUR-REPOSITORY-URL /srv/cascade
cd /srv/cascade
npm ci --include=dev
npm run build
npm prune --omit=dev
mkdir -p /srv/cascade-data
```

Create an environment file outside version control, for example `/etc/cascade/cascade.env`:

```env
NODE_ENV=production
PORT=3000
SESSION_SECRET=GENERATE_A_UNIQUE_RANDOM_SECRET
DATABASE_PATH=/srv/cascade-data/cascade.sqlite
```

Run the service with a process manager such as systemd or PM2. A minimal systemd unit is:

```ini
[Unit]
Description=CASCADE Node.js application
After=network.target

[Service]
Type=simple
WorkingDirectory=/srv/cascade
EnvironmentFile=/etc/cascade/cascade.env
ExecStart=/usr/bin/node /srv/cascade/server.js
Restart=always
RestartSec=5
User=cascade
Group=cascade

[Install]
WantedBy=multi-user.target
```

Adjust the Node binary path, service user, and directories for the server. Then enable it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cascade
sudo systemctl status cascade
curl -fsS http://127.0.0.1:3000/healthz
```

Put Nginx, Caddy, or another trusted reverse proxy in front of the process and configure TLS. Forward the original HTTPS scheme so secure cookies and proxy behavior remain correct. Do not expose the internal Node port unnecessarily.

## Containers and process managers

The repository includes a `Procfile` containing `web: npm start` for platforms that recognize Procfiles. It does not include a Dockerfile because the target deployment is a managed Node.js application, but the runtime contract for a container is:

```text
Build:   npm ci --include=dev && npm run build && npm prune --omit=dev
Start:   npm start
Port:    $PORT
Volume:  persistent storage mounted for DATABASE_PATH
```

The container must mount a persistent volume for the SQLite database and must run only one replica per database file. Container replacement without a mounted volume destroys local database data.

## Database, backups, and upgrades

### Backup guidance

The SQLite database uses WAL mode. Do not rely on copying only the main `.sqlite` file while the server is active; recent committed data may be in the `-wal` file. Use a SQLite-consistent backup method, stop the application before copying the database and sidecars, or use the SQLite backup API through an operational backup tool.

At minimum, a backup procedure should:

1. Record the application version and database path.
2. Create a consistent SQLite backup.
3. Store the backup outside the deployment directory.
4. Restrict backup permissions because it contains password hashes, sessions, workspace data, and invitation tokens.
5. Test restoration on a separate instance.

Before an upgrade, take a backup and verify that the target filesystem is writable. Startup migrations are intended to be idempotent, but a backup is still required before changing production data.

### Restore outline

Stop the application, replace the database using a verified backup, ensure ownership and permissions are correct, and start the same or a compatible application version. Run both `/healthz` and `/readyz`, then verify login and a representative workspace before reopening traffic.

### Scaling boundary

The current design must not be horizontally scaled against one SQLite file. For multiple application replicas, high write concurrency, or high availability, migrate persistence and sessions to a shared database/service such as PostgreSQL or MariaDB and introduce a distributed session store. That migration requires an explicit adapter and data migration; it is not a configuration-only change.

## HTTP API

All API responses are JSON unless noted otherwise. Protected routes require the session cookie established by registration or login.

### Health and authentication

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/healthz` | Liveness check; executes a simple database query |
| `GET` | `/readyz` | Readiness check; runs SQLite integrity validation |
| `POST` | `/api/auth/register` | Create an account and personal workspace |
| `POST` | `/api/auth/login` | Authenticate and regenerate the session |
| `POST` | `/api/auth/logout` | Destroy the current session |
| `POST` | `/api/auth/change-password` | Verify current password, update bcrypt hash, and revoke other client sessions |
| `GET` | `/api/me` | Return the authenticated user |

### Workspaces and versions

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/workspaces` | List accessible workspaces |
| `POST` | `/api/workspaces` | Create a workspace (name: 1–80 characters) |
| `PATCH` | `/api/workspaces/:id` | Rename a workspace; management permission required |
| `POST` | `/api/workspaces/:id/duplicate` | Create a private copy of saved state; management permission required |
| `DELETE` | `/api/workspaces/:id` | Delete a workspace and cascaded memberships, invitations, and snapshots; management permission required |
| `GET` | `/api/workspaces/:id/state` | Read current workspace state and version metadata |
| `PUT` | `/api/workspaces/:id/state` | Replace state; requires `expectedVersion` or `If-Match` and returns `409` for stale versions |
| `GET` | `/api/workspaces/:id/export` | Export a versioned workspace envelope |
| `GET` | `/api/workspaces/:id/versions` | List up to 50 recent snapshots |
| `GET` | `/api/workspaces/:id/versions/:version` | Read an authorized snapshot for preview |
| `POST` | `/api/workspaces/:id/versions/:version/restore` | Restore a snapshot as a new version; requires `expectedVersion` |

A successful state save returns the new version. A stale save returns HTTP `409` with the current version. The server limits the serialized workspace state to 2,000,000 UTF-8 bytes.

### Members and invitations

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/workspaces/:id/members` | List members; management permission required |
| `POST` | `/api/workspaces/:id/members` | Add or update a member by email |
| `POST` | `/api/workspaces/:id/invites` | Create a seven-day invitation token |
| `GET` | `/api/workspaces/:id/invites` | List active invitations; management permission required |
| `DELETE` | `/api/workspaces/:id/invites/:inviteId` | Revoke an unused invitation; management permission required |
| `GET` | `/api/invites/:token` | Inspect an invitation without authenticating |
| `POST` | `/api/invites/:token/accept` | Accept an invitation as the authenticated user |
| `PATCH` | `/api/workspaces/:id/members/:userId` | Change a member role |
| `DELETE` | `/api/workspaces/:id/members/:userId` | Remove a member |

Invitation tokens are random 32-byte values encoded with base64url, expire after seven days, and are single-use.

### Global administration

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/api/admin/users` | List users; global administrators only |
| `PATCH` | `/api/admin/users/:id` | Change a user's global role |
| `GET` | `/api/admin/workspaces` | List all workspaces |

## Roles and permissions

| Role | Read workspace | Edit content | Manage members/invites | Global administration |
| --- | ---: | ---: | ---: | ---: |
| Global `admin` | All workspaces | All workspaces | All workspaces | Yes |
| Workspace `owner` | Yes | Yes | Yes | No |
| Workspace `admin` | Yes | Yes | Yes | No |
| Workspace `member` | Yes | Yes | No | No |
| Workspace `viewer` | Yes | No | No | No |

The backend, not the browser, is the authority for these permissions. The owner cannot be downgraded or removed by the member-management routes. A global administrator cannot remove their own global administrator role through the administrative endpoint.

## Security and audit findings

### Controls verified in the code

- Passwords are hashed with bcrypt using cost factor 12.
- Session identifiers are regenerated after registration and login.
- By default, the client cookie is a browser-session cookie; opting into “Keep me signed in” sets a persistent client session for up to 30 days. The choice does not store a password in CASCADE; the browser password manager remains under user control.
- Authenticated users can change their password after verifying the current password. The server hashes the replacement with bcrypt, revokes the user's other client sessions, and reissues the current session.
- Session cookies are HTTP-only, `SameSite=Lax`, and `Secure` in production.
- Sessions are stored in SQLite rather than Express's in-memory default store.
- Production startup rejects missing or short `SESSION_SECRET` values.
- Parameterized SQLite statements are used for application queries.
- SQLite foreign keys and WAL mode are enabled.
- API and non-API errors are separated without returning stack traces to clients.
- Security headers include `X-Content-Type-Options`, `X-Frame-Options`, and a strict referrer policy.
- Private source, schema, environment, and database files are not exposed by the static routes.
- Authorization is checked server-side for workspace reads, writes, membership operations, invitations, and global administration.
- State size and basic state shape are validated before persistence.
- Every state write requires an expected version; stale writes and restores return a conflict instead of silently overwriting newer content.

### Findings and production risks

The following are limitations of the current implementation, not claims that the application has enterprise-grade hardening:

- There is no login or registration rate limiting. Put a WAF, reverse-proxy rate limit, or equivalent control in front of public authentication endpoints.
- There is no password reset/recovery or email verification flow; the implemented password change requires an authenticated session and the current password.
- There is no dedicated audit log for administrative and membership changes.
- The application relies on same-origin deployment and `SameSite=Lax`; do not expose the API to a separate cross-origin frontend without adding an intentional CSRF and CORS design.
- SQLite contains sensitive data, including password hashes, sessions, workspace content, and invitation tokens. Protect the file and backups accordingly.
- The browser sends complete workspace JSON on save. Large or highly concurrent workspaces will eventually require a more granular data model and shared database. A conflict flow preserves a local draft and lets the user download it or explicitly load the latest saved workspace; changes are not merged automatically.
- There is no WebSocket or real-time collaboration layer. Concurrent clients receive a `409` and must explicitly resolve it; local drafts are preserved but are not merged automatically.
- Global administrator provisioning is intentionally out of band; public registration never assigns global administrator privileges.
- The repository is licensed under the MIT License; see [`LICENSE`](./LICENSE).

These findings should be addressed before exposing the application to an untrusted, high-volume public audience.

## Recent interface, plans, and licensing changes

- The canvas zoom now resets to **100% on each page load**, changes in 10-percentage-point steps from the zoom buttons/wheel, and accepts a manually entered percentage (1–200%) after Fit. Zoom is intentionally not restored from a prior local value.
- Horizontal tree layout vertically centers each source box against its direct descendants and draws connector endpoints at card centers; tree IDs and saved state formats are unchanged.
- The Enterprise catalog entry represents unlimited organization workspaces, projects per workspace, and collaborators using JSON `null` limits. An additive, one-time migration updates an existing Enterprise catalog row; it does not touch workspace/user content or repeat on every boot. Superadmin plan updates cannot assign a finite value to those three Enterprise limits. Team creation and team membership have no separate quota in the current model. Free-tier limits remain configurable and are not silently removed. Existing records and workspaces above any subsequently reduced cap remain readable; limits govern growth, not deletion or access to existing data.
- The “Institutional portal” shortcut was removed from the client menu. The existing `/organization` and `/superadmin` routes and authorization boundaries remain intact.
- MIT licensing is in [`LICENSE`](./LICENSE).

## Node.js hosting and scalability boundary

The current product runs as one Node.js 22 / Express process backed by a local SQLite database in WAL mode. This is appropriate for a single application instance with a persistent writable volume; it is **not** safe to start multiple replicas against the same SQLite file or to treat process clustering as horizontal scale. SQLite WAL, session persistence and write contention remain shared single-host bottlenecks, while MFA throttling is currently in process memory.

For multi-instance or higher-concurrency deployments, the required architectural work is a planned migration to a shared relational database (PostgreSQL or MariaDB/MySQL), a distributed session store, and shared rate-limit state, followed by concurrency, backup/restore, migration, and load testing. A reverse proxy/load balancer, readiness checks, persistent storage and graceful shutdown are operational prerequisites, not proof of scale. The repository's synthetic browser measurements are documented in `DEVELOPMENT_STATUS.md`; they are single-pass UI-render timings, not Node throughput or concurrent-user capacity tests. Do not advertise tested multi-replica or production-scale capacity based on them.

## Operations and troubleshooting

Useful commands:

```bash
# Start
npm start

# Development watcher
npm run dev

# Tests
npm test

# Dependency audit
npm audit --omit=dev --audit-level=moderate

# Generate a session secret
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

When diagnosing a failed deployment, check in this order:

1. Confirm the effective root contains `package.json`, `server.js`, `schema.sql`, and `index.html`.
2. Confirm Node.js is 22.x and dependencies were installed on the target platform.
3. Confirm `npm start` is the actual process command.
4. Read the first startup error in runtime logs.
5. Confirm `PORT` is numeric and matches the platform contract.
6. Confirm `NODE_ENV=production` has a valid `SESSION_SECRET`.
7. Confirm the parent directory of `DATABASE_PATH` exists or can be created and is writable.
8. Check `/healthz`, then `/readyz`.
9. Inspect disk space and ownership of the database directory.
10. Restore from a known-good backup if the database integrity check fails.

## Project structure

```text
Cascade/
├── index.html              Vite entry and existing browser application shell
├── legacy/index.html       Previous complete UI, rollback/fallback route
├── src/main.jsx            React layout and canvas-zoom controls
├── src/migration.css       React migration styles
├── vite.config.mjs         Vite build and same-origin development proxy
├── dist/                   Generated production frontend (not committed)
├── logo.png                CASCADE brand mark (512×512)
├── favicon.png             Browser favicon (32×32)
├── favicon.ico             Browser favicon (16×16 and 32×32)
├── server.js               Express server, REST API, sessions, and migrations
├── schema.sql              Idempotent SQLite schema
├── package.json            Scripts, runtime declaration, and dependencies
├── package-lock.json       Locked dependency tree
├── tests/tree-performance-qa.py Browser UI/performance smoke harness (temporary DB)
├── .nvmrc                  Node.js major version selector (`22`)
├── .env.example            Local configuration template
├── hostinger.env.example   Hostinger production template
├── HOSTINGER-SETUP.md      Hostinger-specific setup notes
├── ARCHITECTURE.md         Architecture notes and scale boundary
├── Procfile                `web: npm start` for Procfile-aware platforms
├── .gitignore              Secret, database, log, and dependency exclusions
├── LICENSE                 MIT license
├── tests/
│   └── server.test.js      Startup and end-to-end API tests
└── README.md               Project and deployment documentation
```

## Known limitations

Not implemented in this version:

- Real-time collaboration or WebSockets.
- Multi-replica/shared-database deployment.
- File uploads and external asset storage.
- Per-element version history.
- Password recovery and email verification.
- Dedicated administrative audit events.
- Native mobile applications.
- A production-grade public authentication abuse-prevention layer.

The application is ready for a controlled single-instance deployment when the database filesystem is persistent, the process is protected by HTTPS, secrets are configured outside the repository, and backups are operated and tested.
