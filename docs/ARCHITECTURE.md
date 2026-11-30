# Architecture

- **Front-end:** one static `index.html` (vanilla JS). No build. Served from Vercel at `/team`.
- **Backend:** Supabase (Postgres, Auth, Storage, Realtime). The browser holds only the publishable key.
- **Security lives in the database.** Row Level Security decides who can read or write each row. Multi-step actions (start timer, complete task, approve lead, change role) are server-side functions, so a hand-made request cannot skip the rules.
- **Realtime:** chat, tasks, timers and lead suggestions are published so boards update live.
- **Files:** private Storage bucket `project-docs`, path `<project_id>/<uuid>-<file name>`. Access follows project access. Previews of text files use `docs.preview_text`.
- **Work Intelligence Engine:** daily logs stored as JSON in `daily_logs.payload`. Analytics are computed in the browser from logs + tasks. The executive summary is rule-based in the demo; the original reference called the Claude API. If you want that, call it from a Supabase Edge Function, never from the browser.

## Paused work comes back on its own

Nothing is lost when somebody pauses a timer. Each pause saves a time entry, and the page works
out from those entries what the person started and has not finished: a task they logged time on
that is not marked done, or general work (a note, no task) they were tracking. That list is shown
on the Overview, on the Time screen and in the start panel, and the newest one sits in the top bar
behind a **Resume** button, on every screen, whenever no timer is running. Resuming starts a new
timer on the same task, or general work under the same note, so the hours keep adding up under one
name. A task leaves the list the moment it is marked done; a task that became blocked stays on the
list but says what it waits on instead of offering Resume.

The list each person sees is their own, private timers included. Everything other people see is
worked out from the time entries the viewer may read, so a timer kept private by the
parallel-timers rule stays private here: its task carries no **Paused** chip on the board.

This is read-only front-end work on top of the existing timers: no table, function or permission
was added. General work has nothing to mark done, so "Finished" hides such an item for that person
on that device (`localStorage`, key `goxl_fin_<user id>`); it reappears if they track the same note
again later. Real mode loads the most recent 1000 time entries, so work paused long ago and never
touched since can fall off the list.

Covered by `tests/e2e/resume.cjs`.

## Decisions already made
- Hosting: Vercel (Netlify also works with the same folder).
- Project-lead suggestions: Project Admin, PM (and Super Admin) suggest; **Founder or Super Admin approve**.
- Task dependencies are open to everyone who can see the task; loops are refused by a database trigger.
