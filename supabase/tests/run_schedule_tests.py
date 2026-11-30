"""Manual time entries and repeating tasks.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_schedule_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
import sys, uuid, psycopg2
conn = psycopg2.connect(sys.argv[1]); conn.autocommit = True
cur = conn.cursor(); fails = 0
def as_user(uid):
    cur.execute("reset role"); cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (str(uid),)); cur.execute("set role authenticated")
def admin(): cur.execute("reset role")
def q(sql, args=None):
    cur.execute(sql, args); return cur.fetchall() if cur.description else None
def eq(name, got, want):
    global fails
    if got == want: print(f"PASS {name}")
    else: print(f"FAIL {name}: got {got!r} want {want!r}"); fails += 1
def ok(name, fn):
    global fails
    try: r = fn(); print(f"PASS {name}"); return r
    except psycopg2.Error as e:
        print(f"FAIL {name}: {(e.pgerror or str(e)).strip()[:160]}"); fails += 1
def refused(name, fn, expect):
    global fails
    try: fn(); print(f"FAIL {name}: expected refusal '{expect}' but it succeeded"); fails += 1
    except psycopg2.Error as e:
        msg = e.pgerror or str(e)
        if expect.lower() in msg.lower(): print(f"PASS {name} (refused: {expect})")
        else: print(f"FAIL {name}: refused, but with: {msg.strip()[:160]}"); fails += 1
def signup(email, name):
    admin(); u = uuid.uuid4()
    cur.execute("insert into auth.users(id,email,raw_user_meta_data) values (%s,%s,%s::jsonb)", (str(u), email, '{"full_name":"%s"}' % name)); return u

boss = signup('boss@x.test', 'Boss'); pm = signup('pm@x.test', 'PM')
mate = signup('mate@x.test', 'Mate'); out = signup('out@x.test', 'Outsider')
as_user(boss)
for u, r in [(pm, 'pm'), (mate, 'member'), (out, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(pm)
p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(pm),))[0][0]
hidden_p = q("insert into projects(name,created_by) values ('Secret',%s) returning id", (str(pm),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
as_user(pm)
t = q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Relay',%s,%s) returning id", (str(p), str(mate), str(pm)))[0][0]
secret_t = q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,'Secret work',%s,%s) returning id", (str(hidden_p), str(pm), str(pm)))[0][0]

print("\n--- manual time ---")
as_user(mate)
e1 = ok("log 90 minutes on yesterday's work", lambda: q("select log_time(%s,'',now() - interval '1 day',90)", (str(t),)))[0][0]
admin()
eq("it is stored as a finished manual entry",
   q("select source, ended_at is not null, round(extract(epoch from (ended_at-started_at))/60) from time_entries where id=%s", (str(e1),)), [('manual', True, 90)])
as_user(mate)
ok("general work with a note and no task", lambda: q("select log_time(null,'Client call',now() - interval '3 hours',45)"))
refused("no task and no note", lambda: q("select log_time(null,'',now() - interval '1 hour',30)"), "which task")
refused("work in the future", lambda: q("select log_time(%s,'',now() + interval '2 hours',30)", (str(t),)), "already happened")
refused("longer than a day", lambda: q("select log_time(%s,'',now() - interval '3 days',1441)", (str(t),)), "24 hours")
refused("older than 60 days", lambda: q("select log_time(%s,'',now() - interval '90 days',30)", (str(t),)), "60 days")
refused("zero minutes", lambda: q("select log_time(%s,'',now() - interval '1 hour',0)", (str(t),)), "how long")
refused("a task in a project they cannot see", lambda: q("select log_time(%s,'',now() - interval '1 hour',30)", (str(secret_t),)), "Task not found")

print("\n--- a manual entry does not disturb a running timer ---")
as_user(mate)
run_id = q("select start_timer(%s)", (str(t),))[0][0]
ok("log past time while a timer runs", lambda: q("select log_time(%s,'',now() - interval '5 hours',60)", (str(t),)))
admin()
eq("the timer is still running", q("select ended_at is null from time_entries where id=%s", (str(run_id),)), [(True,)])
as_user(mate); q("select stop_timer()")

print("\n--- manual time on a task that is already done ---")
as_user(mate); q("select complete_task(%s)", (str(t),))
ok("time can still be logged against it", lambda: q("select log_time(%s,'',now() - interval '2 hours',30)", (str(t),)))
as_user(mate); q("select reopen_task(%s)", (str(t),))

print("\n--- deleting an entry ---")
as_user(out)
refused("someone else's entry is not theirs to delete", lambda: q("select delete_time_entry(%s)", (str(e1),)), "not yours")
as_user(mate)
r2 = q("select start_timer(%s)", (str(t),))[0][0]
refused("a running timer must be paused first", lambda: q("select delete_time_entry(%s)", (str(r2),)), "still running")
q("select stop_timer()")
ok("own entry is deleted", lambda: q("select delete_time_entry(%s)", (str(e1),)))
admin(); eq("it is gone", q("select count(*) from time_entries where id=%s", (str(e1),)), [(0,)])

print("\n--- repeating tasks ---")
as_user(mate)
rec = ok("a member sets up a weekday repeat for themselves",
         lambda: q("insert into task_recurrences(project_id,title,assignee_id,pattern,starts_on,created_by) values (%s,'Stand-up',%s,'weekdays','2026-01-01',%s) returning id",
                   (str(p), str(mate), str(mate))))[0][0]
refused("a member cannot set up a repeat for someone else",
        lambda: q("insert into task_recurrences(project_id,title,assignee_id,pattern,created_by) values (%s,'Yours now',%s,'daily',%s)",
                  (str(p), str(pm), str(mate))), "row-level security")
as_user(pm)
ok("a PM can, because they may create tasks for others",
   lambda: q("insert into task_recurrences(project_id,title,assignee_id,pattern,days_of_week,created_by) values (%s,'Weekly report',%s,'weekly','{1}',%s)",
             (str(p), str(mate), str(pm))))

admin()
eq("Friday creates the stand-up", q("select materialise_recurring_tasks('2026-12-04')"), [(1,)])
eq("running it again creates nothing", q("select materialise_recurring_tasks('2026-12-04')"), [(0,)])
eq("Saturday creates nothing", q("select materialise_recurring_tasks('2026-12-05')"), [(0,)])
eq("Monday creates the stand-up and the weekly report", q("select materialise_recurring_tasks('2026-12-07')"), [(2,)])
eq("the created task carries the day and the assignee",
   q("select title, due_date::text, assignee_id::text from tasks where recurrence_id=%s order by due_date", (str(rec),)),
   [("Stand-up", "2026-12-04", str(mate)), ("Stand-up", "2026-12-07", str(mate))])
eq("last_run_on is recorded", q("select last_run_on::text from task_recurrences where id=%s", (str(rec),)), [('2026-12-07',)])

admin()
q("update task_recurrences set active=false where id=%s", (str(rec),))
eq("a paused repeat creates nothing (Tuesday: the weekly one is not due either)",
   q("select materialise_recurring_tasks('2026-12-08')"), [(0,)])
q("update task_recurrences set active=true, ends_on='2026-12-09' where id=%s", (str(rec),))
eq("nothing is created after ends_on", q("select materialise_recurring_tasks('2026-12-10')"), [(0,)])

print("\n--- who can see and change a repeat ---")
as_user(out)
eq("someone outside the project sees no repeats", q("select count(*) from task_recurrences"), [(0,)])
eq("their update matches no rows", q("update task_recurrences set active=false where id=%s returning id", (str(rec),)), [])
as_user(mate)
ok("anyone on the project can stop a repeat", lambda: q("update task_recurrences set active=false where id=%s", (str(rec),)))
refused("recurrence_id on a task cannot be set by hand",
        lambda: q("update tasks set recurrence_id=%s where id=%s", (str(rec), str(t))), "permission denied")
admin()
q("delete from task_recurrences where id=%s", (str(rec),))
eq("deleting a repeat leaves the tasks it already made",
   q("select count(*) from tasks where title='Stand-up'"), [(2,)])

print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
