-- =====================================================================
-- Tasks are now open to every member of the project.
-- Before: only the assignee, or someone with the 'reassign' / 'setPriority'
-- permission, could change a task; only a Founder or Super Admin could
-- delete one; only the assignee or a manager could complete or reopen it.
-- Now: anyone who can see the project can rename, edit, complete, reopen
-- and delete its tasks. Reading is unchanged, creating a task still needs
-- the 'addTask' permission, and nobody gains access to a new project.
--
-- Note: deleting a task deletes its time entries and dependency links with
-- it (on delete cascade), so the logged hours disappear from reports too.
-- =====================================================================
begin;

-- Row Level Security -------------------------------------------------
alter policy tasks_update on public.tasks
  using (public.can_see_project(project_id))
  with check (public.can_see_project(project_id));

alter policy tasks_delete on public.tasks
  using (public.can_see_project(project_id));

grant delete on public.tasks to authenticated;

-- Priority, due date and assignee no longer need their own permission.
-- The function stays so the trigger keeps a home for future rules.
create or replace function public.tasks_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  return new;
end $$;

-- Completing a task: any member of the project.
create or replace function public.complete_task(p_task uuid) returns setof uuid
language plpgsql security definer set search_path = public as $$
declare t public.tasks;
begin
  select * into t from public.tasks where id = p_task;
  if not found or not public.can_see_project(t.project_id) then raise exception 'Task not found.'; end if;
  update public.time_entries set ended_at = now() where task_id = p_task and ended_at is null;
  update public.tasks set status = 'done', done_at = now() where id = p_task;
  return query
    select d.task_id from public.task_dependencies d
    join public.tasks x on x.id = d.task_id
    where d.depends_on_id = p_task and x.status = 'todo' and public.open_dependency_count(d.task_id) = 0;
end $$;

-- Reopening a task: any member of the project.
create or replace function public.reopen_task(p_task uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t public.tasks;
begin
  select * into t from public.tasks where id = p_task;
  if not found or not public.can_see_project(t.project_id) then raise exception 'Task not found.'; end if;
  if t.status <> 'done' then raise exception 'This task is not done.'; end if;
  update public.tasks set status = 'todo', done_at = null where id = p_task;
end $$;

commit;
