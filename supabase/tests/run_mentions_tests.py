"""@mentions, notifications and read markers. Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_mentions_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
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
def notifs(u):
    as_user(u); return q("select actor_id::text, channel, excerpt from notifications order by id")

boss = signup('boss@x.test', 'Boss'); pm = signup('pm@x.test', 'Pm'); mate = signup('mate@x.test', 'Mate'); out = signup('out@x.test', 'Out'); pend = signup('pend@x.test', 'Pend')
as_user(boss)
for u, r in [(pm, 'pm'), (mate, 'member'), (out, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(pm); p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(pm),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))

print("\n--- Mentions create notifications only for the right people ---")
as_user(pm)
q("insert into messages(channel,body,mentions) values ('general','@Mate @Out please look', %s::uuid[])", ([str(mate), str(out)],))
eq("a mention in #general notifies each active person mentioned", (len(notifs(mate)), len(notifs(out))), (1, 1))
as_user(pm)
q("insert into messages(channel,body,mentions) values (%s,'@Mate @Out project news', %s::uuid[])", (str(p), [str(mate), str(out), str(pm), str(pend)]))
eq("in a project channel only project members are notified", (len(notifs(mate)), len(notifs(out))), (2, 1))
eq("the author is never notified about their own message", len(notifs(pm)), 0)
eq("an account waiting for approval is not notified", len(notifs(pend)), 0)
eq("the notification says who, where and what", notifs(mate)[1], (str(pm), str(p), '@Mate @Out project news'))
as_user(pm)
refused("at most 20 mentions per message", lambda: q("insert into messages(channel,body,mentions) values ('general','x', %s::uuid[])", ([str(uuid.uuid4()) for _ in range(21)],)), "messages_mentions_max")

print("\n--- Notifications are private ---")
as_user(out)
eq("nobody reads someone else's notifications", q("select count(*) from notifications where user_id=%s", (str(mate),)), [(0,)])
as_user(boss)
eq("not even a Super Admin", q("select count(*) from notifications where user_id=%s", (str(mate),)), [(0,)])
as_user(mate)
refused("notifications cannot be created from the app", lambda: q("insert into notifications(user_id,channel) values (%s,'general')", (str(out),)), "permission denied")
q("update notifications set read_at=now()")
eq("a person marks their own notifications read", q("select count(*) from notifications where read_at is null"), [(0,)])
refused("and can change nothing else", lambda: q("update notifications set excerpt='x'"), "permission denied")
as_user(out)
eq("marking read only touches one's own rows", q("update notifications set read_at=null where user_id=%s returning id", (str(mate),)), [])

print("\n--- Read markers ---")
as_user(mate)
q("insert into chat_reads(channel) values ('general')")
q("insert into chat_reads(channel) values (%s) on conflict (user_id, channel) do update set last_read_at=now()", (str(p),))
eq("a person stores when they last read channels", q("select count(*) from chat_reads"), [(2,)])
as_user(out)
refused("not for a channel they cannot see", lambda: q("insert into chat_reads(channel) values (%s)", (str(p),)), "row-level security")
eq("and cannot read anyone else's markers", q("select count(*) from chat_reads"), [(0,)])
print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
