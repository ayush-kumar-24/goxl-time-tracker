"""The morning briefing: suggestions for other people, and accepting a whole batch.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_briefing_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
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
def sug(owner, **kw):
    cols = {'user_id': str(owner), 'kind': kw.get('kind','task'), 'title': kw.get('title','Do the thing'),
            'payload': json.dumps(kw.get('payload', {})), 'for_user': str(kw['for_user']) if kw.get('for_user') else None,
            'batch': str(kw['batch']) if kw.get('batch') else None}
    return q("""insert into ai_suggestions(user_id,kind,title,payload,for_user,batch)
                values (%(user_id)s,%(kind)s,%(title)s,%(payload)s::jsonb,%(for_user)s,%(batch)s) returning id""", cols)[0][0]

boss = signup('boss@x.test','Boss'); lead = signup('lead@x.test','Lead')
mate = signup('mate@x.test','Mate'); other = signup('other@x.test','Other'); gone = signup('gone@x.test','Gone')
as_user(boss)
for u, r in [(lead,'pm'), (mate,'member'), (other,'member'), (gone,'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(lead)
p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(lead),))[0][0]
secret = q("insert into projects(name,created_by) values ('Secret',%s) returning id", (str(lead),))[0][0]
as_user(boss)
q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))
q("select admin_set_project_access(%s,%s,true)", (str(p), str(other)))

print("\n--- a lead proposes work for the team ---")
as_user(lead)
s1 = sug(lead, title='Ship the relay', for_user=mate, payload={'project_id': str(p), 'priority':'high', 'est_hours': 3})
t1 = ok("the lead accepts it for someone else", lambda: q("select ai_accept_suggestion(%s)", (str(s1),)))[0][0]
eq("the task belongs to that person, created by the lead",
   q("select title, assignee_id::text, created_by::text, priority, est_hours from tasks where id=%s", (str(t1),)),
   [('Ship the relay', str(mate), str(lead), 'high', 3)])

print("\n--- a member cannot plan other people's work ---")
as_user(mate)
s2 = sug(mate, title='You do this', for_user=other, payload={'project_id': str(p)})
refused("accepting it for someone else is refused",
        lambda: q("select ai_accept_suggestion(%s)", (str(s2),)), "cannot create tasks for other people")
eq("and the card stays open", q("select status from ai_suggestions where id=%s", (str(s2),)), [('open',)])
s3 = sug(mate, title='My own thing', payload={'project_id': str(p)})
ok("their own card still works", lambda: q("select ai_accept_suggestion(%s)", (str(s3),)))

print("\n--- the database still decides who may be assigned ---")
as_user(lead)
s4 = sug(lead, title='For an outsider', for_user=gone, payload={'project_id': str(p)})
refused("someone without access to the project cannot be assigned",
        lambda: q("select ai_accept_suggestion(%s)", (str(s4),)), "active team member")
s5 = sug(lead, title='In a project they cannot see', for_user=mate, payload={'project_id': str(secret)})
refused("a project the assignee cannot see is refused",
        lambda: q("select ai_accept_suggestion(%s)", (str(s5),)), "active team member")
as_user(boss); q("select admin_set_status(%s,'inactive')", (str(other),))
as_user(lead)
s6 = sug(lead, title='For a deactivated person', for_user=other, payload={'project_id': str(p)})
refused("a deactivated person cannot be assigned",
        lambda: q("select ai_accept_suggestion(%s)", (str(s6),)), "active team member")
as_user(boss); q("select admin_set_status(%s,'active')", (str(other),))

print("\n--- time is never logged for someone else ---")
as_user(lead)
s7 = sug(lead, kind='log_time', title='Two hours', for_user=mate, payload={'minutes': 120, 'start':'2026-11-30T09:00:00Z'})
refused("log_time for another person is refused",
        lambda: q("select ai_accept_suggestion(%s)", (str(s7),)), "only be logged for yourself")

print("\n--- adding the whole morning batch at once ---")
as_user(lead)
b = uuid.uuid4()
good1 = sug(lead, title='Morning one', for_user=mate, batch=b, payload={'project_id': str(p)})
good2 = sug(lead, title='Morning two', for_user=mate, batch=b, payload={'project_id': str(p), 'priority':'urgent'})
bad   = sug(lead, title='Morning three', for_user=gone, batch=b, payload={'project_id': str(p)})
advice= sug(lead, kind='advice', title='Just so you know', batch=b)
rows = q("select suggestion::text, task is not null, error is not null from ai_accept_batch(%s) order by 1", (str(b),))
eq("three cards were attempted, the advice left alone", len(rows), 3)
eq("two created a task, one reported its reason",
   sorted([(r[1], r[2]) for r in rows]), [(False, True), (True, False), (True, False)])
eq("the two tasks exist", q("select count(*) from tasks where title like 'Morning %%'"), [(2,)])
eq("the one that failed is still open",
   q("select status from ai_suggestions where id=%s", (str(bad),)), [('open',)])
eq("the advice card is untouched",
   q("select status from ai_suggestions where id=%s", (str(advice),)), [('open',)])
eq("running the batch again does nothing", len(q("select * from ai_accept_batch(%s)", (str(b),))), 1)

print("\n--- someone else's batch ---")
as_user(mate)
eq("a teammate's batch id returns nothing", len(q("select * from ai_accept_batch(%s)", (str(b),))), 0)

print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
