"""Several timers at once. Run on a scratch Postgres with stubs.sql + schema.sql + all migrations applied.
Usage: python3 run_parallel_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
import sys, uuid, psycopg2
conn = psycopg2.connect(sys.argv[1]); conn.autocommit = True
cur = conn.cursor(); fails = 0
def as_user(uid):
    cur.execute("reset role"); cur.execute("select set_config('request.jwt.claim.sub', %s, false)", (str(uid),)); cur.execute("set role authenticated")
def admin(): cur.execute("reset role")
def q(sql, args=None):
    cur.execute(sql, args); return cur.fetchall() if cur.description else None
def ok(name, fn):
    global fails
    try: r = fn(); print(f"PASS {name}"); return r
    except psycopg2.Error as e: print(f"FAIL {name}: {(e.pgerror or str(e)).strip()[:160]}"); fails += 1
def refused(name, fn, expect):
    global fails
    try: fn(); print(f"FAIL {name}: expected refusal '{expect}' but it succeeded"); fails += 1
    except psycopg2.Error as e:
        msg = e.pgerror or str(e)
        if expect.lower() in msg.lower(): print(f"PASS {name} (refused: {expect})")
        else: print(f"FAIL {name}: refused, but with: {msg.strip()[:160]}"); fails += 1
def eq(name, got, want):
    global fails
    if got == want: print(f"PASS {name}")
    else: print(f"FAIL {name}: got {got!r} want {want!r}"); fails += 1
def signup(email, name):
    admin(); u = uuid.uuid4()
    cur.execute("insert into auth.users(id,email,raw_user_meta_data) values (%s,%s,%s::jsonb)", (str(u), email, '{"full_name":"%s"}' % name)); return u
def running(u):
    admin(); return q("select count(*) from time_entries where user_id=%s and ended_at is null", (str(u),))[0][0]

boss = signup('boss@x.test', 'Boss'); multi = signup('multi@x.test', 'Multi'); single = signup('single@x.test', 'Single')
as_user(boss)
for u, r in [(multi, 'project_lead'), (single, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(multi)
p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(multi),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(single)))
as_user(multi)
T = [q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,%s,%s,%s) returning id", (str(p), 'T%d' % i, str(multi), str(multi)))[0][0] for i in range(5)]
S1, S2 = [q("insert into tasks(project_id,title,assignee_id,created_by) values (%s,%s,%s,%s) returning id", (str(p), 'S%d' % i, str(single), str(multi)))[0][0] for i in range(2)]

print("\n--- Default: one timer, as before ---")
eq("everyone starts with a limit of 1", q("select max_parallel_timers from profiles where id=%s", (str(single),)), [(1,)])
as_user(single)
ok("single person starts a timer", lambda: q("select start_timer(%s)", (str(S1),)))
ok("starting a second timer is allowed", lambda: q("select start_timer(%s)", (str(S2),)))
eq("...and the first one stopped, so one runs", running(single), 1)
as_user(single)
ok("a general timer also replaces it", lambda: q("select start_general_timer('Standup')"))
eq("still one running", running(single), 1)
as_user(single)
refused("a hand-made second running entry is refused", lambda: q("insert into time_entries(task_id,user_id) values (%s,%s)", (str(S1), str(single))), "row-level security")
admin()
refused("even bypassing the screen, the database keeps one per person", lambda: q("insert into time_entries(task_id,user_id) values (%s,%s)", (str(S1), str(single))), "already have a timer running")

print("\n--- Who can change the limit ---")
as_user(multi)
refused("a person cannot raise their own limit", lambda: q("update profiles set max_parallel_timers=3 where id=%s", (str(multi),)), "permission denied")
as_user(boss)
refused("not even a Super Admin from the app", lambda: q("update profiles set max_parallel_timers=3 where id=%s", (str(multi),)), "permission denied")
admin()
refused("the limit cannot go above 3", lambda: q("update profiles set max_parallel_timers=4 where id=%s", (str(multi),)), "max_parallel_timers_range")
ok("the SQL editor sets it to 3", lambda: q("update profiles set max_parallel_timers=3 where lower(email)=lower('MULTI@x.test')"))

print("\n--- Up to three at once ---")
as_user(multi)
e1 = ok("first timer", lambda: q("select start_timer(%s)", (str(T[0]),)))[0][0]
ok("second timer", lambda: q("select start_timer(%s)", (str(T[1]),)))
ok("third timer, a general one", lambda: q("select start_general_timer('Client call')"))
eq("three run together", running(multi), 3)
as_user(multi)
refused("a fourth is refused", lambda: q("select start_timer(%s)", (str(T[2]),)), "at most 3 timers")
refused("a fourth general one is refused", lambda: q("select start_general_timer('More')"), "at most 3 timers")
again = q("select start_timer(%s)", (str(T[0]),))[0][0]
eq("starting a task that is already running returns the same timer", str(again), str(e1))
eq("still three", running(multi), 3)

print("\n--- Stopping one, stopping all ---")
as_user(multi)
ok("stop just the first", lambda: q("select stop_timer_entry(%s)", (str(e1),)))
eq("two keep running", running(multi), 2)
admin()
refused("two running timers on the same task are refused", lambda: q("insert into time_entries(task_id,user_id) values (%s,%s)", (str(T[1]), str(multi))), "time_entries_one_running_per_task")
as_user(multi)
refused("stopping it again is refused", lambda: q("select stop_timer_entry(%s)", (str(e1),)), "not running")
as_user(single)
other = q("select id from time_entries where user_id=%s and ended_at is null", (str(multi),))
eq("a teammate sees only one of them (the extra one is private until done)", len(other), 1)
refused("a teammate cannot stop someone else's timer", lambda: q("select stop_timer_entry(%s)", (str(other[0][0]),)), "not running")
as_user(multi)
ok("now a third fits again", lambda: q("select start_timer(%s)", (str(T[2]),)))
ok("completing a task stops only that task's timer", lambda: q("select complete_task(%s)", (str(T[1]),)))
eq("two left", running(multi), 2)
ok("stop_timer stops all of them", lambda: q("select stop_timer()"))
eq("none left", running(multi), 0)

print("\n--- Back to one ---")
admin(); q("update profiles set max_parallel_timers=1 where id=%s", (str(multi),))
as_user(multi)
q("select start_timer(%s)", (str(T[3]),)); q("select start_timer(%s)", (str(T[4]),))
eq("with the limit back at 1, starting replaces again", running(multi), 1)
cur.execute("reset role"); cur.execute("set role anon")
refused("anonymous cannot stop timers", lambda: q("select stop_timer_entry(%s)", (str(e1),)), "permission denied")
print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
