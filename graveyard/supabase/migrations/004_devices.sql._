-- One row per app install that may receive push notifications. The install id is
-- made by the app; a second user registering the same id takes the row over.
-- The cascade is what removes a user's devices on DELETE /v1/me.
create table {{schema}}.devices (
  install_id       uuid        not null primary key,
  user_id          uuid        not null references {{schema}}.users (id) on delete cascade,
  apns_token       text        null,
  apns_environment text        null,
  apns_topic       text        null,
  platform         text        null,
  app_version      text        null,
  locale           text        null,
  time_zone        text        null,
  last_active_at   timestamptz null,
  preferences      jsonb       not null default '{}',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index devices_user_idx on {{schema}}.devices (user_id, last_active_at desc);

-- 003 only covered the tables that existed then; see its comment for why.
alter table {{schema}}.devices enable row level security;

-- Same belt and braces as 003, for this table: Supabase's default privileges grant it to the API roles.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on {{schema}}.devices from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on {{schema}}.devices from authenticated;
  end if;
end
$$;
