-- ABU-SSO schemas and tables (see TRD section 8). Credentials and MFA secrets live in Keycloak, not here.
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS wallet;
CREATE SCHEMA IF NOT EXISTS access;
CREATE SCHEMA IF NOT EXISTS audit;

-- Core (user profile)
CREATE TABLE core.users (
  user_id         UUID PRIMARY KEY,
  registration_no TEXT UNIQUE,
  full_name       TEXT NOT NULL,
  email           TEXT UNIQUE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE core.roles (
  role_id SERIAL PRIMARY KEY,
  name    TEXT UNIQUE NOT NULL
);
CREATE TABLE core.user_roles (
  user_id UUID REFERENCES core.users(user_id),
  role_id INT  REFERENCES core.roles(role_id),
  PRIMARY KEY (user_id, role_id)
);
INSERT INTO core.roles (name) VALUES ('student'), ('staff'), ('admin');

-- Wallet (user_id is a plain value: no cross-schema foreign keys)
CREATE TABLE wallet.service_providers (
  provider_id UUID PRIMARY KEY,
  name        TEXT NOT NULL
);
CREATE TABLE wallet.wallets (
  wallet_id UUID PRIMARY KEY,
  user_id   UUID UNIQUE NOT NULL,
  balance   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  status    TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended'))
);
CREATE TABLE wallet.wallet_transactions (
  txn_id          UUID PRIMARY KEY,
  wallet_id       UUID NOT NULL REFERENCES wallet.wallets(wallet_id),
  provider_id     UUID REFERENCES wallet.service_providers(provider_id),
  type            TEXT NOT NULL CHECK (type IN ('topup','payment')),
  amount          NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  idempotency_key TEXT UNIQUE NOT NULL,
  status          TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Access (QR)
CREATE TABLE access.qr_credentials (
  credential_id UUID PRIMARY KEY,
  user_id       UUID NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','suspended')),
  issued_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at    TIMESTAMPTZ
);
CREATE TABLE access.access_locations (
  location_id SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('hostel','library'))
);
CREATE TABLE access.entitlements (
  user_id     UUID NOT NULL,
  location_id INT  NOT NULL REFERENCES access.access_locations(location_id),
  valid_until DATE,
  PRIMARY KEY (user_id, location_id)
);
CREATE TABLE access.access_events (
  event_id      UUID PRIMARY KEY,
  credential_id UUID REFERENCES access.qr_credentials(credential_id),
  location_id   INT  REFERENCES access.access_locations(location_id),
  result        TEXT NOT NULL CHECK (result IN ('granted','denied')),
  reason        TEXT,
  scanned_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Audit (append-only by convention: services get INSERT/SELECT only)
CREATE TABLE audit.audit_log (
  log_id         UUID PRIMARY KEY,
  user_id        UUID,
  event_type     TEXT NOT NULL,
  details        JSONB,
  source_service TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
