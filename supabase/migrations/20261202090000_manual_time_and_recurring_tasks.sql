-- =====================================================================
-- Two features the conversational assistant needs, useful on their own:
--
--   1. Manual time entries. Until now time could only come from a live
--      timer, so "log two hours on X yesterday" had nowhere to go.
--      New: time_entries.source ('timer' | 'manual'), log_time() and
--      delete_time_entry().
--
--   2. Repeating tasks. A plan like "stand-up every weekday" had to be
--      typed in by hand every day. New: task_recurrences, and
--      materialise_recurring_tasks() which creates that day's tasks.
--      It is idempotent, so running it twice changes nothing, and it is
--      driven by pg_cron where that extension exists; the app may also
--      call it on load as a fallback.
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Manual time
-- ---------------------------------------------------------------------
alter table public.time_entries add column if not exists source text not null default 'timer';
alter table public.time_entries drop constraint if exists time_entries_source_check;
alter table public.time_entries add constraint time_entries_source_check
  check (source in ('timer', 'manual'));

-- A manual entry may be recorded against a task that is already done or
-- blocked: it describes work that has happened, not work starting now.
create or replace function public.time_entry_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare st text;
begin
  if new.source = 'manual' then return new; end if;
  if new.task_id is null then return new; end if;
  select status into st from public.tasks where id = new.task_id;
  if st = 'done' then raise exception 'This task is already done.'; end if;
  if public.open_dependency_count(new.task_id) > 0 then raise exception 'This task is blocked by an unfinished dependency.'; end if;
  return new;
end $$;

-- Records time that was already spent. Never touches a running timer.
create or replace function public.log_time(p_task uuid, p_note text, p_start timestamptz, p_minutes int)
  returns uuid
language plpgsql security definer set search_path = public as $$
declare v_note text := btrim(coalesce(p_note, '')); t public.tasks; new_id uuid; v_end timestamptz;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  if p_task is null and v_note = '' then raise exception 'Say which task this time is for, or what you were doing.'; end if;
  if length(v_note) > 200 then raise exception 'Keep the note under 200 characters.'; end if;
  if p_minutes is null or p_minutes < 1 then raise exception 'Say how long the work took.'; end if;
  if p_minutes > 1440 then raise exception 'A single entry cannot be longer than 24 hours. Split it across days.'; end if;
  if p_start is null then raise exception 'Say when the work started.'; end if;
  v_end := p_start + make_interval(mins => p_minutes);
  if v_end > now() + interval '1 minute' then raise exception 'Time can only be logged for work that has already happened.'; end if;
  if p_start < now() - interval '60 days' then raise exception 'Time can only be logged for the last 60 days.'; end if;
  if p_task is not null then
    select * into t from public.tasks where id = p_task;
    if not found or not public.can_see_project(t.project_id) then raise exception 'Task not found.'; end if;
  end if;
  insert into public.time_entries(task_id, user_id, note, started_at, ended_at, source)
    values (p_task, auth.uid(), v_note, p_start, v_end, 'manual')
    returning id into new_id;
  return new_id;
end $$;

-- Removes one of your own entries (a mis-logged timer or a wrong manual entry).
create or replace function public.delete_time_entry(p_entry uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e public.time_entries;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  select * into e from public.time_entries where id = p_entry;
  if not found or e.user_id <> auth.uid() then raise exception 'That time entry is not yours.'; end if;
  if e.ended_at is null then raise exception 'That timer is still running. Pause it first.'; end if;
  delete from public.time_entries where id = p_entry;
end $$;

revoke all on function public.log_time(uuid, text, timestamptz, int), public.delete_time_entry(uuid) from public, anon;
grant execute on function public.log_time(uuid, text, timestamptz, int), public.delete_time_entry(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 2. Repeating tasks
-- ---------------------------------------------------------------------
create table if not exists public.task_recurrences (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  title       text not null check (length(btrim(title)) > 0),
  description text not null default '',
  assignee_id uuid references public.profiles(id) on delete set null,
  priority    text not null default 'medium' check (priority in ('urgent','high','medium','low')),
  est_hours   numeric not null default 1 check (est_hours > 0),
  pattern     text not null check (pattern in ('daily','weekdays','weekly')),
  -- for pattern 'weekly': which days, 0 = Sunday .. 6 = Saturday
  days_of_week smallint[] not null default '{}',
  starts_on   date not null default current_date,
  ends_on     date,
  active      boolean not null default true,
  last_run_on date,
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on),
  check (pattern <> 'weekly' or array_length(days_of_week, 1) between 1 and 7)
);
create index if not exists task_recurrences_project_idx on public.task_recurrences(project_id);

-- Which task came from which recurrence, and one task per recurrence per day.
alter table public.tasks add column if not exists recurrence_id uuid references public.task_recurrences(id) on delete set null;
create unique index if not exists tasks_one_per_recurrence_day
  on public.tasks(recurrence_id, due_date) where recurrence_id is not null;

alter table public.task_recurrences enable row level security;

drop policy if exists task_recurrences_read on public.task_recurrences;
create policy task_recurrences_read on public.task_recurrences for select to authenticated
  using (public.can_see_project(project_id));
-- Anyone on the project may set up a repeat for themselves; repeating work for
-- someone else needs the same permission as creating their tasks by hand.
drop policy if exists task_recurrences_insert on public.task_recurrences;
create policy task_recurrences_insert on public.task_recurrences for insert to authenticated
  with check (public.can_see_project(project_id) and created_by = auth.uid()
              and (assignee_id = auth.uid() or public.has_perm('addTask')));
drop policy if exists task_recurrences_update on public.task_recurrences;
create policy task_recurrences_update on public.task_recurrences for update to authenticated
  using (public.can_see_project(project_id)) with check (public.can_see_project(project_id));
drop policy if exists task_recurrences_delete on public.task_recurrences;
create policy task_recurrences_delete on public.task_recurrences for delete to authenticated
  using (public.can_see_project(project_id));

grant select, insert, delete on public.task_recurrences to authenticated;
revoke update on public.task_recurrences from authenticated, anon;
grant update (title, description, assignee_id, priority, est_hours, pattern, days_of_week, starts_on, ends_on, active)
  on public.task_recurrences to authenticated;
-- recurrence_id on tasks is written by the materialiser only, never by hand.
revoke insert, update on public.tasks from authenticated, anon;
grant insert (project_id, title, description, assignee_id, priority, est_hours, due_date, created_by)
  on public.tasks to authenticated;
grant update (title, description, est_hours, priority, due_date, assignee_id)
  on public.tasks to authenticated;

create or replace function public.recurrence_due_on(p_pattern text, p_days smallint[], p_date date) returns boolean
language sql immutable set search_path = public as $$
  select case p_pattern
    when 'daily'    then true
    when 'weekdays' then extract(isodow from p_date) between 1 and 5
    when 'weekly'   then extract(dow from p_date)::smallint = any(p_days)
    else false end;
$$;

-- Creates the tasks due on p_date. Safe to run many times: the unique index
-- means a second run inserts nothing. One bad recurrence (an assignee who left
-- the project, say) is skipped without stopping the others.
create or replace function public.materialise_recurring_tasks(p_date date default current_date) returns integer
language plpgsql security definer set search_path = public as $$
declare r public.task_recurrences; made int := 0;
begin
  for r in select * from public.task_recurrences
            where active and starts_on <= p_date and (ends_on is null or ends_on >= p_date)
            order by created_at
  loop
    if not public.recurrence_due_on(r.pattern, r.days_of_week, p_date) then continue; end if;
    begin
      insert into public.tasks(project_id, title, description, assignee_id, priority, est_hours, due_date, created_by, recurrence_id)
        values (r.project_id, r.title, r.description, r.assignee_id, r.priority, r.est_hours, p_date, r.created_by, r.id);
      made := made + 1;
    exception when unique_violation then
      null;                       -- already created for this day
    when others then
      continue;                   -- a recurrence that can no longer be used is skipped
    end;
    update public.task_recurrences set last_run_on = p_date where id = r.id;
  end loop;
  return made;
end $$;

revoke all on function public.materialise_recurring_tasks(date) from public, anon;
grant execute on function public.materialise_recurring_tasks(date) to authenticated;
grant execute on function public.recurrence_due_on(text, smallint[], date) to authenticated;

-- Run it nightly where pg_cron is installed (Supabase: enable the extension first).
-- 18:35 UTC is 00:05 in India, so each day's tasks exist before the day starts there.
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin perform cron.unschedule('materialise-recurring-tasks'); exception when others then null; end;
    perform cron.schedule('materialise-recurring-tasks', '35 18 * * *', 'select public.materialise_recurring_tasks(current_date + 1)');
  end if;
end $cron$;

commit;
