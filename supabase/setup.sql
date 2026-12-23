-- Bank of Dad: database setup
-- Safe to run inside a shared Supabase project (e.g. MoveWell).
-- Everything here is prefixed "bod_" and touches nothing else.
-- Safe to run more than once.

-- ---------- Helper functions ----------
create or replace function public.bod_my_email()
returns text language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

-- ---------- Family members ----------
create table if not exists public.bod_members (
  email      text primary key check (email = lower(email)),
  name       text not null,
  role       text not null check (role in ('parent','kid','family')),
  created_at timestamptz not null default now()
);
alter table public.bod_members enable row level security;
-- Allow "family" (wider family who only use Trips) on existing installs too.
alter table public.bod_members drop constraint if exists bod_members_role_check;
alter table public.bod_members add constraint bod_members_role_check check (role in ('parent','kid','family'));

create or replace function public.bod_my_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.bod_members where email = public.bod_my_email()
$$;

create or replace function public.bod_is_parent()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.bod_my_role() = 'parent', false)
$$;

create or replace function public.bod_is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select public.bod_my_role() is not null
$$;

-- Parents and kids: the household who use expenses, cabana and taxi.
create or replace function public.bod_is_household()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.bod_my_role() in ('parent','kid'), false)
$$;

-- The very first person to open the app becomes a parent.
create or replace function public.bod_claim_first_parent(p_name text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if public.bod_my_email() = '' then
    raise exception 'Not signed in';
  end if;
  if not exists (select 1 from public.bod_members) then
    insert into public.bod_members (email, name, role)
    values (public.bod_my_email(), coalesce(nullif(trim(p_name), ''), 'Parent'), 'parent');
  end if;
  return public.bod_my_role();
end $$;

drop policy if exists bod_members_select on public.bod_members;
create policy bod_members_select on public.bod_members
  for select to authenticated using (public.bod_is_member());
drop policy if exists bod_members_write on public.bod_members;
create policy bod_members_write on public.bod_members
  for all to authenticated using (public.bod_is_parent()) with check (public.bod_is_parent());

-- ---------- Expenses ----------
create table if not exists public.bod_expenses (
  id           uuid primary key default gen_random_uuid(),
  kid_email    text not null references public.bod_members(email) on delete cascade,
  description  text not null,
  amount       numeric(10,2) not null check (amount > 0),
  spent_on     date not null default current_date,
  receipt_path text,
  status       text not null default 'pending' check (status in ('pending','approved','declined')),
  parent_note  text,
  decided_by   text,
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);
alter table public.bod_expenses enable row level security;

drop policy if exists bod_expenses_select on public.bod_expenses;
create policy bod_expenses_select on public.bod_expenses for select to authenticated
  using (public.bod_is_parent() or kid_email = public.bod_my_email());
drop policy if exists bod_expenses_insert on public.bod_expenses;
create policy bod_expenses_insert on public.bod_expenses for insert to authenticated
  with check (public.bod_is_household() and kid_email = public.bod_my_email() and status = 'pending');
drop policy if exists bod_expenses_update on public.bod_expenses;
create policy bod_expenses_update on public.bod_expenses for update to authenticated
  using (public.bod_is_parent()) with check (public.bod_is_parent());
drop policy if exists bod_expenses_delete on public.bod_expenses;
create policy bod_expenses_delete on public.bod_expenses for delete to authenticated
  using (public.bod_is_parent() or (kid_email = public.bod_my_email() and status = 'pending'));

-- ---------- Cabana bookings (one row per date and slot) ----------
create table if not exists public.bod_cabana (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null default gen_random_uuid(),
  booked_by  text not null references public.bod_members(email) on delete cascade,
  booked_on  date not null,
  slot       text not null check (slot in ('day','night')),
  purpose    text not null check (purpose in ('sleepover','trainer','other')),
  note       text,
  status     text not null default 'pending' check (status in ('pending','approved','declined')),
  created_at timestamptz not null default now()
);
create unique index if not exists bod_cabana_no_double
  on public.bod_cabana (booked_on, slot) where status <> 'declined';
alter table public.bod_cabana enable row level security;

drop policy if exists bod_cabana_select on public.bod_cabana;
create policy bod_cabana_select on public.bod_cabana for select to authenticated
  using (public.bod_is_household());
drop policy if exists bod_cabana_insert on public.bod_cabana;
create policy bod_cabana_insert on public.bod_cabana for insert to authenticated
  with check (public.bod_is_household() and booked_by = public.bod_my_email()
              and (public.bod_is_parent() or status = 'pending'));
drop policy if exists bod_cabana_update on public.bod_cabana;
create policy bod_cabana_update on public.bod_cabana for update to authenticated
  using (public.bod_is_parent()) with check (public.bod_is_parent());
drop policy if exists bod_cabana_delete on public.bod_cabana;
create policy bod_cabana_delete on public.bod_cabana for delete to authenticated
  using (public.bod_is_parent() or (booked_by = public.bod_my_email() and status = 'pending'));

-- ---------- Dad's Taxi ----------
create table if not exists public.bod_taxi (
  id          uuid primary key default gen_random_uuid(),
  kid_email   text not null references public.bod_members(email) on delete cascade,
  ride_date   date not null,
  ride_time   time not null,
  pickup      text not null,
  dropoff     text not null,
  notes       text,
  status      text not null default 'pending' check (status in ('pending','accepted','declined')),
  driver_note text,
  decided_by  text,
  created_at  timestamptz not null default now()
);
alter table public.bod_taxi enable row level security;

drop policy if exists bod_taxi_select on public.bod_taxi;
create policy bod_taxi_select on public.bod_taxi for select to authenticated
  using (public.bod_is_parent() or kid_email = public.bod_my_email());
drop policy if exists bod_taxi_insert on public.bod_taxi;
create policy bod_taxi_insert on public.bod_taxi for insert to authenticated
  with check (public.bod_is_household() and kid_email = public.bod_my_email() and status = 'pending');
drop policy if exists bod_taxi_update on public.bod_taxi;
create policy bod_taxi_update on public.bod_taxi for update to authenticated
  using (public.bod_is_parent()) with check (public.bod_is_parent());
drop policy if exists bod_taxi_delete on public.bod_taxi;
create policy bod_taxi_delete on public.bod_taxi for delete to authenticated
  using (public.bod_is_parent() or (kid_email = public.bod_my_email() and status = 'pending'));

-- ---------- Receipt photos (private storage bucket) ----------
insert into storage.buckets (id, name, public)
values ('bod-receipts', 'bod-receipts', false)
on conflict (id) do nothing;

-- Files are stored as <email>/<filename>
drop policy if exists bod_receipts_select on storage.objects;
create policy bod_receipts_select on storage.objects for select to authenticated
  using (bucket_id = 'bod-receipts'
         and (public.bod_is_parent() or (storage.foldername(name))[1] = public.bod_my_email()));
drop policy if exists bod_receipts_insert on storage.objects;
create policy bod_receipts_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'bod-receipts' and public.bod_is_household()
              and (storage.foldername(name))[1] = public.bod_my_email());
drop policy if exists bod_receipts_delete on storage.objects;
create policy bod_receipts_delete on storage.objects for delete to authenticated
  using (bucket_id = 'bod-receipts'
         and (public.bod_is_parent() or (storage.foldername(name))[1] = public.bod_my_email()));

-- ---------- Trips (holiday planner) ----------
-- One row per trip. The planner's settings live in "data". Everyone in the family can see trips;
-- parents, plus anyone listed in "editors", can change them.
create table if not exists public.bod_trips (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  data       jsonb not null default '{}'::jsonb,
  editors    text[] not null default '{}',
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.bod_trips enable row level security;

drop policy if exists bod_trips_select on public.bod_trips;
create policy bod_trips_select on public.bod_trips for select to authenticated
  using (public.bod_is_member());
drop policy if exists bod_trips_insert on public.bod_trips;
create policy bod_trips_insert on public.bod_trips for insert to authenticated
  with check (public.bod_is_parent());
drop policy if exists bod_trips_update on public.bod_trips;
create policy bod_trips_update on public.bod_trips for update to authenticated
  using (public.bod_is_parent() or public.bod_my_email() = any(editors))
  with check (public.bod_is_parent() or public.bod_my_email() = any(editors));
drop policy if exists bod_trips_delete on public.bod_trips;
create policy bod_trips_delete on public.bod_trips for delete to authenticated
  using (public.bod_is_parent());

grant execute on function public.bod_my_email(), public.bod_my_role(), public.bod_is_parent(),
  public.bod_is_member(), public.bod_is_household(), public.bod_claim_first_parent(text) to authenticated;

-- Let signed-in users reach these tables (the rules above still decide what each person sees).
grant select, insert, update, delete on public.bod_members, public.bod_expenses, public.bod_cabana, public.bod_taxi, public.bod_trips to authenticated;
