CREATE SCHEMA IF NOT EXISTS canvas;
CREATE TABLE IF NOT EXISTS canvas.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL,
    password_hash text,
    admin boolean NOT NULL DEFAULT false,
    status text NOT NULL CHECK (status IN ('pending', 'active', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_login timestamptz,
    CHECK ((status = 'pending') = (password_hash IS NULL)),
    CHECK (NOT admin OR status <> 'pending')
);
CREATE UNIQUE INDEX IF NOT EXISTS users_name ON canvas.users (lower(username));
CREATE TABLE IF NOT EXISTS canvas.invitations (
    digest text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES canvas.users,
    purpose text NOT NULL CHECK (purpose IN ('invite', 'reset')),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    used_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS current_link ON canvas.invitations (user_id)
    WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS canvas.sessions (
    digest text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES canvas.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_owner ON canvas.sessions(user_id, expires_at);
CREATE TABLE IF NOT EXISTS canvas.audit_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id uuid REFERENCES canvas.users,
    action text NOT NULL,
    subject_id uuid REFERENCES canvas.users,
    request_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
