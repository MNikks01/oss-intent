CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One API key is one team. A source is one public GitHub repository or one npm package.
-- cursor: for GitHub, the newest star, fork and issue read so far.
CREATE TABLE sources (
  id              bigserial PRIMARY KEY,
  api_key_id      bigint NOT NULL REFERENCES api_keys(id),
  kind            text NOT NULL CHECK (kind IN ('github', 'npm')),
  name            text NOT NULL,
  -- stopped: it no longer exists or is no longer public, so it is not read until someone asks for a sync.
  status          text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'retrying', 'stopped')),
  note            text,
  attempts        int NOT NULL DEFAULT 0,
  stars           int,
  cursor          jsonb NOT NULL DEFAULT '{}',
  sync_after      timestamptz NOT NULL DEFAULT now(),
  last_synced_at  timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, kind, name)
);
CREATE INDEX sources_due_idx ON sources (sync_after) WHERE status <> 'stopped';

-- npm publishes totals only: there is no telling who downloaded a package.
CREATE TABLE downloads (
  source_id  bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  day        date NOT NULL,
  count      bigint NOT NULL,
  PRIMARY KEY (source_id, day)
);

-- A company, as the people who work there name it. handle: its GitHub organisation, looked up for the public details.
CREATE TABLE accounts (
  id           bigserial PRIMARY KEY,
  api_key_id   bigint NOT NULL REFERENCES api_keys(id),
  key          text NOT NULL,
  name         text NOT NULL,
  handle       text,
  website      text,
  location     text,
  description  text,
  verified     boolean NOT NULL DEFAULT false,
  enriched_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, key)
);
CREATE INDEX accounts_handle_idx ON accounts (api_key_id, lower(handle)) WHERE handle IS NOT NULL;
CREATE INDEX accounts_enrich_idx ON accounts (api_key_id, enriched_at NULLS FIRST) WHERE handle IS NOT NULL;

-- Only people whose public profile names a company are stored, with what it says.
CREATE TABLE people (
  id             bigserial PRIMARY KEY,
  api_key_id     bigint NOT NULL REFERENCES api_keys(id),
  account_id     bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  github_id      bigint NOT NULL,
  login          text NOT NULL,
  evidence_kind  text NOT NULL CHECK (evidence_kind IN ('handle', 'name', 'domain', 'org')),
  evidence       text NOT NULL,
  UNIQUE (api_key_id, github_id)
);
CREATE INDEX people_account_idx ON people (account_id);
CREATE INDEX people_login_idx ON people (api_key_id, lower(login));

-- event_key is a salted hash, so an event by someone who is not stored can be counted once without naming them.
CREATE TABLE events (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  source_id   bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  account_id  bigint REFERENCES accounts(id) ON DELETE SET NULL,
  person_id   bigint REFERENCES people(id) ON DELETE SET NULL,
  kind        text NOT NULL CHECK (kind IN ('star', 'fork', 'issue')),
  event_key   char(64) NOT NULL,
  at          timestamptz NOT NULL,
  UNIQUE (source_id, event_key)
);
CREATE INDEX events_team_idx ON events (api_key_id, at);
CREATE INDEX events_attributed_idx ON events (api_key_id, at) INCLUDE (account_id, person_id, kind) WHERE account_id IS NOT NULL;
CREATE INDEX events_account_idx ON events (account_id, at DESC) WHERE account_id IS NOT NULL;
CREATE INDEX events_person_idx ON events (person_id) WHERE person_id IS NOT NULL;

-- Issues opened by people at a known company. The text is kept only until the issue is labelled.
CREATE TABLE issues (
  event_id        bigint PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  number          int NOT NULL,
  title           text NOT NULL,
  url             text NOT NULL,
  body            text,
  intent          text CHECK (intent IN ('evaluating', 'enterprise', 'production', 'migration', 'other')),
  summary         text,
  quote           text,
  made_by         text CHECK (made_by IN ('claude', 'rules')),
  -- When to label it; while it is being labelled, when to give up on that worker.
  label_after     timestamptz,
  label_attempts  int NOT NULL DEFAULT 0
);
CREATE INDEX issues_due_idx ON issues (label_after) WHERE label_after IS NOT NULL;

-- People who asked to be left out, as salted hashes of their GitHub id and login.
CREATE TABLE removals (
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  hash        char(64) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, hash)
);
