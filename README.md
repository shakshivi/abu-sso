# ABU-SSO: Unified Single Sign-On and Digital Campus Wallet (COEN838)

Project skeleton for Day 2/3. Architecture and data model are in the Technical Requirements and Design Document (TRD).

## What is here

| Path | Purpose |
|---|---|
| `docker-compose.yml` | Dev infrastructure: PostgreSQL, Keycloak (identity provider), RabbitMQ |
| `keycloak/abu-sso-realm.json` | Realm with roles (student, staff, admin), a `mock-portal` client (PKCE), 5-failure lockout, and 3 sample users |
| `db/init.sql` | Schemas and tables from the TRD ERD (core, wallet, access, audit) |
| `libs/auth` | Shared token validation (`authenticate`) and role check (`requireRole`) |
| `services/wallet`, `access`, `audit` | Express service skeletons with `/health`, a protected route, helmet and rate limiting |
| `.github/workflows/ci.yml` | CI: install, test, dependency audit |

The API gateway and the web front end are not yet created (later days).

## Prerequisites

Node.js 20 or newer, npm, Docker with Docker Compose.

## Run it

1. `cp .env.example .env`
2. `npm install`
3. `docker compose up -d`  (first Keycloak start takes about a minute)
4. Keycloak admin console: http://localhost:8080 (admin / admin, development only)
5. In three terminals: `npm run dev:wallet`, `npm run dev:access`, `npm run dev:audit`
6. `npm test` runs all unit and integration tests with coverage

## Try the login (development shortcut)

The `mock-portal` client allows the direct password grant so you can test from the command line. Production flow uses the authorization code flow with PKCE.

```bash
TOKEN=$(curl -s -X POST http://localhost:8080/realms/abu-sso/protocol/openid-connect/token \
  -d grant_type=password -d client_id=mock-portal \
  -d username=student1 -d password='ChangeMe123!' | python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")

curl -H "Authorization: Bearer $TOKEN" http://localhost:3001/wallet/me        # 200
curl -H "Authorization: Bearer $TOKEN" http://localhost:3003/audit/logs       # 403 (student is not admin)
curl http://localhost:3001/wallet/me                                          # 401 (no token)
```

`staff1` and `admin1` must set up an authenticator app (TOTP) at first browser login, which is the FR-04 behaviour. For this reason they cannot use the direct password grant until MFA is set up.

## Day 3: Browser login (mock portal and mock LMS)

Two small web apps log users in through Keycloak using the authorization code flow with PKCE (UC-01).

| App | URL | Keycloak client | Restricted page |
|---|---|---|---|
| Student portal (mock) | http://localhost:4000 | `mock-portal` | `/admin` (admin only) |
| Moodle LMS (mock) | http://localhost:4001 | `mock-lms` | `/gradebook` (staff, admin) |

1. Re-import the realm so the new `mock-lms` client exists:
   `docker compose up -d --force-recreate keycloak` (wait about a minute)
2. `npm install`
3. Two terminals: `npm run dev:portal` and `npm run dev:lms`
4. Open http://localhost:4000, click **Sign in with ABU-SSO**, log in as `student1` / `ChangeMe123!`
5. Check: the home page shows your name and role; `/admin` gives 403 for a student
6. Click **Open Moodle LMS**: you are signed in without typing a password again (single sign-on)
7. `staff1` / `admin1`: at first login Keycloak asks you to set up an authenticator app (TOTP). Later logins ask for the 6-digit code (FR-04).
8. **Sign out** ends the Keycloak session and the app's own session.

Known limitation: signing out of one app ends the Keycloak session, but the other app keeps its own local session until it expires (30 minutes). Back-channel logout would fix this and is listed as future work.

Tests: `npm test` (OIDC client, session handling, role checks, XSS escaping, logout).

## Day 4: Wallet service (UC-02)

Balance, simulated top-up, payment and history, stored in PostgreSQL (schema `wallet`).

One-time database setup (the test database is wiped and rebuilt on every `npm test`, so it must be separate):

```bash
docker compose exec postgres psql -U abusso -d abusso -c "CREATE DATABASE abusso_test"
docker compose exec -T postgres psql -U abusso -d abusso < db/migrations/002_wallet_outbox.sql
docker compose exec -T postgres psql -U abusso -d abusso < db/seed.sql
```

Run it: `npm run dev:wallet`. Endpoints (student or staff token required; administrators get 403):

| Method and path | Purpose |
|---|---|
| GET `/wallet/balance` | Current balance and status |
| GET `/wallet/providers` | Campus services you can pay |
| GET `/wallet/transactions?limit=20&offset=0` | Your history, newest first |
| POST `/wallet/topups` | Body `{"amount":"2000"}`, header `Idempotency-Key` |
| POST `/wallet/payments` | Body `{"providerId":"...","amount":"150.50"}`, header `Idempotency-Key` |

Try it (get `$TOKEN` as in the login section, as `student1`):

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:3001/wallet/balance
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -H "Idempotency-Key: topup-demo-0001" -d '{"amount":"2000"}' http://localhost:3001/wallet/topups
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -H "Idempotency-Key: pay-demo-0001" -d '{"providerId":"11111111-1111-4111-8111-111111111111","amount":"150.50"}' http://localhost:3001/wallet/payments
```

Repeat the same top-up command: you get 200 and the same transaction instead of a second credit (idempotency).

Design notes: amounts are decimal strings and arithmetic happens in the database (no floating point); a payment is one atomic statement that cannot take the balance below zero even with simultaneous requests; every change also writes an audit event to `wallet.outbox` in the same transaction (the relay to the message queue is a later step).

Not in the prototype: PIN or MFA step-up for large payments, and a ledger balance for service providers (payments are recorded against the provider only). State both in your report's assumptions.

## Day 4 (part 2): QR access service (UC-03)

Signed 60-second QR identities, gate verification, and revocation (FR-09, FR-10, FR-11).

Update steps (once):

```bash
docker compose exec -T postgres psql -U abusso -d abusso < db/migrations/003_access.sql
docker compose exec -T postgres psql -U abusso -d abusso < db/seed.sql
docker compose up -d --force-recreate keycloak     # loads the new "verifier" role and the gate1 sample user
```

Run it: `npm run dev:access` (port 3002).

| Method and path | Who | Purpose |
|---|---|---|
| POST `/access/qr-token` | student, staff | Signed QR token (valid 60 s) and the QR image as SVG |
| POST `/access/verify` | verifier (gate1) | Body `{"token":"...","locationId":1}`. Returns granted or denied, and records the scan |
| GET `/access/locations` | any signed-in user | Hostels and library gates |
| POST `/access/entitlements` | admin | Body `{"userId":"...","locationId":1,"validUntil":"2027-06-30"}` |
| POST `/access/credentials/:userId/revoke` | admin | Revoke a digital ID immediately |
| GET `/access/events` | admin | Recent scans, granted and denied |

How a token is checked: Ed25519 signature, then expiry, then the credential's status (revoked or suspended is denied), then the student's entitlement for that gate, then single use. A token can be used only once, so a screenshot cannot be replayed. Denied scans are recorded too, and a denial never reveals the student's name.

Quick demo with curl (admin actions are covered by the automated tests; here the entitlement is added with SQL because `admin1` needs an authenticator app):

```bash
TOKURL=http://localhost:8080/realms/abu-sso/protocol/openid-connect/token
S=$(curl -s -X POST $TOKURL -d grant_type=password -d client_id=mock-portal -d username=student1 -d password='ChangeMe123!' | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
G=$(curl -s -X POST $TOKURL -d grant_type=password -d client_id=mock-portal -d username=gate1 -d password='ChangeMe123!' | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
SID=$(curl -s -H "Authorization: Bearer $S" http://localhost:3002/access/me | sed -E 's/.*"id":"([^"]+)".*/\1/')
curl -s -H "Authorization: Bearer $S" http://localhost:3002/access/locations      # note the Hostel A location_id
docker compose exec postgres psql -U abusso -d abusso -c "INSERT INTO access.entitlements (user_id, location_id) SELECT '$SID', location_id FROM access.access_locations WHERE name='Hostel A' ON CONFLICT DO NOTHING"
QR=$(curl -s -X POST -H "Authorization: Bearer $S" http://localhost:3002/access/qr-token | sed -E 's/.*"token":"([^"]+)".*/\1/')
curl -s -X POST -H "Authorization: Bearer $G" -H "Content-Type: application/json" -d "{\"token\":\"$QR\",\"locationId\":1}" http://localhost:3002/access/verify   # granted
curl -s -X POST -H "Authorization: Bearer $G" -H "Content-Type: application/json" -d "{\"token\":\"$QR\",\"locationId\":1}" http://localhost:3002/access/verify   # denied: token_already_used
```

Replace `"locationId":1` with the Hostel A id if it differs. Run the commands soon after getting `$S` and `$G`, because tokens last 5 minutes and the QR token only 60 seconds.

Signing keys: set `QR_PRIVATE_KEY_PEM` and `QR_PUBLIC_KEY_PEM` for a stable key pair. Without them the service creates a temporary pair at startup (fine for development; QR codes issued before a restart stop working).

Not in the prototype: a student photo on the gate screen (the name is shown), and offline gate verification with a cached revocation list (design only).

## Day 5: Demo apps, audit pipeline, and running everything

### Start everything

```bash
docker compose up -d      # Postgres, Keycloak, RabbitMQ (wait about a minute for Keycloak)
npm install
npm run dev:all           # wallet, access, audit, portal, LMS and gate in one terminal
```

`npm run dev:all` shows each app's output in its own colour and stops them all together with Ctrl+C.

| App | URL | Sign in as | What it is |
|---|---|---|---|
| Student portal | http://localhost:4000 | student1, staff1, admin1 | Wallet, digital ID, admin console |
| Moodle LMS (mock) | http://localhost:4001 | any | Second app for single sign-on |
| Gate scanner (mock) | http://localhost:4002 | gate1 | Checks QR codes |
| Wallet / access / audit APIs | 3001 / 3002 / 3003 | tokens | The services behind the pages |

### One-time update steps

```bash
docker compose exec -T postgres psql -U abusso -d abusso < db/migrations/004_audit_append_only.sql
docker compose up -d --force-recreate keycloak     # adds the mock-gate client
```

### Demo walkthrough (about 5 minutes)

Use a normal window for one user and a private window for another, because Keycloak keeps one sign-in per browser.

1. **Student:** open http://localhost:4000, sign in as `student1` / `ChangeMe123!`, open **My digital ID**. Copy the **user id** shown there.
2. **Administrator** (private window): sign in as `admin1` (first time: set up an authenticator app), open **Admin console**, paste the user id, choose **Hostel A**, click **Grant access**.
3. **Student:** the QR code refreshes itself every minute. Copy the **QR text** under it.
4. **Gate** (third window or browser): open http://localhost:4002, sign in as `gate1`, choose **Hostel A**, paste the text, click **Check**: a green **ACCESS GRANTED** appears.
5. Paste the same text again: red **ACCESS DENIED** (already used).
6. **Admin console** now lists both scans and the audit events (QR issued, access granted, access denied).
7. **Wallet:** as the student, top up and pay a service. Reloading and resubmitting the form does not charge twice.
8. In the admin console, revoke the student's digital ID. The student's page now says the ID was revoked.

### How the audit trail works

Each service writes its audit events into its own outbox table in the same database transaction as the change. A small relay forwards them to RabbitMQ, and the audit service stores them in `audit.audit_log` (keyed by event id, so duplicates are harmless). If RabbitMQ or the audit service is down, events wait in the outbox and are delivered later. The audit log cannot be updated, deleted or truncated through SQL (database triggers).

### Security of the demo pages

The portal keeps your tokens in its server-side session and calls the APIs for you (backend-for-frontend), so tokens never reach the browser. Every form and fetch carries a CSRF token, scripts are served only from the site itself, and each form has a one-time idempotency key.

Tests: `npm test` runs everything (RabbitMQ tests run automatically when RabbitMQ is reachable). `npm run lint` runs the static security scan.

## Development-only settings (change before any real use)

Default passwords (`admin/admin`, `ChangeMe123!`), the direct password grant, and Keycloak `start-dev` mode.

## Status

Tested here: the Node code (19 tests passing). Not tested here: Docker Compose, Keycloak realm import and the database script, because Docker was not available in this environment. Run the steps above and fix anything that differs.
