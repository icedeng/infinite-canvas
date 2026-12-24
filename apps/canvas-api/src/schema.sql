CREATE SCHEMA IF NOT EXISTS canvas;
CREATE TABLE IF NOT EXISTS canvas.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL,
    password_hash text,
    admin boolean NOT NULL DEFAULT false,
    status text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_login timestamptz,
    CHECK ((status = 'pending') = (password_hash IS NULL)),
    CHECK (NOT admin OR status <> 'pending')
);
CREATE UNIQUE INDEX IF NOT EXISTS users_name ON canvas.users (lower(username));
ALTER TABLE canvas.users ADD COLUMN IF NOT EXISTS duty text NOT NULL DEFAULT 'member'
    CHECK (duty IN ('member','ops','reviewer') AND (NOT admin OR duty='member'));
ALTER TABLE canvas.users ADD COLUMN IF NOT EXISTS duty_version uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE canvas.users DROP CONSTRAINT IF EXISTS users_status_check,
    ADD CONSTRAINT users_status_check CHECK (status IN ('pending','active','disabled') OR
        (status IN ('reviewing','rejected') AND NOT admin AND duty='member'));
CREATE TABLE IF NOT EXISTS canvas.registration_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    digest text NOT NULL UNIQUE,
    hint text NOT NULL,
    max_uses bigint NOT NULL CHECK (max_uses > 0),
    used bigint NOT NULL DEFAULT 0 CHECK (used BETWEEN 0 AND max_uses),
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);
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
CREATE TABLE IF NOT EXISTS canvas.security_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version integer NOT NULL DEFAULT 1,
    settings jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO canvas.security_policy DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS canvas.login_attempts (
    identity text PRIMARY KEY,
    attempts integer NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS login_expiry ON canvas.login_attempts(expires_at);
CREATE TABLE IF NOT EXISTS canvas.registration_attempts (
    identity text PRIMARY KEY,
    attempts bigint NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS registration_expiry ON canvas.registration_attempts(expires_at);
CREATE TABLE IF NOT EXISTS canvas.registration_captchas (
    digest text PRIMARY KEY,
    source text NOT NULL,
    answer text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS captcha_expiry ON canvas.registration_captchas(expires_at);
ALTER TABLE canvas.sessions ADD COLUMN IF NOT EXISTS public_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS session_public_id ON canvas.sessions(public_id);
CREATE TABLE IF NOT EXISTS canvas.audit_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id uuid REFERENCES canvas.users,
    action text NOT NULL,
    subject_id uuid REFERENCES canvas.users,
    request_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS canvas.storage_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    endpoint text NOT NULL,
    region text NOT NULL,
    bucket text NOT NULL,
    prefix text NOT NULL,
    path_style boolean NOT NULL,
    credentials text NOT NULL,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'history')),
    checked_at timestamptz,
    problem text,
    probe_id uuid,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS active_storage ON canvas.storage_profiles (status) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS canvas.assets (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES canvas.users,
    profile_id uuid NOT NULL REFERENCES canvas.storage_profiles,
    mime text NOT NULL,
    bytes bigint NOT NULL CHECK (bytes > 0),
    object_key text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id)
);
CREATE INDEX IF NOT EXISTS asset_profile ON canvas.assets(profile_id);
ALTER TABLE canvas.audit_logs ADD COLUMN IF NOT EXISTS resource_id uuid;
ALTER TABLE canvas.storage_profiles ADD COLUMN IF NOT EXISTS key_hint text;
ALTER TABLE canvas.assets ADD COLUMN IF NOT EXISTS collection text;
ALTER TABLE canvas.assets ADD COLUMN IF NOT EXISTS storage_key text;
CREATE UNIQUE INDEX IF NOT EXISTS ready_asset_key ON canvas.assets(user_id, collection, storage_key)
    WHERE object_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS canvas.projects (
    user_id uuid NOT NULL REFERENCES canvas.users,
    project_id text NOT NULL,
    title text NOT NULL,
    document jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    PRIMARY KEY (user_id, project_id),
    CHECK (document->>'id' = project_id)
);
CREATE INDEX IF NOT EXISTS recent_projects ON canvas.projects(user_id, updated_at DESC, project_id DESC)
    WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS canvas.project_assets (
    user_id uuid NOT NULL,
    project_id text NOT NULL,
    asset_id uuid NOT NULL,
    PRIMARY KEY (user_id, project_id, asset_id),
    FOREIGN KEY (user_id, project_id) REFERENCES canvas.projects(user_id, project_id),
    FOREIGN KEY (user_id, asset_id) REFERENCES canvas.assets(user_id, id)
);
CREATE INDEX IF NOT EXISTS projects_by_asset ON canvas.project_assets(user_id, asset_id);

CREATE TABLE IF NOT EXISTS canvas.libraries (
    user_id uuid PRIMARY KEY REFERENCES canvas.users,
    document jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS canvas.library_assets (
    user_id uuid NOT NULL REFERENCES canvas.libraries,
    asset_id uuid NOT NULL,
    PRIMARY KEY (user_id, asset_id),
    FOREIGN KEY (user_id, asset_id) REFERENCES canvas.assets(user_id, id)
);

CREATE TABLE IF NOT EXISTS canvas.platform_channels (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    base_url text NOT NULL,
    credential text NOT NULL,
    version uuid NOT NULL DEFAULT gen_random_uuid(),
    revision integer NOT NULL DEFAULT 1,
    enabled boolean NOT NULL DEFAULT false,
    models jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas.channel_settings (
    user_id uuid PRIMARY KEY REFERENCES canvas.users,
    channels jsonb NOT NULL,
    defaults jsonb NOT NULL DEFAULT '{}',
    revision integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS canvas.channel_keys (
    user_id uuid NOT NULL REFERENCES canvas.channel_settings,
    group_id text NOT NULL,
    channel_id text NOT NULL,
    base_url text NOT NULL,
    credential text NOT NULL,
    version uuid NOT NULL DEFAULT gen_random_uuid(),
    PRIMARY KEY (user_id, group_id)
);
CREATE TABLE IF NOT EXISTS canvas.channel_events (
    user_id uuid NOT NULL REFERENCES canvas.channel_settings,
    channel_id text NOT NULL,
    version integer NOT NULL,
    paused boolean NOT NULL,
    actor_id uuid NOT NULL REFERENCES canvas.users,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id,channel_id,version)
);
CREATE TABLE IF NOT EXISTS canvas.notices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES canvas.users,
    topic text NOT NULL CHECK (topic IN ('review','channel')),
    message text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz
);
ALTER TABLE canvas.notices ADD COLUMN IF NOT EXISTS media boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS owner_notices ON canvas.notices(user_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS canvas.model_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version integer NOT NULL DEFAULT 1,
    allow_hosts text[] NOT NULL DEFAULT '{}',
    deny_hosts text[] NOT NULL DEFAULT '{}',
    disabled_models text[] NOT NULL DEFAULT '{}',
    disabled_scripts text[] NOT NULL DEFAULT '{}'
);
INSERT INTO canvas.model_policy DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS canvas.catalog_versions (
    section text NOT NULL CHECK (section IN ('channel-templates','models')),
    version integer NOT NULL CHECK (version > 0),
    entries jsonb NOT NULL CHECK (jsonb_typeof(entries)='array'),
    actor_id uuid NOT NULL REFERENCES canvas.users,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (section,version)
);

CREATE TABLE IF NOT EXISTS canvas.generation_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES canvas.users,
    project_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('text','chat','image','video','audio')),
    model text NOT NULL,
    script_id text NOT NULL,
    status text NOT NULL CHECK (status IN ('queued','running','waiting','archiving','completed','failed','interrupted','cancelled','unknown','partial','archive_failed')),
    request_id uuid NOT NULL,
    problem text,
    created_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,
    UNIQUE (user_id, id),
    FOREIGN KEY (user_id,project_id) REFERENCES canvas.projects(user_id,project_id)
);
ALTER TABLE canvas.generation_tasks ALTER COLUMN project_id DROP NOT NULL;
CREATE TABLE IF NOT EXISTS canvas.preferences (
    user_id uuid PRIMARY KEY REFERENCES canvas.users,
    settings jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas.creation_records (
    user_id uuid NOT NULL REFERENCES canvas.users,
    kind text NOT NULL CHECK (kind IN ('agent','image','audio','video')),
    id uuid NOT NULL,
    document jsonb,
    PRIMARY KEY (user_id,kind,id)
);
CREATE TABLE IF NOT EXISTS canvas.creation_assets (
    user_id uuid NOT NULL,
    kind text NOT NULL,
    id uuid NOT NULL,
    asset_id uuid NOT NULL,
    PRIMARY KEY (user_id,kind,id,asset_id),
    FOREIGN KEY (user_id,kind,id) REFERENCES canvas.creation_records(user_id,kind,id),
    FOREIGN KEY (user_id,asset_id) REFERENCES canvas.assets(user_id,id)
);
CREATE INDEX IF NOT EXISTS recent_tasks ON canvas.generation_tasks(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS owner_tasks ON canvas.generation_tasks(user_id,created_at DESC,id DESC);
ALTER TABLE canvas.generation_tasks ADD COLUMN IF NOT EXISTS channel_id text;
ALTER TABLE canvas.generation_tasks ADD COLUMN IF NOT EXISTS provider_host text;
ALTER TABLE canvas.generation_tasks ADD COLUMN IF NOT EXISTS text_input jsonb;
CREATE INDEX IF NOT EXISTS channel_activity ON canvas.generation_tasks(user_id,channel_id,created_at DESC);
CREATE TABLE IF NOT EXISTS canvas.task_outputs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    task_id uuid NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    body text,
    asset_id uuid,
    UNIQUE (task_id, ordinal),
    FOREIGN KEY (user_id,task_id) REFERENCES canvas.generation_tasks(user_id,id),
    FOREIGN KEY (user_id,asset_id) REFERENCES canvas.assets(user_id,id),
    CHECK ((body IS NULL) <> (asset_id IS NULL))
);
ALTER TABLE canvas.audit_logs ADD COLUMN IF NOT EXISTS output_id uuid;
CREATE TABLE IF NOT EXISTS canvas.output_reviews (
    output_id uuid NOT NULL REFERENCES canvas.task_outputs,
    version integer NOT NULL,
    state text NOT NULL CHECK (state IN ('pending','verified','restricted')),
    actor_id uuid NOT NULL REFERENCES canvas.users,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(output_id,version)
);
ALTER TABLE canvas.output_reviews ADD COLUMN IF NOT EXISTS reviewer_id uuid REFERENCES canvas.users;
ALTER TABLE canvas.output_reviews ADD COLUMN IF NOT EXISTS duty_version uuid;
CREATE INDEX IF NOT EXISTS reviewer_outputs ON canvas.output_reviews(reviewer_id,created_at DESC) WHERE reviewer_id IS NOT NULL;
CREATE OR REPLACE VIEW canvas.assigned_outputs AS
    SELECT r.output_id,r.reviewer_id,r.created_at FROM canvas.output_reviews r
    JOIN canvas.users u ON u.id=r.reviewer_id AND u.duty_version=r.duty_version
    WHERE u.duty='reviewer' AND u.status='active' AND r.state='pending'
    AND NOT EXISTS (SELECT 1 FROM canvas.output_reviews newer WHERE newer.output_id=r.output_id AND newer.version>r.version);
CREATE TABLE IF NOT EXISTS canvas.chat_threads (
    user_id uuid NOT NULL,
    project_id text NOT NULL,
    thread_id text NOT NULL,
    record jsonb NOT NULL,
    PRIMARY KEY (user_id,thread_id),
    FOREIGN KEY (user_id,project_id) REFERENCES canvas.projects(user_id,project_id)
);
CREATE TABLE IF NOT EXISTS canvas.chat_assets (
    user_id uuid NOT NULL,
    thread_id text NOT NULL,
    asset_id uuid NOT NULL,
    PRIMARY KEY (user_id,thread_id,asset_id),
    FOREIGN KEY (user_id,thread_id) REFERENCES canvas.chat_threads(user_id,thread_id),
    FOREIGN KEY (user_id,asset_id) REFERENCES canvas.assets(user_id,id)
);

CREATE TABLE IF NOT EXISTS canvas.media_jobs (
    task_id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    client_id uuid NOT NULL,
    input jsonb NOT NULL,
    key_version uuid NOT NULL,
    profile_id uuid NOT NULL REFERENCES canvas.storage_profiles,
    lease uuid,
    lease_until timestamptz,
    next_run timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    remote_id text,
    sources jsonb,
    suspended boolean NOT NULL DEFAULT false,
    UNIQUE (user_id,client_id),
    FOREIGN KEY (user_id,task_id) REFERENCES canvas.generation_tasks(user_id,id)
);
CREATE INDEX IF NOT EXISTS due_media ON canvas.media_jobs(next_run) WHERE NOT suspended;
CREATE TABLE IF NOT EXISTS canvas.media_inputs (
    task_id uuid NOT NULL REFERENCES canvas.media_jobs,
    user_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    PRIMARY KEY (task_id, asset_id),
    FOREIGN KEY (user_id,task_id) REFERENCES canvas.generation_tasks(user_id,id),
    FOREIGN KEY (user_id,asset_id) REFERENCES canvas.assets(user_id,id)
);
CREATE TABLE IF NOT EXISTS canvas.queue_control (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    paused boolean NOT NULL DEFAULT false
);
INSERT INTO canvas.queue_control DEFAULT VALUES ON CONFLICT DO NOTHING;
ALTER TABLE canvas.queue_control ADD COLUMN IF NOT EXISTS accepting boolean NOT NULL DEFAULT true;
ALTER TABLE canvas.queue_control ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE canvas.queue_control ADD COLUMN IF NOT EXISTS rules jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS canvas.queue_events (
    version integer PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES canvas.users,
    target text NOT NULL,
    before_rule jsonb NOT NULL,
    after_rule jsonb NOT NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION canvas.queue_restricted(rules jsonb,kind text,host text,model text,check_dispatch boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM unnest(ARRAY['kind:'||kind,'host:'||host,'model:'||model]) AS scope(key)
        WHERE CASE WHEN check_dispatch THEN (rules->key->>'paused')::boolean ELSE NOT (rules->key->>'accepting')::boolean END
    )
$$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='canvas.assets'::regclass AND conname='asset_collections') THEN
        ALTER TABLE canvas.assets DROP CONSTRAINT IF EXISTS assets_collection_check;
        ALTER TABLE canvas.assets ADD CONSTRAINT asset_collections CHECK (collection IN ('images','media','previews','plugin-files'));
    END IF;
END $$;
ALTER TABLE canvas.assets ADD COLUMN IF NOT EXISTS sha256 text;
ALTER TABLE canvas.assets ADD COLUMN IF NOT EXISTS original_mime text;
ALTER TABLE canvas.assets ADD COLUMN IF NOT EXISTS reserved_until timestamptz;
ALTER TABLE canvas.assets ADD COLUMN IF NOT EXISTS upload_expires_at timestamptz;
CREATE TABLE IF NOT EXISTS canvas.staging_checks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id uuid NOT NULL REFERENCES canvas.assets,
    actor_id uuid NOT NULL REFERENCES canvas.users,
    etag text,
    bytes bigint,
    state text NOT NULL CHECK (state IN ('candidate','active','protected','absent','unavailable','changed','removed','uncertain')),
    created_at timestamptz NOT NULL DEFAULT now(),
    checked_at timestamptz,
    reason text
);
CREATE INDEX IF NOT EXISTS staging_by_asset ON canvas.staging_checks(asset_id,created_at DESC);
CREATE OR REPLACE VIEW canvas.visible_assets AS
    SELECT a.* FROM canvas.assets a
    WHERE NOT EXISTS (
        SELECT 1 FROM canvas.task_outputs o
        JOIN canvas.assets original ON original.id=o.asset_id AND original.user_id=o.user_id
        WHERE o.user_id=a.user_id AND (o.asset_id=a.id OR
            (a.collection='previews' AND original.storage_key=a.storage_key)) AND (
            SELECT state FROM canvas.output_reviews r WHERE r.output_id=o.id ORDER BY version DESC LIMIT 1
        )='restricted'
    );
CREATE TABLE IF NOT EXISTS canvas.quota_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version integer NOT NULL DEFAULT 1,
    rules jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO canvas.quota_policy DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS canvas.user_groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE,
    rules jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS canvas.quota_assignments (
    user_id uuid PRIMARY KEY REFERENCES canvas.users,
    group_id uuid REFERENCES canvas.user_groups,
    rules jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS quota_group_members ON canvas.quota_assignments(group_id);
CREATE OR REPLACE VIEW canvas.user_quota AS
    SELECT u.id AS user_id,p.version,p.rules AS platform,g.name AS group_name,
        coalesce(g.rules,'{}') AS group_rules,coalesce(a.rules,'{}') AS personal,
        p.rules || coalesce(g.rules,'{}') || coalesce(a.rules,'{}') AS rules
    FROM canvas.users u CROSS JOIN canvas.quota_policy p
    LEFT JOIN canvas.quota_assignments a ON a.user_id=u.id
    LEFT JOIN canvas.user_groups g ON g.id=a.group_id;
CREATE TABLE IF NOT EXISTS canvas.quota_events (
    version integer PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES canvas.users,
    target text NOT NULL,
    before_value jsonb NOT NULL,
    after_value jsonb NOT NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS canvas.site_versions (
    version integer PRIMARY KEY,
    settings jsonb NOT NULL,
    actor_id uuid REFERENCES canvas.users,
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO canvas.site_versions(version,settings) VALUES (1,
    '{"mode":"normal","title":"Wayvia","loginNote":"","logo":"","icon":"","homeUrl":"","helpUrl":"","feedbackUrl":"","announcement":"","audience":"all","starts":null,"ends":null,"maintenance":"","uploads":true,"disabled":[]}')
    ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS canvas.site_current (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version integer NOT NULL REFERENCES canvas.site_versions
);
INSERT INTO canvas.site_current(version) VALUES (1) ON CONFLICT DO NOTHING;
CREATE OR REPLACE VIEW canvas.site AS
    SELECT c.version,v.settings FROM canvas.site_current c JOIN canvas.site_versions v USING (version);
CREATE TABLE IF NOT EXISTS canvas.backup_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    component text NOT NULL CHECK (component IN ('database','objects','master')),
    result text NOT NULL CHECK (result IN ('saved','failed','verified','invalid','requested')),
    reference text NOT NULL,
    happened_at timestamptz NOT NULL,
    actor_id uuid NOT NULL REFERENCES canvas.users,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recent_backups ON canvas.backup_records(component,happened_at DESC,created_at DESC);
CREATE TABLE IF NOT EXISTS canvas.incident_events (
    task_id uuid NOT NULL REFERENCES canvas.generation_tasks,
    version integer NOT NULL,
    actor_id uuid NOT NULL REFERENCES canvas.users,
    assigned_to uuid REFERENCES canvas.users,
    state text NOT NULL CHECK (state IN ('acknowledged','recovered','closed')),
    note text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(task_id,version)
);
CREATE OR REPLACE VIEW canvas.schema_version AS SELECT 'wayvia-task-input-1'::text AS version;
CREATE TABLE IF NOT EXISTS canvas.plugin_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version integer NOT NULL DEFAULT 1,
    enabled text[] NOT NULL DEFAULT '{}'
);
INSERT INTO canvas.plugin_policy DEFAULT VALUES ON CONFLICT DO NOTHING;
ALTER TABLE canvas.plugin_policy ADD COLUMN IF NOT EXISTS overrides jsonb NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS canvas.plugin_events (
    version integer PRIMARY KEY,
    group_id uuid REFERENCES canvas.user_groups,
    actor_id uuid NOT NULL REFERENCES canvas.users,
    before_enabled text[],
    after_enabled text[],
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS canvas.plugin_data (
    user_id uuid NOT NULL REFERENCES canvas.users,
    plugin_id text NOT NULL,
    package_name text NOT NULL,
    key text NOT NULL,
    value jsonb NOT NULL,
    PRIMARY KEY (user_id,plugin_id,package_name,key)
);
CREATE TABLE IF NOT EXISTS canvas.plugin_assets (
    user_id uuid NOT NULL,
    plugin_id text NOT NULL,
    package_name text NOT NULL,
    key text NOT NULL,
    asset_id uuid NOT NULL,
    PRIMARY KEY (user_id,plugin_id,package_name,key,asset_id),
    FOREIGN KEY (user_id,plugin_id,package_name,key) REFERENCES canvas.plugin_data,
    FOREIGN KEY (user_id,asset_id) REFERENCES canvas.assets(user_id,id)
);
CREATE INDEX IF NOT EXISTS plugins_by_asset ON canvas.plugin_assets(user_id,asset_id);
CREATE TABLE IF NOT EXISTS canvas.works (
    user_id uuid NOT NULL REFERENCES canvas.users,
    work_id text NOT NULL,
    record jsonb NOT NULL,
    PRIMARY KEY (user_id,work_id),
    CHECK (record->>'id'=work_id)
);
CREATE TABLE IF NOT EXISTS canvas.work_assets (
    user_id uuid NOT NULL,
    work_id text NOT NULL,
    asset_id uuid NOT NULL,
    PRIMARY KEY (user_id,work_id,asset_id),
    FOREIGN KEY (user_id,work_id) REFERENCES canvas.works(user_id,work_id),
    FOREIGN KEY (user_id,asset_id) REFERENCES canvas.assets(user_id,id)
);
ALTER TABLE canvas.audit_logs ADD COLUMN IF NOT EXISTS resource_key text;
CREATE INDEX IF NOT EXISTS audit_request ON canvas.audit_logs(request_id);
CREATE INDEX IF NOT EXISTS tasks_by_asset ON canvas.task_outputs(user_id,asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inputs_by_asset ON canvas.media_inputs(user_id,asset_id);
CREATE INDEX IF NOT EXISTS chats_by_asset ON canvas.chat_assets(user_id,asset_id);
CREATE INDEX IF NOT EXISTS works_by_asset ON canvas.work_assets(user_id,asset_id);
CREATE OR REPLACE VIEW canvas.asset_links AS
    SELECT user_id,asset_id,'canvas' AS kind,project_id AS ref FROM canvas.project_assets
    UNION ALL SELECT user_id,asset_id,'creation',id::text FROM canvas.creation_assets
    UNION ALL SELECT user_id,asset_id,'chat',thread_id FROM canvas.chat_assets
    UNION ALL SELECT user_id,asset_id,'library','library' FROM canvas.library_assets
    UNION ALL SELECT user_id,asset_id,'work',work_id FROM canvas.work_assets
    UNION ALL SELECT user_id,asset_id,'plugin',key FROM canvas.plugin_assets
    UNION ALL SELECT user_id,asset_id,'input',task_id::text FROM canvas.media_inputs
    UNION ALL SELECT user_id,asset_id,'output',task_id::text FROM canvas.task_outputs WHERE asset_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS canvas.prompt_sources (
    id text PRIMARY KEY,
    source jsonb NOT NULL CHECK (source->>'id'=id),
    version integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS prompt_source_name ON canvas.prompt_sources (lower(source->>'name'));
ALTER TABLE canvas.prompt_sources ADD COLUMN IF NOT EXISTS last_success timestamptz;
ALTER TABLE canvas.prompt_sources ADD COLUMN IF NOT EXISTS last_attempt timestamptz;
ALTER TABLE canvas.prompt_sources ADD COLUMN IF NOT EXISTS last_error text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS canvas.prompts (
    source_id text NOT NULL REFERENCES canvas.prompt_sources,
    id text NOT NULL,
    item jsonb NOT NULL,
    position integer NOT NULL,
    active boolean NOT NULL DEFAULT true,
    PRIMARY KEY (source_id,id)
);
CREATE TABLE IF NOT EXISTS canvas.prompt_sync_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id text NOT NULL REFERENCES canvas.prompt_sources,
    actor_id uuid REFERENCES canvas.users,
    at timestamptz NOT NULL DEFAULT now(),
    total integer NOT NULL, added integer NOT NULL, changed integer NOT NULL, error text NOT NULL
);
CREATE INDEX IF NOT EXISTS prompt_sync_by_source ON canvas.prompt_sync_logs(source_id,id DESC);

-- 同一正文的多个公开出处共享上下架与精选状态，来源同步只改变原始条目。
ALTER TABLE canvas.prompts ADD COLUMN IF NOT EXISTS content_key text GENERATED ALWAYS AS
    (md5(btrim(regexp_replace(item->>'prompt','[[:space:]]+',' ','g')))) STORED;
CREATE INDEX IF NOT EXISTS prompt_contents ON canvas.prompts(content_key) WHERE active;
CREATE TABLE IF NOT EXISTS canvas.prompt_reviews (
    content_key text PRIMARY KEY,
    state text NOT NULL CHECK (state IN ('normal','featured','hidden')),
    version integer NOT NULL DEFAULT 1
);
