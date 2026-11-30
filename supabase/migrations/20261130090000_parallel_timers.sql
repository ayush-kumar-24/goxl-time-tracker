-- =====================================================================
-- Several timers at once, for chosen people only.
-- Apply AFTER the general-timer migration. Additive: nothing is removed
-- except the old "one running timer per person" index, which is replaced
-- by a rule that reads each person's limit.
--
-- profiles.max_parallel_timers: 1 (default, everyone) up to 3.
--   1  = as before: starting a timer stops the running one.
--   2-3 = starting a timer keeps the others running, up to this many.
-- There is no screen or function to change it. Set it in the SQL editor:
--   update public.profiles set max_parallel_timers = 3 where lower(email) = lower('person@example.com');
-- People cannot change it themselves (profiles allows direct updates only to
-- full_name and job_title).
--
-- Hours: every timer is its own time entry with its own duration. Each task
-- gets the full time of its timer, and personal and team totals add up all
-- timers, so parallel timers each count in full.
-- =====================================================================
begin;

alter table public.profiles add column if not exists max_parallel_timers int not null default 1;
alter table public.profiles drop constraint if exists profiles_max_parallel_timers_range;
alter table public.profiles add constraint profiles_max_parallel_timers_range
  check (max_parallel_timers between 1 and 3);

-- One running timer per person per task (instead of one per person).
drop index if exists public.time_entries_one_running;
create unique index if not exists time_entries_one_running_per_task
  on public.time_entries(user_id, task_id) where ended_at is null and task_id is not null;

-- Never more running timers than the person's limit.
-- The advisory lock makes two simultaneous starts by the same person wait for each other.
-- Runs with the caller's rights. A direct insert from the app (role authenticated or anon) is
-- left for Row Level Security to refuse, so its usual message is kept; inside start_timer and
-- start_general_timer (which run as the owner) the limit applies.
create or replace function public.time_entries_limit_guard() returns trigger
language plpgsql set search_path = public as $$
declare lim int; running int;
begin
  if new.ended_at is not null or current_user in ('authenticated', 'anon') then return new; end if;
  perform pg_advisory_xact_lock(hashtext('timers:' || new.user_id::text));
  select coalesce(max_parallel_timers, 1) into lim from public.profiles where id = new.user_id;
  select count(*) into running from public.time_entries
   where user_id = new.user_id and ended_at is null and id <> new.id;
  if running >= coalesce(lim, 1) then
    if coalesce(lim, 1) = 1 then raise exception 'You already have a timer running.';
    else raise exception 'You can run at most % timers at once. Pause one first.', lim; end if;
  end if;
  return new;
end $$;
drop trigger if exists time_entries_limit_trg on public.time_entries;
create trigger time_entries_limit_trg before insert on public.time_entries
  for each row execute function public.time_entries_limit_guard();

-- Starts a timer on a task. With a limit of 1 the running timer stops first, as before.
-- With a higher limit the others keep running; starting a task that is already running does nothing.
create or replace function public.start_timer(p_task uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t public.tasks; new_id uuid; lim int;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  select * into t from public.tasks where id = p_task;
  if not found or not public.can_see_project(t.project_id) then raise exception 'Task not found.'; end if;
  if t.status = 'done' then raise exception 'This task is already done.'; end if;
  if public.open_dependency_count(p_task) > 0 then raise exception 'This task is blocked by an unfinished dependency.'; end if;
  select coalesce(max_parallel_timers, 1) into lim from public.profiles where id = auth.uid();
  if lim > 1 then
    select id into new_id from public.time_entries
     where user_id = auth.uid() and task_id = p_task and ended_at is null;
    if found then return new_id; end if;
  else
    update public.time_entries set ended_at = now() where user_id = auth.uid() and ended_at is null;
  end if;
  update public.tasks set status = 'doing' where id = p_task and status = 'todo';
  insert into public.time_entries(task_id, user_id) values (p_task, auth.uid()) returning id into new_id;
  return new_id;
end $$;

-- Starts a timer with no task, under the same rule.
create or replace function public.start_general_timer(p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_note text := btrim(coalesce(p_note, '')); new_id uuid; lim int;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  if v_note = '' then raise exception 'Say what you are working on.'; end if;
  if length(v_note) > 200 then raise exception 'Keep the note under 200 characters.'; end if;
  select coalesce(max_parallel_timers, 1) into lim from public.profiles where id = auth.uid();
  if lim <= 1 then
    update public.time_entries set ended_at = now() where user_id = auth.uid() and ended_at is null;
  end if;
  insert into public.time_entries(task_id, user_id, note) values (null, auth.uid(), v_note) returning id into new_id;
  return new_id;
end $$;

-- Stops one of my own running timers. stop_timer() still stops all of them.
create or replace function public.stop_timer_entry(p_entry uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.time_entries set ended_at = now()
   where id = p_entry and user_id = auth.uid() and ended_at is null;
  if not found then raise exception 'That timer is not running.'; end if;
end $$;

revoke all on function public.time_entries_limit_guard() from public, anon, authenticated;
revoke all on function public.start_timer(uuid), public.start_general_timer(text), public.stop_timer_entry(uuid) from public, anon;
grant execute on function public.start_timer(uuid), public.start_general_timer(text), public.stop_timer_entry(uuid) to authenticated;

commit;
