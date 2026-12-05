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

## Development-only settings (change before any real use)

Default passwords (`admin/admin`, `ChangeMe123!`), the direct password grant, and Keycloak `start-dev` mode.

## Status

Tested here: the Node code (19 tests passing). Not tested here: Docker Compose, Keycloak realm import and the database script, because Docker was not available in this environment. Run the steps above and fix anything that differs.
