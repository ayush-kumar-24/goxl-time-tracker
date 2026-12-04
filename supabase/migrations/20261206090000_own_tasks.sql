-- =====================================================================
-- Everyone adds their own work.
--
-- Creating a task needed the 'addTask' permission, so a member had to ask
-- a lead to write down what they were about to do — and a timer only runs
-- on a task, so they could not start working either.
--
-- Now anyone who can see a project may create a task in it **for
-- themselves**. Creating one for somebody else still needs 'addTask', and
-- the assignee guard still refuses anyone inactive or without access.
-- Timers were never gated: start_timer only asks that the account is
-- active and the task is visible, unfinished and unblocked.
-- =====================================================================
begin;

alter policy tasks_insert on public.tasks
  with check (public.can_see_project(project_id)
              and created_by = auth.uid()
              and (assignee_id = auth.uid() or public.has_perm('addTask')));

commit;
