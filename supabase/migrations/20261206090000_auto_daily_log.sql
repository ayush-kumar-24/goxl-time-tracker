-- =====================================================================
-- Auto daily log at 6:30 PM (India time), for people who switch it on.
-- Apply AFTER the earlier migrations. Additive: nothing is removed.
--
-- At 18:30 Asia/Kolkata, for everyone with auto_daily_log = true:
--   1. every timer still running is stopped at 18:30;
--   2. if they have not submitted a log for today, one is written from
--      today's tracked time (one row per task, like "Fill from my timer")
--      and submitted. A log they already submitted is never touched.
-- Tasks are NOT marked done: only the timers stop.
--
-- Runs from pg_cron when that extension is enabled. The page also asks for
-- it when someone has the app open at 18:30, or opens it later that evening.
-- =====================================================================
begin;

alter table public.profiles add column if not exists auto_daily_log boolean not null default false;

-- Each person turns it on or off for themselves.
create or replace function public.set_auto_daily_log(p_on boolean) returns void
language sql security definer set search_path = public as $$
  update public.profiles set auto_daily_log = coalesce(p_on, false) where id = auth.uid() and status = 'active';
$$;
revoke all on function public.set_auto_daily_log(boolean) from public, anon;
grant execute on function public.set_auto_daily_log(boolean) to authenticated;

-- Closes one person's day. Returns 'submitted', 'stopped' (timers only), or 'skipped'.
-- p_now is only for tests; the schedule and the page always use the real time.
create or replace function public.auto_close_day_for(p_user uuid, p_now timestamptz default now()) returns text
language plpgsql security definer set search_path = public as $$
declare
  tz      constant text := 'Asia/Kolkata';
  v_day   date := (p_now at time zone tz)::date;
  v_from  timestamptz := (v_day::timestamp) at time zone tz;
  v_cut   timestamptz := (v_day::timestamp + time '18:30') at time zone tz;
  v_prof  public.profiles%rowtype;
  v_dept  text;
  v_tasks jsonb;
  v_stop  int;
begin
  select * into v_prof from public.profiles where id = p_user and status = 'active' and auto_daily_log;
  if not found or p_now < v_cut then return 'skipped'; end if;

  update public.time_entries set ended_at = greatest(started_at, v_cut)
   where user_id = p_user and ended_at is null;
  get diagnostics v_stop = row_count;

  if exists (select 1 from public.daily_logs where user_id = p_user and log_date = v_day) then
    return case when v_stop > 0 then 'stopped' else 'skipped' end;
  end if;

  with e as (
    select e.task_id, coalesce(nullif(e.note, ''), 'General work') as note,
           extract(epoch from (least(coalesce(e.ended_at, v_cut), v_cut) - greatest(e.started_at, v_from))) / 3600.0 as hrs
      from public.time_entries e
     where e.user_id = p_user and coalesce(e.ended_at, v_cut) > v_from and e.started_at < v_cut
  ), g as (
    select e.task_id, case when e.task_id is null then e.note end as note, sum(e.hrs) as hrs
      from e group by e.task_id, case when e.task_id is null then e.note end
    having sum(e.hrs) >= 1.0 / 60
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'taskName', coalesce(t.title, g.note),
           'category', '',
           'priority', case when t.priority in ('urgent','high') then 'High' when t.priority = 'low' then 'Low' else 'Medium' end,
           'plannedTime', case when t.id is null then '' else trim(to_char(t.est_hours, 'FM999990.##')) || 'h' end,
           'actualTime', to_char(round(g.hrs::numeric, 1), 'FM999990.0') || 'h',
           'status', case when t.id is null or t.status = 'done' then 'Completed' when t.status = 'doing' then 'In Progress' else 'Not Started' end,
           'percentComplete', case when t.id is null or t.status = 'done' then '100'
                                   else least(95, round(g.hrs / greatest(t.est_hours, 0.1) * 100))::int::text end,
           'deliverable', '', 'blocked', false, 'blockedBy', '', 'blockReason', '', 'impactLevel', 'Medium',
           'waitingSince', '', 'expectedResolution', '', 'link', '') order by g.hrs desc), '[]'::jsonb)
    into v_tasks
    from g left join public.tasks t on t.id = g.task_id;

  if jsonb_array_length(v_tasks) = 0 then
    return case when v_stop > 0 then 'stopped' else 'skipped' end;   -- nothing tracked today: no empty log
  end if;

  -- Department: whatever they chose in their most recent log.
  select payload #>> '{employee,department}' into v_dept from public.daily_logs
   where user_id = p_user order by log_date desc limit 1;

  insert into public.daily_logs(user_id, log_date, payload, submitted_at)
  values (p_user, v_day, jsonb_build_object(
      'employee', jsonb_build_object('name', v_prof.full_name, 'department', coalesce(v_dept, ''), 'role', v_prof.job_title, 'date', to_char(v_day, 'YYYY-MM-DD')),
      'tasks', v_tasks, 'newTasksForOthers', '[]'::jsonb, 'wins', '',
      'challenges', jsonb_build_object('slowedDown', '', 'needsSupport', ''),
      'learnings', jsonb_build_object('learned', '', 'processImprovement', ''),
      'tomorrowPlan', '', 'autoSubmitted', true, 'submittedAt', (extract(epoch from p_now) * 1000)::bigint),
    p_now)
  on conflict (user_id, log_date) do nothing;
  return 'submitted';
end $$;
revoke all on function public.auto_close_day_for(uuid, timestamptz) from public, anon, authenticated;

-- Everyone who switched it on (run by pg_cron).
create or replace function public.auto_close_day() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select id from public.profiles where auto_daily_log and status = 'active' loop
    if public.auto_close_day_for(r.id) = 'submitted' then n := n + 1; end if;
  end loop;
  return n;
end $$;
revoke all on function public.auto_close_day() from public, anon, authenticated;

-- The page's backup: a person can close only their own day, and only after 18:30.
create or replace function public.auto_close_my_day() returns text
language sql security definer set search_path = public as $$
  select public.auto_close_day_for(auth.uid());
$$;
revoke all on function public.auto_close_my_day() from public, anon;
grant execute on function public.auto_close_my_day() to authenticated;

commit;

-- 18:30 India time = 13:00 UTC. Needs pg_cron (Supabase: Database > Extensions > pg_cron).
do $cron$
begin
  begin create extension if not exists pg_cron; exception when others then null; end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin perform cron.unschedule('auto-daily-log'); exception when others then null; end;
    perform cron.schedule('auto-daily-log', '0 13 * * *', 'select public.auto_close_day()');
  end if;
end $cron$;
