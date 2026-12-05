-- CARE Forms Survey: Supabase schema
-- Paste this whole file into Supabase > SQL Editor > New query, then click Run.
-- It is safe to read top to bottom: tables, then security rules, then one function.

------------------------------------------------------------
-- 1. Tables
------------------------------------------------------------

-- One row per hospital call.
create table if not exists public.hospital_calls (
  id                uuid primary key default gen_random_uuid(),
  client_id         text not null unique,   -- id made by the app; makes resending a call safe
  created_by        uuid not null default auth.uid() references auth.users (id),
  created_at        timestamptz not null default now(),
  called_at         timestamptz,
  caller_name       text not null,
  caller_role       text not null,
  hospital          text not null,
  state             text not null default 'Karnataka',
  district          text,
  taluk             text,
  spoke_to          text not null,
  designation       text,
  phone             text,
  parts_yes         int  not null,
  parts_applicable  int  not null,
  percent           int  not null,
  rating            text not null check (rating in ('Compliant', 'Needs follow-up', 'Escalate')),
  overall_result    text not null check (overall_result in ('Started', 'Partly', 'Not started')),
  responsible       text,
  help_needed       boolean,
  help_for          text,
  follow_up         date,
  remarks           text
);

-- Additive location upgrade for databases created before state and taluk were collected.
alter table public.hospital_calls
  add column if not exists state text not null default 'Karnataka';
alter table public.hospital_calls
  add column if not exists taluk text;

-- Follow-up surveys: a new call that updates an earlier call for the same hospital.
-- The earlier call is never changed; the new one points back to it.
alter table public.hospital_calls
  add column if not exists follow_up_of uuid references public.hospital_calls (id) on delete set null;

-- One row per form part per call (10 rows for a full call).
create table if not exists public.call_answers (
  call_id      uuid not null references public.hospital_calls (id) on delete cascade,
  part_id      text not null,
  part_num     text not null,
  part_title   text not null,
  filling      boolean not null,           -- true = Yes, false = No
  reason_code  text check (reason_code in ('R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8')),
  remarks      text,
  primary key (call_id, part_id)
);

-- Answers to a part's sub-questions, keyed by sub-question id,
-- e.g. {"method": "ABHA"} or {"reason": "Yes", "complete": "No"}.
alter table public.call_answers
  add column if not exists details jsonb;

-- Survey sessions: an admin creates a session, writes its questions, assigns users,
-- then starts it. Only assigned users can submit surveys while it is running.
create table if not exists public.survey_sessions (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  description       text,
  status            text not null default 'draft' check (status in ('draft', 'running', 'ended')),
  questions_locked  boolean not null default false,
  started_at        timestamptz,
  ended_at          timestamptz,
  created_by        uuid default auth.uid() references auth.users (id),
  created_at        timestamptz not null default now()
);

-- One row per question (form part) in a session. Same shape as the original fixed parts:
-- Yes/No, a reason when No, optional sub-questions when Yes.
create table if not exists public.session_questions (
  id           uuid primary key default gen_random_uuid(),
  session_id   uuid not null references public.survey_sessions (id) on delete cascade,
  key          text not null,                    -- stored as call_answers.part_id; never changes
  position     int  not null default 0,
  grp          text not null default '',         -- group label, e.g. Admission
  title        text not null,
  covers       text[] not null default '{}',     -- what the caller checks, one line each
  conditional  boolean not null default false,   -- only some patients need it
  follow_ups   jsonb not null default '[]'::jsonb, -- [{id, question, label, options[]}]
  hidden       boolean not null default false,   -- removed from the form and reports; answers kept
  updated_at   timestamptz not null default now(),
  unique (session_id, key)
);

-- A session for one state only, or null for an All-India session.
alter table public.survey_sessions
  add column if not exists state text;

-- Users assigned to a session.
create table if not exists public.session_members (
  session_id  uuid not null references public.survey_sessions (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  added_at    timestamptz not null default now(),
  primary key (session_id, user_id)
);

-- Each call belongs to a session. Deleting a session deletes its calls and answers.
alter table public.hospital_calls
  add column if not exists session_id uuid references public.survey_sessions (id) on delete cascade;

create index if not exists hospital_calls_session_idx on public.hospital_calls (session_id);
create index if not exists session_questions_session_idx on public.session_questions (session_id, position);

create index if not exists hospital_calls_hospital_idx on public.hospital_calls (lower(hospital));
create index if not exists hospital_calls_district_idx on public.hospital_calls (district);
create index if not exists hospital_calls_state_district_idx on public.hospital_calls (state, district);
create index if not exists hospital_calls_called_at_idx on public.hospital_calls (called_at desc);

------------------------------------------------------------
-- 2. Security: signed-in users need explicit app permissions
------------------------------------------------------------

-- A Supabase Auth account has no app access until an administrator assigns
-- one or more permissions here.
create table if not exists public.user_permissions (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  email               text not null unique,
  can_submit_surveys  boolean not null default false,
  can_view_reports    boolean not null default false,
  can_export          boolean not null default false,
  can_manage_users    boolean not null default false,
  updated_at          timestamptz not null default now()
);

-- States a user works in. Empty means all states: a super admin (with manage users),
-- or a caller / viewer who is not limited to a state.
alter table public.user_permissions
  add column if not exists states text[] not null default '{}';

alter table public.user_permissions enable row level security;

create or replace function public.has_permission(permission_name text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce((
    select case permission_name
      when 'submit_surveys' then can_submit_surveys
      when 'view_reports' then can_view_reports
      when 'export' then can_export
      when 'manage_users' then can_manage_users
      else false
    end
    from public.user_permissions
    where user_id = auth.uid()
  ), false);
$$;

revoke all on function public.has_permission(text) from public, anon;
grant execute on function public.has_permission(text) to authenticated;

-- The signed-in user's states ('{}' = all states).
create or replace function public.my_states()
returns text[]
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce((select states from public.user_permissions where user_id = auth.uid()), '{}');
$$;

-- True when the signed-in user is not limited to any state.
create or replace function public.is_global()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (select 1 from public.user_permissions where user_id = auth.uid())
     and cardinality(public.my_states()) = 0;
$$;

-- True when the signed-in user may see or work with data from this state.
create or replace function public.can_see_state(p_state text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select public.is_global()
      or lower(trim(coalesce(p_state, ''))) in (select lower(trim(x)) from unnest(public.my_states()) x);
$$;

-- True when the signed-in admin may manage this user: a super admin manages everyone;
-- a state admin manages users whose states all fall inside the admin's states.
create or replace function public.user_in_my_scope(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select public.is_global() or exists (
    select 1 from public.user_permissions p
    where p.user_id = p_user and cardinality(p.states) > 0 and p.states <@ public.my_states()
  );
$$;

revoke all on function public.my_states() from public, anon;
revoke all on function public.is_global() from public, anon;
revoke all on function public.can_see_state(text) from public, anon;
revoke all on function public.user_in_my_scope(uuid) from public, anon;
grant execute on function public.my_states() to authenticated;
grant execute on function public.is_global() to authenticated;
grant execute on function public.can_see_state(text) to authenticated;
grant execute on function public.user_in_my_scope(uuid) to authenticated;

drop policy if exists "users read own permissions or admins read all" on public.user_permissions;
create policy "users read own permissions or admins read all" on public.user_permissions
  for select to authenticated
  using (user_id = auth.uid() or (public.has_permission('manage_users') and public.user_in_my_scope(user_id)));

-- Permissions can only be changed through the checked admin RPC below.
revoke all on public.user_permissions from anon, authenticated;
grant select on public.user_permissions to authenticated;

drop function if exists public.set_user_permissions(text, boolean, boolean, boolean, boolean);

create or replace function public.set_user_permissions(
  target_email text,
  allow_submit_surveys boolean,
  allow_view_reports boolean,
  allow_export boolean,
  allow_manage_users boolean,
  target_states text[] default '{}'
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  target_user_id uuid;
  v_states       text[];
begin
  if auth.uid() is null or not public.has_permission('manage_users') then
    raise exception 'You do not have permission to manage users';
  end if;

  select id into target_user_id
  from auth.users
  where lower(email) = lower(trim(target_email));

  if target_user_id is null then
    raise exception 'No Supabase Auth user exists with that email';
  end if;

  v_states := coalesce((
    select array_agg(distinct trim(x) order by trim(x))
    from unnest(coalesce(target_states, '{}')) x
    where trim(x) <> ''
  ), '{}');

  -- A state admin can only give access inside their own state(s), to users of their state(s).
  if not public.is_global() then
    if cardinality(v_states) = 0 or not (v_states <@ public.my_states()) then
      raise exception 'You can only give access for your own state(s)';
    end if;
    if exists (select 1 from public.user_permissions where user_id = target_user_id)
       and not public.user_in_my_scope(target_user_id) then
      raise exception 'This user belongs to another state. Ask the super admin to change their access';
    end if;
  end if;

  -- Keep at least one super admin (manage users, all states).
  if exists (
       select 1 from public.user_permissions
       where user_id = target_user_id and can_manage_users and cardinality(states) = 0
     )
     and not (allow_manage_users and cardinality(v_states) = 0)
     and (select count(*) from public.user_permissions where can_manage_users and cardinality(states) = 0) <= 1 then
    raise exception 'At least one super admin (manage users, all states) must remain';
  end if;

  insert into public.user_permissions (
    user_id, email, can_submit_surveys, can_view_reports, can_export, can_manage_users, states, updated_at
  )
  select
    id, lower(email), allow_submit_surveys, allow_view_reports, allow_export, allow_manage_users, v_states, now()
  from auth.users
  where id = target_user_id
  on conflict (user_id) do update set
    email = excluded.email,
    can_submit_surveys = excluded.can_submit_surveys,
    can_view_reports = excluded.can_view_reports,
    can_export = excluded.can_export,
    can_manage_users = excluded.can_manage_users,
    states = excluded.states,
    updated_at = now();
end;
$$;

revoke all on function public.set_user_permissions(text, boolean, boolean, boolean, boolean, text[]) from public, anon;
grant execute on function public.set_user_permissions(text, boolean, boolean, boolean, boolean, text[]) to authenticated;

alter table public.hospital_calls enable row level security;
alter table public.call_answers   enable row level security;

drop policy if exists "team reads calls" on public.hospital_calls;
drop policy if exists "team adds own calls" on public.hospital_calls;
drop policy if exists "owner deletes own calls" on public.hospital_calls;
drop policy if exists "team reads answers" on public.call_answers;
drop policy if exists "team adds answers to own calls" on public.call_answers;
drop policy if exists "permitted users read calls" on public.hospital_calls;
create policy "permitted users read calls" on public.hospital_calls
  for select to authenticated
  using (
    (public.has_permission('view_reports') or public.has_permission('export'))
    and public.can_see_state(state)
  );

drop policy if exists "permitted users read answers" on public.call_answers;
create policy "permitted users read answers" on public.call_answers
  for select to authenticated
  using (
    (public.has_permission('view_reports') or public.has_permission('export'))
    and exists (select 1 from public.hospital_calls c where c.id = call_id and public.can_see_state(c.state))
  );

revoke all on public.hospital_calls, public.call_answers from anon, authenticated;
grant select on public.hospital_calls, public.call_answers to authenticated;

-- Sessions: admins (manage users) own them fully. Assigned users and report viewers can read.
alter table public.survey_sessions   enable row level security;
alter table public.session_questions enable row level security;
alter table public.session_members   enable row level security;

create or replace function public.is_session_member(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1 from public.session_members
    where session_id = p_session and user_id = auth.uid()
  );
$$;

revoke all on function public.is_session_member(uuid) from public, anon;
grant execute on function public.is_session_member(uuid) to authenticated;

-- Admins manage All-India sessions (state is null) only as super admin,
-- and a state's sessions as super admin or that state's admin.
create or replace function public.can_manage_state(p_state text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select public.has_permission('manage_users')
     and (public.is_global() or (p_state is not null and public.can_see_state(p_state)));
$$;

create or replace function public.can_manage_session(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1 from public.survey_sessions s
    where s.id = p_session and public.can_manage_state(s.state)
  );
$$;

-- Who can see a session: All-India sessions and sessions of their own state(s),
-- if they are an admin, a report viewer, or assigned to it.
create or replace function public.can_see_session(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select exists (
    select 1 from public.survey_sessions s
    where s.id = p_session
      and (s.state is null or public.can_see_state(s.state))
      and (
        public.has_permission('manage_users') or public.has_permission('view_reports')
        or public.has_permission('export') or public.is_session_member(s.id)
      )
  );
$$;

revoke all on function public.can_manage_state(text) from public, anon;
revoke all on function public.can_manage_session(uuid) from public, anon;
revoke all on function public.can_see_session(uuid) from public, anon;
grant execute on function public.can_manage_state(text) to authenticated;
grant execute on function public.can_manage_session(uuid) to authenticated;
grant execute on function public.can_see_session(uuid) to authenticated;

drop policy if exists "read sessions" on public.survey_sessions;
create policy "read sessions" on public.survey_sessions
  for select to authenticated
  using (public.can_see_session(id));

drop policy if exists "admins manage sessions" on public.survey_sessions;
create policy "admins manage sessions" on public.survey_sessions
  for all to authenticated
  using (public.can_manage_state(state))
  with check (public.can_manage_state(state));

drop policy if exists "read session questions" on public.session_questions;
create policy "read session questions" on public.session_questions
  for select to authenticated
  using (public.can_see_session(session_id));

-- Admins change questions directly, except while the session's questions are locked.
drop policy if exists "admins manage session questions" on public.session_questions;
create policy "admins manage session questions" on public.session_questions
  for all to authenticated
  using (
    public.can_manage_session(session_id)
    and not exists (select 1 from public.survey_sessions s where s.id = session_id and s.questions_locked)
  )
  with check (
    public.can_manage_session(session_id)
    and not exists (select 1 from public.survey_sessions s where s.id = session_id and s.questions_locked)
  );

drop policy if exists "read session members" on public.session_members;
create policy "read session members" on public.session_members
  for select to authenticated
  using (
    user_id = auth.uid()
    or (public.has_permission('manage_users') and public.can_see_session(session_id) and public.user_in_my_scope(user_id))
  );

drop policy if exists "admins manage session members" on public.session_members;
-- Any admin who can see the session assigns users of their own state(s) to it,
-- including All-India sessions.
create policy "admins manage session members" on public.session_members
  for all to authenticated
  using (public.has_permission('manage_users') and public.can_see_session(session_id) and public.user_in_my_scope(user_id))
  with check (public.has_permission('manage_users') and public.can_see_session(session_id) and public.user_in_my_scope(user_id));

revoke all on public.survey_sessions, public.session_questions, public.session_members from anon, authenticated;
grant select, insert, update, delete on public.survey_sessions, public.session_questions, public.session_members to authenticated;

------------------------------------------------------------
-- 3. submit_call: saves one call and its answers in one step
------------------------------------------------------------
-- The app calls this. If the same call is sent twice, the second time just
-- returns the existing row, so resending from the phone never creates duplicates.

create or replace function public.submit_call(payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_id      uuid;
  v_session uuid;
  v_state   text;
  v_session_state text;
  a         jsonb;
begin
  if auth.uid() is null or not public.has_permission('submit_surveys') then
    raise exception 'You do not have permission to submit surveys';
  end if;

  select id into v_id
  from public.hospital_calls
  where client_id = payload ->> 'client_id' and created_by = auth.uid();
  if v_id is not null then
    return v_id;
  end if;

  v_session := nullif(payload ->> 'session_id', '')::uuid;
  if v_session is null then
    raise exception 'This survey has no session. Refresh the app and start the survey again';
  end if;
  if not exists (select 1 from public.survey_sessions where id = v_session and status = 'running') then
    raise exception 'This survey session is not running. Ask the admin to start or reopen it';
  end if;
  if not (public.is_session_member(v_session) or (public.has_permission('manage_users') and public.can_see_session(v_session))) then
    raise exception 'You are not assigned to this survey session';
  end if;

  v_state := coalesce(nullif(trim(payload ->> 'state'), ''), 'Karnataka');
  if not public.can_see_state(v_state) then
    raise exception 'You can only record surveys for hospitals in your state(s)';
  end if;
  select state into v_session_state from public.survey_sessions where id = v_session;
  if v_session_state is not null and lower(trim(v_session_state)) <> lower(v_state) then
    raise exception 'This survey session is only for %', v_session_state;
  end if;

  insert into public.hospital_calls (
    client_id, called_at, caller_name, caller_role, hospital, state, district, taluk, spoke_to,
    designation, phone, parts_yes, parts_applicable, percent, rating, overall_result,
    responsible, help_needed, help_for, follow_up, remarks, follow_up_of, session_id
  ) values (
    payload ->> 'client_id',
    nullif(payload ->> 'called_at', '')::timestamptz,
    payload ->> 'caller_name',
    payload ->> 'caller_role',
    payload ->> 'hospital',
    coalesce(nullif(payload ->> 'state', ''), 'Karnataka'),
    nullif(payload ->> 'district', ''),
    nullif(payload ->> 'taluk', ''),
    payload ->> 'spoke_to',
    nullif(payload ->> 'designation', ''),
    nullif(payload ->> 'phone', ''),
    (payload ->> 'parts_yes')::int,
    (payload ->> 'parts_applicable')::int,
    (payload ->> 'percent')::int,
    payload ->> 'rating',
    payload ->> 'overall_result',
    nullif(payload ->> 'responsible', ''),
    (payload ->> 'help_needed')::boolean,
    nullif(payload ->> 'help_for', ''),
    nullif(payload ->> 'follow_up', '')::date,
    nullif(payload ->> 'remarks', ''),
    nullif(payload ->> 'follow_up_of', '')::uuid,
    v_session
  )
  on conflict (client_id) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id
    from public.hospital_calls
    where client_id = payload ->> 'client_id' and created_by = auth.uid();
    if v_id is null then
      raise exception 'This call ID belongs to another user';
    end if;
    return v_id;
  end if;

  for a in select * from jsonb_array_elements(coalesce(payload -> 'answers', '[]'::jsonb))
  loop
    insert into public.call_answers (call_id, part_id, part_num, part_title, filling, reason_code, remarks, details)
    values (
      v_id,
      a ->> 'part_id',
      a ->> 'part_num',
      a ->> 'part_title',
      (a ->> 'filling')::boolean,
      nullif(a ->> 'reason_code', ''),
      nullif(a ->> 'remarks', ''),
      nullif(a -> 'details', 'null'::jsonb)
    );
  end loop;

  return v_id;
end;
$$;

revoke execute on function public.submit_call(jsonb) from public, anon;
grant  execute on function public.submit_call(jsonb) to authenticated;

------------------------------------------------------------
-- 3b. last_call_for_hospital: the latest submitted survey for one hospital
------------------------------------------------------------
-- Used to start a follow-up survey from the hospital's last answers. Anyone who can
-- submit surveys may use it, even without dashboard access. Read-only.

drop function if exists public.last_call_for_hospital(text, text, text);

create or replace function public.last_call_for_hospital(p_session uuid, p_hospital text, p_state text, p_district text default '')
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v public.hospital_calls;
begin
  if auth.uid() is null or not public.has_permission('submit_surveys') then
    raise exception 'You do not have permission to submit surveys';
  end if;
  if not public.can_see_state(coalesce(nullif(trim(p_state), ''), 'Karnataka')) then
    return null;
  end if;

  select * into v
  from public.hospital_calls c
  where c.session_id = p_session
    and lower(c.hospital) = lower(trim(p_hospital))
    and lower(c.state) = lower(coalesce(nullif(trim(p_state), ''), 'Karnataka'))
    and (coalesce(trim(p_district), '') = '' or lower(coalesce(c.district, '')) = lower(trim(p_district)))
  order by c.called_at desc nulls last, c.created_at desc
  limit 1;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'id', v.id,
    'called_at', v.called_at,
    'percent', v.percent,
    'rating', v.rating,
    'spoke_to', v.spoke_to,
    'designation', v.designation,
    'phone', v.phone,
    'responsible', v.responsible,
    'help_needed', v.help_needed,
    'help_for', v.help_for,
    'answers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'part_id', a.part_id,
        'filling', a.filling,
        'reason_code', a.reason_code,
        'remarks', a.remarks,
        'details', a.details
      ))
      from public.call_answers a
      where a.call_id = v.id
    ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.last_call_for_hospital(uuid, text, text, text) from public, anon;
grant  execute on function public.last_call_for_hospital(uuid, text, text, text) to authenticated;

------------------------------------------------------------
-- 4. A flat view for reports (also handy for Metabase or Excel)
------------------------------------------------------------
-- security_invoker makes the view obey the same rules as the tables above.

create or replace view public.v_answers_flat
with (security_invoker = true) as
select
  c.id            as call_id,
  c.called_at,
  c.hospital,
  c.district,
  c.caller_name,
  c.rating,
  c.overall_result,
  a.part_num,
  a.part_title,
  case when a.filling then 'Yes' else 'No' end as filling,
  a.reason_code,
  a.remarks,
  c.state,
  c.taluk,
  c.session_id
from public.call_answers a
join public.hospital_calls c on c.id = a.call_id;

revoke all on public.v_answers_flat from anon, authenticated;
grant select on public.v_answers_flat to authenticated;


------------------------------------------------------------
-- 5. Session admin functions
------------------------------------------------------------

-- Recalculates the stored score of every call in a session from its stored answers.
create or replace function public.recompute_session_scores(p_session uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if auth.uid() is null or not public.can_manage_session(p_session) then
    raise exception 'Only admins can change survey sessions';
  end if;

  update public.hospital_calls c
  set parts_yes = t.yes,
      parts_applicable = t.yes + t.no,
      percent = t.pct,
      rating = case when t.pct >= 80 then 'Compliant' when t.pct >= 50 then 'Needs follow-up' else 'Escalate' end,
      overall_result = case when t.no = 0 then 'Started' when t.yes = 0 then 'Not started' else 'Partly' end
  from (
    select x.id, x.yes, x.no,
           case when x.yes + x.no = 0 then 100 else round(x.yes * 100.0 / (x.yes + x.no))::int end as pct
    from (
      select c2.id,
             count(a.part_id) filter (where a.filling)::int as yes,
             count(a.part_id) filter (where not a.filling and coalesce(a.reason_code, '') <> 'R6')::int as no
      from public.hospital_calls c2
      left join public.call_answers a on a.call_id = c2.id
      where c2.session_id = p_session
      group by c2.id
    ) x
  ) t
  where c.id = t.id;
end;
$$;

revoke all on function public.recompute_session_scores(uuid) from public, anon;
grant execute on function public.recompute_session_scores(uuid) to authenticated;

-- Permanently deletes a question AND every answer given to it, then re-scores the session.
-- (To remove a question but keep its answers, set hidden = true instead.)
create or replace function public.delete_session_question(p_question uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_session uuid;
  v_key     text;
begin
  if auth.uid() is null or not public.has_permission('manage_users') then
    raise exception 'Only admins can change survey sessions';
  end if;

  select q.session_id, q.key into v_session, v_key
  from public.session_questions q
  where q.id = p_question;
  if v_session is null then
    return;
  end if;
  if not public.can_manage_session(v_session) then
    raise exception 'You can only change sessions of your own state(s)';
  end if;
  if exists (select 1 from public.survey_sessions where id = v_session and questions_locked) then
    raise exception 'Questions in this session are locked. Unlock them first';
  end if;

  delete from public.call_answers
  where part_id = v_key
    and call_id in (select id from public.hospital_calls where session_id = v_session);
  delete from public.session_questions where id = p_question;
  perform public.recompute_session_scores(v_session);
end;
$$;

revoke all on function public.delete_session_question(uuid) from public, anon;
grant execute on function public.delete_session_question(uuid) to authenticated;

-- Counts for the admin screen: surveys per session, and answers per question.
create or replace function public.session_counts()
returns table (session_id uuid, calls int)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select c.session_id, count(*)::int
  from public.hospital_calls c
  where public.has_permission('manage_users') and c.session_id is not null
    and public.can_see_state(c.state) and public.can_see_session(c.session_id)
  group by c.session_id;
$$;

revoke all on function public.session_counts() from public, anon;
grant execute on function public.session_counts() to authenticated;

create or replace function public.session_question_counts(p_session uuid)
returns table (key text, answers int)
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select a.part_id, count(*)::int
  from public.call_answers a
  join public.hospital_calls c on c.id = a.call_id
  where public.has_permission('manage_users') and c.session_id = p_session
    and public.can_see_state(c.state) and public.can_see_session(p_session)
  group by a.part_id;
$$;

revoke all on function public.session_question_counts(uuid) from public, anon;
grant execute on function public.session_question_counts(uuid) to authenticated;

------------------------------------------------------------
-- 6. One-time move to sessions
------------------------------------------------------------
-- The first time this runs, it creates a running session holding the original ten
-- CARE form questions, puts every existing call into it, and assigns everyone who
-- can submit surveys. Running the file again does nothing here.

do $$
declare
  v_session uuid;
begin
  if exists (select 1 from public.survey_sessions) then
    return;
  end if;

  insert into public.survey_sessions (name, description, status, started_at, created_by)
  values ('CARE forms survey', 'Original CARE forms questionnaire', 'running', now(), null)
  returning id into v_session;

  insert into public.session_questions (session_id, key, position, grp, title, covers, conditional, follow_ups) values
  (v_session, 'admission', 1, 'Admission', 'Patient Admission / Registration',
    array['Is patient registration happening in CARE?', 'If yes: through ABHA or manual registration'], false,
    '[{"id":"method","question":"How are patients being registered?","label":"Registration method","options":["ABHA","Manual","Both"]}]'),
  (v_session, 'bed', 2, 'Admission', 'Bed Allocation', array['Is a bed allocated to the patient in CARE?'], false, '[]'),
  (v_session, 'care_team', 3, 'Care Team', 'Manage Care Team', array['Treating doctor added to the care team'], false, '[]'),
  (v_session, 'diagnosis', 4, 'Clinical', 'Diagnosis',
    array['Diagnosis added through forms', 'If yes: is severity mentioned?'], false,
    '[{"id":"severity","question":"Are they mentioning the severity?","label":"Severity mentioned","options":["Yes","No"]}]'),
  (v_session, 'readmission', 5, 'Admission', 'Re-admission', array['Is re-admission being marked for returning patients?'], true, '[]'),
  (v_session, 'resp', 6, 'Clinical', 'Respiratory Support', array['Respiratory support details recorded'], true, '[]'),
  (v_session, 'log_update', 7, 'Monitoring', 'Log Update', array['At least one log update per patient'], false, '[]'),
  (v_session, 'vitals', 8, 'Monitoring', 'Vitals Update', array['Vitals updated'], false, '[]'),
  (v_session, 'io', 9, 'Monitoring', 'Input and Output Balance',
    array['a. Intake', 'b. Output', 'c. Total balance'], false,
    '[{"id":"intake","question":"a. Is intake being recorded?","label":"Intake","options":["Yes","No"]},{"id":"output","question":"b. Is output being recorded?","label":"Output","options":["Yes","No"]},{"id":"balance","question":"c. Is the total balance being recorded?","label":"Total balance","options":["Yes","No"]}]'),
  (v_session, 'discharge', 10, 'Discharge', 'Discharge',
    array['a. Proper discharge reason given', 'b. "Mark as complete" done after discharge'], false,
    '[{"id":"reason","question":"a. Is a proper discharge reason given?","label":"Discharge reason","options":["Yes","No"]},{"id":"complete","question":"b. After discharge, are they doing the \"Mark as complete\" step?","label":"Mark as complete","options":["Yes","No"]}]');

  update public.hospital_calls set session_id = v_session where session_id is null;

  insert into public.session_members (session_id, user_id)
  select v_session, user_id from public.user_permissions where can_submit_surveys
  on conflict do nothing;
end;
$$;
