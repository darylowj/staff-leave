-- Staff Leave: database setup for Supabase (free plan).
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- It is safe to run again later: it updates the functions and keeps your data.
--
-- How it is built: every table lives in the private "app" schema, which the
-- website cannot read. The app can only call the functions in "public" below,
-- and each one checks who is signed in and what they are allowed to see.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;
revoke all on schema app from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema app from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema app from authenticated'; end if;
end $$;

-- ---------------------------------------------------------------- tables

create table if not exists app.companies (
  id text primary key,
  name text not null,
  code_prefix text not null
);
insert into app.companies (id, name, code_prefix) values
  ('neueplas', 'Neueplas', 'NP'), ('unip', 'Unip', 'UN')
on conflict (id) do nothing;

create table if not exists app.staff (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  role text not null default 'worker' check (role in ('worker', 'manager', 'owner')),
  company_id text references app.companies(id),
  nationality text not null default 'Malaysian',
  start_date date not null default current_date,
  phone text not null default '',
  work_days int[] not null default '{1,2,3,4,5}',
  lang text not null default 'en',
  secret_hash text not null,
  status text not null default 'active' check (status in ('active', 'left')),
  left_on date,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  check (role = 'owner' or company_id is not null)
);

create table if not exists app.bands (
  staff_id uuid not null references app.staff(id) on delete cascade,
  kind text not null check (kind in ('annual', 'sick')),
  min_years int not null check (min_years >= 0),
  days numeric(5,1) not null check (days >= 0),
  primary key (staff_id, kind, min_years)
);

create table if not exists app.files (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references app.staff(id) on delete cascade,
  kind text not null check (kind in ('contract', 'mc')),
  name text not null,
  mime text not null,
  data text not null,
  size_bytes int not null,
  uploaded_by uuid references app.staff(id),
  created_at timestamptz not null default now()
);
create index if not exists files_staff on app.files (staff_id, kind, created_at desc);

create table if not exists app.requests (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references app.staff(id) on delete cascade,
  kind text not null check (kind in ('annual', 'emergency', 'maternity', 'paternity', 'compassionate', 'unpaid', 'sick', 'hospital')),
  start_date date not null,
  end_date date not null,
  half_day boolean not null default false,
  days numeric(5,1) not null,
  reason text not null default '',
  mc_file_id uuid references app.files(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by uuid references app.staff(id),
  decided_at timestamptz,
  reject_reason text not null default '',
  created_by uuid references app.staff(id),
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index if not exists requests_staff on app.requests (staff_id, start_date);
create index if not exists requests_dates on app.requests (start_date, end_date);

create table if not exists app.holidays (
  id uuid primary key default gen_random_uuid(),
  company_id text references app.companies(id),
  day date not null,
  name text not null
);
create index if not exists holidays_day on app.holidays (day);

create table if not exists app.sessions (
  token text primary key,
  staff_id uuid not null references app.staff(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists app.notices (
  id bigserial primary key,
  staff_id uuid not null references app.staff(id) on delete cascade,
  kind text not null,
  request_id uuid references app.requests(id) on delete cascade,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists app.audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_id uuid references app.staff(id) on delete set null,
  staff_id uuid references app.staff(id) on delete cascade,
  action text not null
);
create index if not exists audit_staff on app.audit (staff_id, at desc);

alter table app.companies enable row level security;
alter table app.staff enable row level security;
alter table app.bands enable row level security;
alter table app.files enable row level security;
alter table app.requests enable row level security;
alter table app.holidays enable row level security;
alter table app.sessions enable row level security;
alter table app.notices enable row level security;
alter table app.audit enable row level security;

-- ---------------------------------------------------------------- helpers (private)

create or replace function app.today() returns date language sql stable as
$$ select (now() at time zone 'Asia/Kuala_Lumpur')::date $$;

create or replace function app.fail(code text) returns void language plpgsql as
$$ begin raise exception '%', code using errcode = 'P0001'; end $$;

-- the signed-in person, or an error
create or replace function app.who(p_token text) returns app.staff
language plpgsql security definer set search_path = app, extensions, public as $$
declare s app.staff;
begin
  select st.* into s from app.sessions se join app.staff st on st.id = se.staff_id
   where se.token = p_token and se.expires_at > now();
  if not found then perform app.fail('E_SESSION'); end if;
  if s.status <> 'active' then perform app.fail('E_SESSION'); end if;
  update app.sessions set expires_at = now() + interval '90 days'
   where token = p_token and expires_at < now() + interval '80 days';
  return s;
end $$;

create or replace function app.is_mgmt(me app.staff) returns boolean language sql immutable as
$$ select me.role in ('owner', 'manager') $$;

-- can "me" manage this staff member? Owners: everyone. Managers: workers of their company, not themselves.
create or replace function app.can_manage(me app.staff, target uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select case
    when me.role = 'owner' then true
    when me.role = 'manager' then exists (select 1 from app.staff t where t.id = target and t.company_id = me.company_id and t.id <> me.id and t.role = 'worker')
    else false end
$$;

create or replace function app.log(actor uuid, target uuid, what text) returns void
language sql security definer set search_path = app, public as
$$ insert into app.audit (actor_id, staff_id, action) values (actor, target, what) $$;

create or replace function app.years_served(s app.staff, on_day date) returns int language sql immutable as
$$ select greatest(0, extract(year from age(on_day, s.start_date))::int) $$;

create or replace function app.balance_kind(k text) returns text language sql immutable as
$$ select case when k in ('annual', 'emergency') then 'annual' when k = 'sick' then 'sick' when k = 'hospital' then 'hospital' else null end $$;

-- working days between two dates for a person: skips their rest days and public holidays
create or replace function app.work_days_between(s app.staff, d1 date, d2 date, half boolean)
returns numeric language sql stable security definer set search_path = app, public as $$
  select case when half then
      (case when exists (select 1 from generate_series(d1, d1, interval '1 day') g
                          where extract(isodow from g)::int = any (s.work_days)
                            and not exists (select 1 from app.holidays h where h.day = g::date and (h.company_id is null or h.company_id = s.company_id)))
            then 0.5 else 0 end)
    else (select count(*)::numeric from generate_series(d1, d2, interval '1 day') g
           where extract(isodow from g)::int = any (s.work_days)
             and not exists (select 1 from app.holidays h where h.day = g::date and (h.company_id is null or h.company_id = s.company_id)))
    end
$$;

-- full-year entitlement from the person's contract bands
create or replace function app.band_days(s app.staff, k text, on_day date) returns numeric
language sql stable security definer set search_path = app, public as $$
  select coalesce((select b.days from app.bands b where b.staff_id = s.id and b.kind = k
                    and b.min_years <= app.years_served(s, on_day) order by b.min_years desc limit 1), 0)
$$;

-- entitlement for a leave year (Jan to Dec). Annual leave is pro-rated for joiners and leavers.
create or replace function app.entitlement(s app.staff, k text, yr int) returns numeric
language plpgsql stable security definer set search_path = app, public as $$
declare
  on_day date := least(app.today(), make_date(yr, 12, 31));
  full_days numeric;
  first_m int := 1; last_m int := 12;
begin
  if k = 'hospital' then return 60; end if;
  if k = 'annual' and s.nationality <> 'Malaysian' then return 0; end if;
  if s.start_date > make_date(yr, 12, 31) then return 0; end if;
  full_days := app.band_days(s, k, on_day);
  if k <> 'annual' then return full_days; end if;
  if extract(year from s.start_date)::int = yr then
    first_m := extract(month from s.start_date)::int + (case when extract(day from s.start_date) > 15 then 1 else 0 end);
  end if;
  if s.left_on is not null and extract(year from s.left_on)::int = yr then
    last_m := extract(month from s.left_on)::int - (case when extract(day from s.left_on) < 15 then 1 else 0 end);
  end if;
  if last_m < first_m then return 0; end if;
  return round(full_days * (last_m - first_m + 1) / 12.0);
end $$;

create or replace function app.used(s app.staff, bk text, yr int) returns numeric
language sql stable security definer set search_path = app, public as $$
  select coalesce(sum(r.days), 0) from app.requests r
   where r.staff_id = s.id and r.status in ('pending', 'approved')
     and extract(year from r.start_date)::int = yr
     and (case when bk = 'hospital' then r.kind in ('sick', 'hospital') else app.balance_kind(r.kind) = bk end)
$$;

create or replace function app.balances(s app.staff, yr int) returns jsonb
language sql stable security definer set search_path = app, public as $$
  select jsonb_build_object(
    'year', yr,
    'annual', jsonb_build_object('total', app.entitlement(s, 'annual', yr), 'used', app.used(s, 'annual', yr), 'left', app.entitlement(s, 'annual', yr) - app.used(s, 'annual', yr)),
    'sick', jsonb_build_object('total', app.entitlement(s, 'sick', yr), 'used', app.used(s, 'sick', yr), 'left', app.entitlement(s, 'sick', yr) - app.used(s, 'sick', yr)),
    'hospital', jsonb_build_object('total', 60, 'used', app.used(s, 'hospital', yr), 'left', 60 - app.used(s, 'hospital', yr))
  )
$$;

create or replace function app.staff_json(s app.staff) returns jsonb
language sql stable security definer set search_path = app, public as $$
  select jsonb_build_object(
    'id', s.id, 'code', s.code, 'name', s.name, 'role', s.role, 'company_id', s.company_id,
    'company', (select c.name from app.companies c where c.id = s.company_id),
    'nationality', s.nationality, 'malaysian', s.nationality = 'Malaysian',
    'start_date', s.start_date, 'years', app.years_served(s, app.today()), 'phone', s.phone, 'work_days', to_jsonb(s.work_days),
    'lang', s.lang, 'status', s.status, 'left_on', s.left_on)
$$;

create or replace function app.request_json(r app.requests) returns jsonb
language sql stable security definer set search_path = app, public as $$
  select to_jsonb(r) - 'decided_by' - 'created_by'
    || jsonb_build_object(
      'decided_by_name', (select name from app.staff where id = r.decided_by),
      'created_by_name', case when r.created_by is distinct from r.staff_id then (select name from app.staff where id = r.created_by) end)
$$;

create or replace function app.check_file(p_mime text, p_data text, max_bytes int) returns int language plpgsql as $$
declare n int;
begin
  if p_mime not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp') then perform app.fail('E_FILE_TYPE'); end if;
  n := (length(p_data) * 3) / 4;
  if n > max_bytes then perform app.fail('E_FILE_BIG'); end if;
  return n;
end $$;

create or replace function app.next_code(p_company text, p_role text) returns text
language plpgsql security definer set search_path = app, public as $$
declare pre text; n int;
begin
  if p_role in ('owner', 'manager') then
    select coalesce(max(substring(code from 4)::int), 0) + 1 into n from app.staff where code ~ '^MG-[0-9]+$';
    return 'MG-' || lpad(n::text, 2, '0');
  end if;
  select code_prefix into pre from app.companies where id = p_company;
  select coalesce(max(substring(code from 4)::int), 0) + 1 into n from app.staff where code ~ ('^' || pre || '-[0-9]+$');
  return pre || '-' || lpad(n::text, 3, '0');
end $$;

create or replace function app.check_secret(p_role text, p_secret text) returns void language plpgsql as $$
begin
  if p_role = 'worker' and p_secret !~ '^[0-9]{6}$' then perform app.fail('E_PIN_FORMAT'); end if;
  if p_role <> 'worker' and length(p_secret) < 8 then perform app.fail('E_PASSWORD_SHORT'); end if;
end $$;

create or replace function app.new_session(p_staff uuid) returns text
language plpgsql security definer set search_path = app, extensions, public as $$
declare t text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  delete from app.sessions where expires_at < now();
  insert into app.sessions (token, staff_id, expires_at) values (t, p_staff, now() + interval '90 days');
  return t;
end $$;

-- ---------------------------------------------------------------- public: sign in

create or replace function public.setup_status() returns jsonb
language sql stable security definer set search_path = app, public as
$$ select jsonb_build_object('needs_setup', not exists (select 1 from app.staff where role = 'owner')) $$;

create or replace function public.setup_first_owner(p_name text, p_password text) returns jsonb
language plpgsql security definer set search_path = app, extensions, public as $$
declare s app.staff;
begin
  perform pg_advisory_xact_lock(4242);
  if exists (select 1 from app.staff where role = 'owner') then perform app.fail('E_ALREADY_SET_UP'); end if;
  if coalesce(trim(p_name), '') = '' then perform app.fail('E_NAME'); end if;
  perform app.check_secret('owner', p_password);
  insert into app.staff (code, name, role, secret_hash)
  values ('MG-01', trim(p_name), 'owner', extensions.crypt(p_password, extensions.gen_salt('bf')))
  returning * into s;
  perform app.log(s.id, s.id, 'Account created');
  return jsonb_build_object('token', app.new_session(s.id), 'code', s.code);
end $$;

create or replace function public.login(p_code text, p_secret text) returns jsonb
language plpgsql security definer set search_path = app, extensions, public as $$
declare s app.staff;
begin
  select * into s from app.staff where upper(code) = upper(trim(p_code));
  if not found then perform pg_sleep(0.5); perform app.fail('E_LOGIN'); end if;
  if s.status <> 'active' then perform app.fail('E_LEFT'); end if;
  if s.locked_until is not null and s.locked_until > now() then perform app.fail('E_LOCKED'); end if;
  if s.secret_hash <> extensions.crypt(coalesce(p_secret, ''), s.secret_hash) then
    update app.staff set failed_attempts = failed_attempts + 1,
      locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else null end
     where id = s.id;
    perform pg_sleep(0.5);
    return jsonb_build_object('error', 'E_LOGIN');
  end if;
  update app.staff set failed_attempts = 0, locked_until = null where id = s.id;
  return jsonb_build_object('token', app.new_session(s.id), 'role', s.role);
end $$;

create or replace function public.logout(p_token text) returns void
language sql security definer set search_path = app, public as
$$ delete from app.sessions where token = p_token $$;

create or replace function public.change_secret(p_token text, p_old text, p_new text) returns void
language plpgsql security definer set search_path = app, extensions, public as $$
declare me app.staff := app.who(p_token);
begin
  if me.secret_hash <> extensions.crypt(coalesce(p_old, ''), me.secret_hash) then perform app.fail('E_LOGIN'); end if;
  perform app.check_secret(me.role, p_new);
  update app.staff set secret_hash = extensions.crypt(p_new, extensions.gen_salt('bf')) where id = me.id;
  delete from app.sessions where staff_id = me.id and token <> p_token;
  perform app.log(me.id, me.id, case when me.role = 'worker' then 'Changed own PIN' else 'Changed own password' end);
end $$;

-- ---------------------------------------------------------------- public: everyone

create or replace function public.me(p_token text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token); yr int := extract(year from app.today())::int;
begin
  return app.staff_json(me) || jsonb_build_object(
    'today', app.today(),
    'balances', case when me.company_id is not null then app.balances(me, yr) end,
    'contract', (select jsonb_build_object('id', f.id, 'name', f.name, 'created_at', f.created_at) from app.files f
                  where f.staff_id = me.id and f.kind = 'contract' order by f.created_at desc limit 1),
    'notices', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'created_at', n.created_at,
                  'request', app.request_json(r)) order by n.created_at desc)
                  from app.notices n join app.requests r on r.id = n.request_id
                  where n.staff_id = me.id and not n.is_read), '[]'::jsonb));
end $$;

create or replace function public.set_lang(p_token text, p_lang text) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token);
begin
  if p_lang not in ('en', 'ms', 'bn', 'my') then perform app.fail('E_INPUT'); end if;
  update app.staff set lang = p_lang where id = me.id;
end $$;

create or replace function public.read_notices(p_token text) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token);
begin update app.notices set is_read = true where staff_id = me.id; end $$;

create or replace function public.my_requests(p_token text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token);
begin
  return coalesce((select jsonb_agg(app.request_json(r) order by r.start_date desc)
    from app.requests r where r.staff_id = me.id and r.start_date >= make_date(extract(year from app.today())::int - 1, 1, 1)), '[]'::jsonb);
end $$;

create or replace function public.holidays(p_token text, p_year int) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'day', h.day, 'name', h.name, 'company_id', h.company_id) order by h.day)
    from app.holidays h where extract(year from h.day)::int = p_year
      and (h.company_id is null or me.role = 'owner' or h.company_id = me.company_id)), '[]'::jsonb);
end $$;

-- preview how many days a request would use
create or replace function public.count_days(p_token text, p_start date, p_end date, p_half boolean, p_staff uuid default null) returns numeric
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token); s app.staff;
begin
  if p_staff is null or p_staff = me.id then s := me;
  else
    if not app.can_manage(me, p_staff) then perform app.fail('E_DENIED'); end if;
    select * into s from app.staff where id = p_staff;
  end if;
  if p_end < p_start then return 0; end if;
  return app.work_days_between(s, p_start, p_end, p_half and p_start = p_end);
end $$;

create or replace function public.apply(p_token text, p_kind text, p_start date, p_end date, p_half boolean, p_reason text,
  p_mc_name text default null, p_mc_mime text default null, p_mc_data text default null, p_for uuid default null) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  me app.staff := app.who(p_token); s app.staff; d numeric; bk text; yr int; fid uuid; r app.requests; sz int;
  on_behalf boolean := p_for is not null and p_for <> me.id;
begin
  if on_behalf then
    if not app.can_manage(me, p_for) then perform app.fail('E_DENIED'); end if;
    select * into s from app.staff where id = p_for;
  else
    s := me;
  end if;
  if s.company_id is null then perform app.fail('E_DENIED'); end if;
  if p_kind not in ('annual', 'emergency', 'maternity', 'paternity', 'compassionate', 'unpaid', 'sick', 'hospital') then perform app.fail('E_INPUT'); end if;
  if s.nationality <> 'Malaysian' and p_kind not in ('sick', 'hospital') then perform app.fail('E_SICK_ONLY'); end if;
  if p_start is null or p_end is null or p_end < p_start then perform app.fail('E_DATES'); end if;
  if extract(year from p_start) <> extract(year from p_end) then perform app.fail('E_YEAR_SPLIT'); end if;
  if p_end - p_start > 120 then perform app.fail('E_DATES'); end if;
  if p_kind in ('sick', 'hospital') and p_start > app.today() then perform app.fail('E_SICK_FUTURE'); end if;
  if p_kind in ('sick', 'hospital') and not on_behalf and p_mc_data is null then perform app.fail('E_MC_NEEDED'); end if;
  if exists (select 1 from app.requests x where x.staff_id = s.id and x.status in ('pending', 'approved')
              and x.start_date <= p_end and x.end_date >= p_start) then perform app.fail('E_OVERLAP'); end if;
  d := case when p_kind in ('maternity') then (p_end - p_start + 1)::numeric
            else app.work_days_between(s, p_start, p_end, coalesce(p_half, false) and p_start = p_end) end;
  if d <= 0 then perform app.fail('E_NO_WORKDAYS'); end if;
  bk := app.balance_kind(p_kind);
  yr := extract(year from p_start)::int;
  if bk is not null and app.entitlement(s, bk, yr) - app.used(s, bk, yr) < d then perform app.fail('E_NOT_ENOUGH'); end if;
  if p_mc_data is not null then
    sz := app.check_file(p_mc_mime, p_mc_data, 3000000);
    insert into app.files (staff_id, kind, name, mime, data, size_bytes, uploaded_by)
    values (s.id, 'mc', coalesce(p_mc_name, 'MC'), p_mc_mime, p_mc_data, sz, me.id) returning id into fid;
  end if;
  insert into app.requests (staff_id, kind, start_date, end_date, half_day, days, reason, mc_file_id, created_by)
  values (s.id, p_kind, p_start, p_end, coalesce(p_half, false) and p_start = p_end, d, left(coalesce(p_reason, ''), 500), fid, me.id)
  returning * into r;
  perform app.log(me.id, s.id, case when on_behalf then 'Submitted for worker: ' else 'Asked for: ' end
    || p_kind || ' ' || to_char(p_start, 'DD Mon') || case when p_end > p_start then ' to ' || to_char(p_end, 'DD Mon') else '' end || ' (' || d || ' days)');
  return app.request_json(r);
end $$;

create or replace function public.cancel_request(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token); r app.requests;
begin
  select * into r from app.requests where id = p_id for update;
  if not found then perform app.fail('E_NOT_FOUND'); end if;
  if r.staff_id = me.id then
    if not (r.status = 'pending' or (r.status = 'approved' and r.start_date > app.today())) then perform app.fail('E_CANT_CANCEL'); end if;
  elsif app.can_manage(me, r.staff_id) then
    if r.status not in ('pending', 'approved') then perform app.fail('E_CANT_CANCEL'); end if;
    insert into app.notices (staff_id, kind, request_id) values (r.staff_id, 'cancelled', r.id);
  else
    perform app.fail('E_DENIED');
  end if;
  update app.requests set status = 'cancelled' where id = r.id;
  perform app.log(me.id, r.staff_id, 'Cancelled: ' || r.kind || ' ' || to_char(r.start_date, 'DD Mon'));
end $$;

create or replace function public.get_file(p_token text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token); f app.files;
begin
  select * into f from app.files where id = p_id;
  if not found then perform app.fail('E_NOT_FOUND'); end if;
  if f.staff_id <> me.id and not app.can_manage(me, f.staff_id) then perform app.fail('E_DENIED'); end if;
  return jsonb_build_object('name', f.name, 'mime', f.mime, 'data', f.data);
end $$;

-- ---------------------------------------------------------------- public: management

create or replace function app.mgmt(p_token text) returns app.staff
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token);
begin
  if not app.is_mgmt(me) then perform app.fail('E_DENIED'); end if;
  return me;
end $$;

create or replace function app.owner(p_token text) returns app.staff
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.who(p_token);
begin
  if me.role <> 'owner' then perform app.fail('E_DENIED'); end if;
  return me;
end $$;

-- staff visible to this manager (owners: all; managers: their company's workers and themselves)
create or replace function app.in_scope(me app.staff, s app.staff, p_company text) returns boolean language sql immutable as $$
  select (me.role = 'owner' or s.company_id = me.company_id)
     and (p_company is null or p_company = 'all' or s.company_id = p_company)
$$;

create or replace function public.m_requests(p_token text, p_company text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.mgmt(p_token);
begin
  return coalesce((select jsonb_agg(app.request_json(r) || jsonb_build_object(
      'staff', app.staff_json(s),
      'can_decide', app.can_manage(me, s.id),
      'left_after', case when app.balance_kind(r.kind) is not null then
          app.entitlement(s, app.balance_kind(r.kind), extract(year from r.start_date)::int) - app.used(s, app.balance_kind(r.kind), extract(year from r.start_date)::int) end,
      'total', case when app.balance_kind(r.kind) is not null then app.entitlement(s, app.balance_kind(r.kind), extract(year from r.start_date)::int) end)
      order by r.start_date)
    from app.requests r join app.staff s on s.id = r.staff_id
    where r.status = 'pending' and app.in_scope(me, s, p_company)), '[]'::jsonb);
end $$;

create or replace function public.decide(p_token text, p_id uuid, p_approve boolean, p_reason text) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.mgmt(p_token); r app.requests;
begin
  select * into r from app.requests where id = p_id for update;
  if not found then perform app.fail('E_NOT_FOUND'); end if;
  if not app.can_manage(me, r.staff_id) then perform app.fail('E_DENIED'); end if;
  if r.status <> 'pending' then perform app.fail('E_ALREADY_DECIDED'); end if;
  if not p_approve and coalesce(trim(p_reason), '') = '' then perform app.fail('E_REASON'); end if;
  update app.requests set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = me.id, decided_at = now(), reject_reason = case when p_approve then '' else left(trim(p_reason), 500) end
   where id = r.id;
  insert into app.notices (staff_id, kind, request_id) values (r.staff_id, case when p_approve then 'approved' else 'rejected' end, r.id);
  perform app.log(me.id, r.staff_id, (case when p_approve then 'Approved: ' else 'Rejected: ' end) || r.kind || ' ' || to_char(r.start_date, 'DD Mon')
    || case when p_approve then '' else ' (' || left(trim(p_reason), 200) || ')' end);
end $$;

create or replace function public.m_calendar(p_token text, p_from date, p_to date, p_company text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.mgmt(p_token);
begin
  return jsonb_build_object(
    'requests', coalesce((select jsonb_agg(app.request_json(r) || jsonb_build_object('name', s.name, 'company_id', s.company_id) order by r.start_date)
      from app.requests r join app.staff s on s.id = r.staff_id
      where r.status in ('pending', 'approved') and r.start_date <= p_to and r.end_date >= p_from and app.in_scope(me, s, p_company)), '[]'::jsonb),
    'holidays', coalesce((select jsonb_agg(jsonb_build_object('day', h.day, 'name', h.name, 'company_id', h.company_id) order by h.day)
      from app.holidays h where h.day between p_from and p_to
        and (h.company_id is null or ((me.role = 'owner' or h.company_id = me.company_id) and (p_company is null or p_company = 'all' or h.company_id = p_company)))), '[]'::jsonb));
end $$;

create or replace function public.m_staff_list(p_token text, p_company text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.mgmt(p_token); yr int := extract(year from app.today())::int;
begin
  return jsonb_build_object(
    'staff', coalesce((select jsonb_agg(app.staff_json(s) || jsonb_build_object('balances', app.balances(s, yr)) order by s.status, s.company_id, s.code)
      from app.staff s where s.company_id is not null and app.in_scope(me, s, p_company)), '[]'::jsonb),
    'management', case when me.role = 'owner' then coalesce((select jsonb_agg(app.staff_json(s) order by s.code)
      from app.staff s where s.role in ('owner', 'manager')), '[]'::jsonb) end);
end $$;

create or replace function public.m_staff_get(p_token text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.mgmt(p_token); s app.staff; yr int := extract(year from app.today())::int;
begin
  select * into s from app.staff where id = p_id;
  if not found or not (me.role = 'owner' or s.id = me.id or app.can_manage(me, s.id)) then perform app.fail('E_DENIED'); end if;
  return app.staff_json(s) || jsonb_build_object(
    'balances', case when s.company_id is not null then app.balances(s, yr) end,
    'bands', coalesce((select jsonb_agg(jsonb_build_object('kind', b.kind, 'min_years', b.min_years, 'days', b.days) order by b.kind, b.min_years)
      from app.bands b where b.staff_id = s.id), '[]'::jsonb),
    'contracts', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'created_at', f.created_at, 'size', f.size_bytes) order by f.created_at desc)
      from app.files f where f.staff_id = s.id and f.kind = 'contract'), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'action', a.action, 'by', (select name from app.staff where id = a.actor_id)) order by a.at desc)
      from (select * from app.audit where staff_id = s.id order by at desc limit 30) a), '[]'::jsonb),
    'requests', coalesce((select jsonb_agg(app.request_json(r) order by r.start_date desc)
      from (select * from app.requests where staff_id = s.id order by start_date desc limit 40) r), '[]'::jsonb),
    'can_edit', me.role = 'owner',
    'can_reset', me.role = 'owner' or app.can_manage(me, s.id));
end $$;

-- create or update a person. Owners only. p jsonb: id?, name, role, company_id, nationality, start_date, phone, work_days, bands[], secret?
create or replace function public.m_staff_save(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, public as $$
declare
  me app.staff := app.owner(p_token); s app.staff; v_role text := coalesce(p->>'role', 'worker');
  v_company text := nullif(p->>'company_id', ''); b jsonb; is_new boolean := (p->>'id') is null;
begin
  if coalesce(trim(p->>'name'), '') = '' then perform app.fail('E_NAME'); end if;
  if v_role not in ('worker', 'manager', 'owner') then perform app.fail('E_INPUT'); end if;
  if v_role <> 'owner' and v_company is null then perform app.fail('E_COMPANY'); end if;
  if v_role = 'owner' then v_company := null; end if;
  if is_new then
    perform app.check_secret(v_role, p->>'secret');
    insert into app.staff (code, name, role, company_id, nationality, start_date, phone, work_days, secret_hash)
    values (app.next_code(v_company, v_role), trim(p->>'name'), v_role, v_company, coalesce(nullif(p->>'nationality', ''), 'Malaysian'),
      coalesce((p->>'start_date')::date, app.today()), coalesce(p->>'phone', ''),
      coalesce((select array_agg(x::int order by x::int) from jsonb_array_elements_text(p->'work_days') x), '{1,2,3,4,5}'),
      extensions.crypt(p->>'secret', extensions.gen_salt('bf')))
    returning * into s;
    perform app.log(me.id, s.id, 'Added as ' || s.code);
  else
    select * into s from app.staff where id = (p->>'id')::uuid for update;
    if not found then perform app.fail('E_NOT_FOUND'); end if;
    if s.id = me.id and v_role <> 'owner' then perform app.fail('E_DENIED'); end if;
    update app.staff set name = trim(p->>'name'), role = v_role, company_id = v_company,
      nationality = coalesce(nullif(p->>'nationality', ''), nationality),
      start_date = coalesce((p->>'start_date')::date, start_date), phone = coalesce(p->>'phone', phone),
      work_days = coalesce((select array_agg(x::int order by x::int) from jsonb_array_elements_text(p->'work_days') x), work_days)
     where id = s.id returning * into s;
    perform app.log(me.id, s.id, 'Details updated');
  end if;
  if p ? 'bands' and s.company_id is not null then
    delete from app.bands where staff_id = s.id;
    for b in select * from jsonb_array_elements(p->'bands') loop
      insert into app.bands (staff_id, kind, min_years, days)
      values (s.id, b->>'kind', (b->>'min_years')::int, (b->>'days')::numeric)
      on conflict (staff_id, kind, min_years) do update set days = excluded.days;
    end loop;
    if not is_new then perform app.log(me.id, s.id, 'Entitlements updated'); end if;
  end if;
  return app.staff_json(s);
end $$;

create or replace function public.m_reset_secret(p_token text, p_id uuid, p_secret text) returns void
language plpgsql security definer set search_path = app, extensions, public as $$
declare me app.staff := app.mgmt(p_token); s app.staff;
begin
  select * into s from app.staff where id = p_id;
  if not found then perform app.fail('E_NOT_FOUND'); end if;
  if not (me.role = 'owner' or app.can_manage(me, s.id)) then perform app.fail('E_DENIED'); end if;
  perform app.check_secret(s.role, p_secret);
  update app.staff set secret_hash = extensions.crypt(p_secret, extensions.gen_salt('bf')), failed_attempts = 0, locked_until = null where id = s.id;
  delete from app.sessions where staff_id = s.id;
  perform app.log(me.id, s.id, case when s.role = 'worker' then 'PIN reset' else 'Password reset' end);
end $$;

create or replace function public.m_set_left(p_token text, p_id uuid, p_left_on date) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.owner(p_token); s app.staff;
begin
  select * into s from app.staff where id = p_id;
  if not found then perform app.fail('E_NOT_FOUND'); end if;
  if s.id = me.id then perform app.fail('E_DENIED'); end if;
  if p_left_on is null then
    update app.staff set status = 'active', left_on = null where id = s.id;
    perform app.log(me.id, s.id, 'Reactivated');
  else
    update app.staff set status = 'left', left_on = p_left_on where id = s.id;
    delete from app.sessions where staff_id = s.id;
    perform app.log(me.id, s.id, 'Marked as left, last day ' || to_char(p_left_on, 'DD Mon YYYY'));
  end if;
end $$;

create or replace function public.m_upload_contract(p_token text, p_id uuid, p_name text, p_mime text, p_data text) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.owner(p_token); sz int;
begin
  if not exists (select 1 from app.staff where id = p_id) then perform app.fail('E_NOT_FOUND'); end if;
  sz := app.check_file(p_mime, p_data, 6000000);
  insert into app.files (staff_id, kind, name, mime, data, size_bytes, uploaded_by) values (p_id, 'contract', left(p_name, 120), p_mime, p_data, sz, me.id);
  perform app.log(me.id, p_id, 'Contract uploaded: ' || left(p_name, 120));
end $$;

create or replace function public.m_holiday_save(p_token text, p_id uuid, p_day date, p_name text, p_company text) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.owner(p_token);
begin
  if p_day is null or coalesce(trim(p_name), '') = '' then perform app.fail('E_INPUT'); end if;
  if p_id is null then
    insert into app.holidays (day, name, company_id) values (p_day, trim(p_name), nullif(p_company, ''));
  else
    update app.holidays set day = p_day, name = trim(p_name), company_id = nullif(p_company, '') where id = p_id;
  end if;
end $$;

create or replace function public.m_holiday_delete(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.owner(p_token);
begin delete from app.holidays where id = p_id; end $$;

-- everything, for the weekly backup download (owners only)
create or replace function public.m_backup(p_token text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare me app.staff := app.owner(p_token);
begin
  perform app.log(me.id, me.id, 'Downloaded a backup');
  return jsonb_build_object(
    'made_at', now(), 'app', 'staff-leave', 'version', 1,
    'companies', (select coalesce(jsonb_agg(to_jsonb(c)), '[]') from app.companies c),
    'staff', (select coalesce(jsonb_agg(to_jsonb(s) - 'secret_hash'), '[]') from app.staff s),
    'bands', (select coalesce(jsonb_agg(to_jsonb(b)), '[]') from app.bands b),
    'requests', (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from app.requests r),
    'holidays', (select coalesce(jsonb_agg(to_jsonb(h)), '[]') from app.holidays h),
    'files', (select coalesce(jsonb_agg(to_jsonb(f)), '[]') from app.files f),
    'audit', (select coalesce(jsonb_agg(to_jsonb(a)), '[]') from app.audit a));
end $$;

-- ---------------------------------------------------------------- permissions

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
revoke execute on all functions in schema public from public;
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in (
             'setup_status', 'setup_first_owner', 'login', 'logout', 'change_secret', 'me', 'set_lang', 'read_notices',
             'my_requests', 'holidays', 'count_days', 'apply', 'cancel_request', 'get_file',
             'm_requests', 'decide', 'm_calendar', 'm_staff_list', 'm_staff_get', 'm_staff_save', 'm_reset_secret',
             'm_set_left', 'm_upload_contract', 'm_holiday_save', 'm_holiday_delete', 'm_backup')
  loop
    if exists (select 1 from pg_roles where rolname = 'anon') then execute 'grant execute on function ' || f || ' to anon'; end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'grant execute on function ' || f || ' to authenticated'; end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
