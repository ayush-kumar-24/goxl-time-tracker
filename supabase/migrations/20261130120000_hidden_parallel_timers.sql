-- =====================================================================
-- Extra parallel timers stay private until the task is done.
-- Apply AFTER 20261130090000_parallel_timers.sql. Additive.
--
-- Applies only to people with max_parallel_timers > 1. For them, everyone
-- else (Super Admins and Founders included) sees:
--   * one ongoing timer: the earliest-started one still running;
--   * time on a task once that task is done;
--   * a timer without a task once it has stopped;
--   * every timer that was started while nothing else was running, as for
--     anyone else.
-- The person always sees all of their own timers.
--
-- A timer is "hidden" when it starts while another of the person's timers is
-- already running. Hidden timers do not move their task to In progress; when
-- the visible timer stops, the next earliest running timer becomes the visible
-- one and its task moves to In progress.
-- =====================================================================
begin;

alter table public.time_entries add column if not exists hidden boolean not null default false;

-- Can people other than the owner see this entry?
create or replace function public.time_entry_public(p_id uuid, p_user uuid, p_task uuid,
                                                    p_started timestamptz, p_ended timestamptz, p_hidden boolean)
returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when not p_hidden then true
    when p_ended is null then not exists (                      -- the earliest running timer is the visible one
      select 1 from public.time_entries o
       where o.user_id = p_user and o.ended_at is null
         and (o.started_at < p_started or (o.started_at = p_started and o.id < p_id)))
    when p_task is null then true                               -- a stopped timer without a task
    else coalesce((select t.status = 'done' from public.tasks t where t.id = p_task), false)
  end;
$$;
revoke all on function public.time_entry_public(uuid, uuid, uuid, timestamptz, timestamptz, boolean) from public, anon;
grant execute on function public.time_entry_public(uuid, uuid, uuid, timestamptz, timestamptz, boolean) to authenticated;

drop policy if exists time_entries_read on public.time_entries;
create policy time_entries_read on public.time_entries for select to authenticated
  using (user_id = auth.uid()
         or ((public.can_see_task(task_id) or (task_id is null and public.is_active()))
             and public.time_entry_public(id, user_id, task_id, started_at, ended_at, hidden)));

-- Moves the task of the person's visible (earliest running) timer to In progress.
create or replace function public.promote_visible_timer(p_user uuid) returns void
language sql security definer set search_path = public as $$
  update public.tasks set status = 'doing'
   where status = 'todo'
     and id = (select task_id from public.time_entries
                where user_id = p_user and ended_at is null
                order by started_at, id limit 1);
$$;
revoke all on function public.promote_visible_timer(uuid) from public, anon, authenticated;

-- When a timer stops, the next one becomes the visible ongoing task.
create or replace function public.time_entries_after_stop() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.ended_at is null and new.ended_at is not null
     and coalesce((select max_parallel_timers from public.profiles where id = new.user_id), 1) > 1 then
    perform public.promote_visible_timer(new.user_id);
  end if;
  return new;
end $$;
drop trigger if exists time_entries_after_stop_trg on public.time_entries;
create trigger time_entries_after_stop_trg after update of ended_at on public.time_entries
  for each row execute function public.time_entries_after_stop();
revoke all on function public.time_entries_after_stop() from public, anon, authenticated;

-- start_timer: unchanged for everyone with one timer. With several, a timer started while
-- another runs is hidden and leaves its task as it is.
create or replace function public.start_timer(p_task uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t public.tasks; new_id uuid; lim int; others int;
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
    select count(*) into others from public.time_entries where user_id = auth.uid() and ended_at is null;
    insert into public.time_entries(task_id, user_id, hidden) values (p_task, auth.uid(), others > 0) returning id into new_id;
    if others = 0 then update public.tasks set status = 'doing' where id = p_task and status = 'todo'; end if;
    return new_id;
  end if;
  update public.time_entries set ended_at = now() where user_id = auth.uid() and ended_at is null;
  update public.tasks set status = 'doing' where id = p_task and status = 'todo';
  insert into public.time_entries(task_id, user_id) values (p_task, auth.uid()) returning id into new_id;
  return new_id;
end $$;

create or replace function public.start_general_timer(p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_note text := btrim(coalesce(p_note, '')); new_id uuid; lim int; others int := 0;
begin
  if not public.is_active() then raise exception 'Your account is not active.'; end if;
  if v_note = '' then raise exception 'Say what you are working on.'; end if;
  if length(v_note) > 200 then raise exception 'Keep the note under 200 characters.'; end if;
  select coalesce(max_parallel_timers, 1) into lim from public.profiles where id = auth.uid();
  if lim <= 1 then
    update public.time_entries set ended_at = now() where user_id = auth.uid() and ended_at is null;
  else
    select count(*) into others from public.time_entries where user_id = auth.uid() and ended_at is null;
  end if;
  insert into public.time_entries(task_id, user_id, note, hidden) values (null, auth.uid(), v_note, others > 0) returning id into new_id;
  return new_id;
end $$;

revoke all on function public.start_timer(uuid), public.start_general_timer(text) from public, anon;
grant execute on function public.start_timer(uuid), public.start_general_timer(text) to authenticated;

commit;
