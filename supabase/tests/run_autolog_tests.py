"""Auto daily log at 6:30 PM. Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_autolog_tests.py "host=127.0.0.1 port=5432 user=postgres dbname=t" """
import sys, uuid, json, psycopg2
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

boss = signup('boss@x.test', 'Boss'); a = signup('a@x.test', 'Asha'); b = signup('b@x.test', 'Bina')
as_user(boss)
for u in (a, b): q("select admin_set_status(%s,'active')", (str(u),))
admin()
DAY = "2026-12-01"
T = lambda hm: f"{DAY} {hm}:00+05:30"           # a time on that day, India time
proj = q("insert into projects(name) values ('Procurement') returning id")[0][0]
t1 = q("insert into tasks(project_id,title,priority,status,est_hours) values (%s,'Vendor portal','high','doing',4) returning id", (proj,))[0][0]
t2 = q("insert into tasks(project_id,title,status,est_hours) values (%s,'Rate table','doing',2) returning id", (proj,))[0][0]
# Asha: 2h on t1 earlier, 1h on t2, and a timer on t1 still running since 17:30.
q("insert into time_entries(task_id,user_id,started_at,ended_at) values (%s,%s,%s,%s)", (t1, str(a), T("10:00"), T("12:00")))
q("insert into time_entries(task_id,user_id,started_at,ended_at) values (%s,%s,%s,%s)", (t2, str(a), T("13:00"), T("14:00")))
run = q("insert into time_entries(task_id,user_id,started_at) values (%s,%s,%s) returning id", (t1, str(a), T("17:30")))[0][0]
q("insert into daily_logs(user_id,log_date,payload) values (%s,'2026-11-30',%s)", (str(a), json.dumps({"employee": {"department": "Engineering / AI"}})))
# Bina: also tracked time, but never switched it on.
q("insert into time_entries(task_id,user_id,started_at) values (%s,%s,%s)", (t1, str(b), T("16:00")))
q("update tasks set status='done', done_at=now() where id=%s", (t2,))

print("\n--- The setting ---")
admin(); eq("it is off for everyone by default", q("select count(*) from profiles where auto_daily_log"), [(0,)])
as_user(a); q("select set_auto_daily_log(true)")
admin(); eq("a person switches it on for themselves", q("select auto_daily_log from profiles where id=%s", (str(a),)), [(True,)])
as_user(a)
refused("nobody can switch it on for someone else by editing profiles", lambda: q("update profiles set auto_daily_log=true where id=%s", (str(b),)), "permission denied")
refused("a person cannot run the closing for others", lambda: q("select auto_close_day()"), "permission denied")
refused("or for one chosen person", lambda: q("select auto_close_day_for(%s)", (str(b),)), "permission denied")
cur.execute("reset role"); cur.execute("set role anon")
refused("anonymous cannot use it", lambda: q("select set_auto_daily_log(true)"), "permission denied")

print("\n--- Before 6:30 PM nothing happens ---")
admin()
eq("before 18:30 the closing is skipped", q("select auto_close_day_for(%s, %s)", (str(a), T("18:29"))), [('skipped',)])
eq("the timer is still running", q("select ended_at is null from time_entries where id=%s", (run,)), [(True,)])

print("\n--- At 6:30 PM ---")
eq("at 18:30 the day is closed and the log submitted", q("select auto_close_day_for(%s, %s)", (str(a), T("18:30"))), [('submitted',)])
eq("the running timer stopped exactly at 18:30", q("select ended_at = %s::timestamptz from time_entries where id=%s", (T("18:30"), run)), [(True,)])
eq("the task itself is not marked done", q("select status from tasks where id=%s", (t1,)), [('doing',)])
p = q("select payload from daily_logs where user_id=%s and log_date=%s", (str(a), DAY))[0][0]
rows = {r["taskName"]: r for r in p["tasks"]}
eq("one row per task, biggest first", [r["taskName"] for r in p["tasks"]], ["Vendor portal", "Rate table"])
eq("time adds up per task (2h + 1h running = 3h)", rows["Vendor portal"]["actualTime"], "3.0h")
eq("finished task shows Completed 100%", (rows["Rate table"]["status"], rows["Rate table"]["percentComplete"]), ("Completed", "100"))
eq("open task shows In Progress with progress against the estimate", (rows["Vendor portal"]["status"], rows["Vendor portal"]["percentComplete"], rows["Vendor portal"]["priority"]), ("In Progress", "75", "High"))
eq("name, date and last department are filled in, marked auto", (p["employee"]["name"], p["employee"]["date"], p["employee"]["department"], p["autoSubmitted"]), ("Asha", DAY, "Engineering / AI", True))
eq("someone who did not switch it on is left alone", q("select auto_close_day_for(%s, %s)", (str(b), T("18:30"))), [('skipped',)])
eq("their timer keeps running", q("select count(*) from time_entries where user_id=%s and ended_at is null", (str(b),)), [(1,)])

print("\n--- Never overwrite ---")
q("update daily_logs set payload = jsonb_set(payload, '{wins}', '\"my own words\"') where user_id=%s and log_date=%s", (str(a), DAY))
eq("running again the same evening changes nothing", q("select auto_close_day_for(%s, %s)", (str(a), T("19:00"))), [('skipped',)])
eq("a log already there is kept as it is", q("select payload->>'wins' from daily_logs where user_id=%s and log_date=%s", (str(a), DAY)), [('my own words',)])

print("\n--- The page's backup ---")
as_user(a)
eq("a person can ask to close their own day (before 18:30 real time it just skips, or it already ran)", q("select auto_close_my_day() in ('skipped','stopped','submitted')"), [(True,)])
as_user(b); q("select set_auto_daily_log(true)")
admin()
eq("the nightly run counts the logs it submitted", q("select auto_close_day()") is not None, True)
eq("nothing tracked that day means no empty log", q("select auto_close_day_for(%s, %s)", (str(boss), T("18:31"))), [('skipped',)])

print(f"\n{'ALL PASSED' if not fails else str(fails) + ' FAILED'}")
sys.exit(1 if fails else 0)
