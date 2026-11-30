-- Ryder Cup trip admin: trip details, money paid out, rooms and lifts.
-- The whole committee (or anyone marked trips admin) manages the trip
-- and sees everyone's payments; a member still only ever sees their own.

create or replace function public.is_trip_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                  where m.profile_id = auth.uid() and m.status = 'approved'
                    and (m.role = 'committee' or m.trips_admin));
$$;
grant execute on function public.is_trip_admin() to authenticated;

-- Committee joins the trips admin on the payments ledger (policies OR together).
create policy "Committee manages payment entries" on public.payment_entries
  for all to authenticated using (is_trip_admin()) with check (is_trip_admin());

-- What the trip is: shown to members (no money totals in here).
create table if not exists public.trip_details (
  event_id      uuid primary key references public.events(id) on delete cascade,
  end_date      date,
  deposit       numeric(10,2),
  balance_due   date,
  accommodation text,
  itinerary     text,
  member_notes  text,
  updated_at    timestamptz not null default now(),
  updated_by    uuid default auth.uid()
);
alter table public.trip_details enable row level security;
create policy "Members read trip details" on public.trip_details for select to authenticated using (is_approved_member());
create policy "Trip admin manages trip details" on public.trip_details for all to authenticated using (is_trip_admin()) with check (is_trip_admin());

-- The trip's own money: who's holding the cash, private notes. Committee only.
create table if not exists public.trip_money (
  event_id    uuid primary key references public.events(id) on delete cascade,
  cash_holder text,
  admin_notes text,
  updated_at  timestamptz not null default now()
);
alter table public.trip_money enable row level security;
create policy "Trip admin manages trip money" on public.trip_money for all to authenticated using (is_trip_admin()) with check (is_trip_admin());

-- Money paid out of the trip pot (venue deposit, trophies...). Committee only.
create table if not exists public.trip_expenses (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.events(id) on delete cascade,
  amount      numeric(10,2) not null check (amount > 0),
  spent_on    date not null default current_date,
  description text not null,
  paid_to     text,
  recorded_by uuid default auth.uid() references public.profiles(id),
  created_at  timestamptz not null default now()
);
alter table public.trip_expenses enable row level security;
create policy "Trip admin manages trip expenses" on public.trip_expenses for all to authenticated using (is_trip_admin()) with check (is_trip_admin());

-- Rooms and lifts: everyone on the society can see who's with who.
create table if not exists public.trip_rooms (
  id         uuid primary key default gen_random_uuid(),
  event_id   uuid not null references public.events(id) on delete cascade,
  name       text not null,
  notes      text,
  player_ids uuid[] not null default '{}',
  position   integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.trip_rooms enable row level security;
create policy "Members read rooms" on public.trip_rooms for select to authenticated using (is_approved_member());
create policy "Trip admin manages rooms" on public.trip_rooms for all to authenticated using (is_trip_admin()) with check (is_trip_admin());

create table if not exists public.trip_lifts (
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null references public.events(id) on delete cascade,
  driver_id     uuid references public.players(id) on delete set null,
  seats         integer,
  leaving       text,
  notes         text,
  passenger_ids uuid[] not null default '{}',
  position      integer not null default 0,
  created_at    timestamptz not null default now()
);
alter table public.trip_lifts enable row level security;
create policy "Members read lifts" on public.trip_lifts for select to authenticated using (is_approved_member());
create policy "Trip admin manages lifts" on public.trip_lifts for all to authenticated using (is_trip_admin()) with check (is_trip_admin());

-- ---------- Trip to-dos (applied as migration trip_todos) ----------
-- trip_tasks, trip_task_assignees, my_trip_task(), set_my_trip_task_status(),
-- and a trigger that calls push-notify { type: "todo" } when someone is
-- given a to-do (app notification + email). See the migration for the SQL.
