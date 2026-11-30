"""Editing and deleting messages; presence. Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_chat_edit_tests.py "host=127.0.0.1 port=5499 user=postgres dbname=t" """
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

boss = signup('boss@x.test', 'Boss'); a = signup('a@x.test', 'A'); b = signup('b@x.test', 'B')
as_user(boss)
for u in (a, b): q("select admin_set_status(%s,'active')", (str(u),))
as_user(a); m = q("insert into messages(channel,body) values ('general','first draft') returning id")[0][0]
as_user(b); mb = q("insert into messages(channel,body) values ('general','from b') returning id")[0][0]

print("\n--- Editing ---")
as_user(a)
eq("the author edits their message", q("update messages set body='final text' where id=%s returning body", (m,)), [('final text',)])
admin()
eq("it is marked as edited", q("select edited_at is not null from messages where id=%s", (m,)), [(True,)])
as_user(b)
eq("someone else cannot edit it (no rows match)", q("update messages set body='hijack' where id=%s returning id", (m,)), [])
as_user(boss)
eq("not even a Super Admin can edit someone else's words", q("update messages set body='edited by admin' where id=%s returning id", (m,)), [])
as_user(a)
refused("only the text can change: not the channel", lambda: q("update messages set channel='x' where id=%s", (m,)), "permission denied")
refused("not the author", lambda: q("update messages set user_id=%s where id=%s", (str(b), m)), "permission denied")
refused("an edit cannot be empty", lambda: q("update messages set body='' where id=%s", (m,)), "check")

print("\n--- Deleting ---")
as_user(b)
eq("someone else cannot delete it (no rows match)", q("delete from messages where id=%s returning id", (m,)), [])
as_user(a)
eq("the author deletes their own message", q("delete from messages where id=%s returning id", (m,)), [(m,)])
as_user(boss)
eq("a Super Admin can delete anyone's message", q("delete from messages where id=%s returning id", (mb,)), [(mb,)])

print("\n--- Presence ---")
as_user(a); q("select touch_presence()")
as_user(b)
eq("checking in records when someone was last seen, and others can read it", q("select last_seen_at is not null from profiles where id=%s", (str(a),)), [(True,)])
refused("nobody can set their own last-seen time directly", lambda: q("update profiles set last_seen_at=now() - interval '1 day' where id=%s", (str(b),)), "permission denied")
cur.execute("reset role"); cur.execute("set role anon")
refused("anonymous cannot check in", lambda: q("select touch_presence()"), "permission denied")
print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
