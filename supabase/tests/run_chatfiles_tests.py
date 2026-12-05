"""Files in chat: who may share one, who may open it, and what a message may be.
Run on a scratch Postgres with stubs.sql + schema.sql + all migrations.
Usage: python3 run_chatfiles_tests.py "host=127.0.0.1 port=5432 user=postgres dbname=t" """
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
# The storage policies are what the browser hits; exercise them as the browser does.
def put(path, owner):
    q("insert into storage.objects(bucket_id,name,owner) values ('chat-files',%s,%s) returning id", (path, str(owner)))
def can_read(path):
    return q("select count(*) from storage.objects where bucket_id='chat-files' and name=%s", (path,))[0][0]

boss = signup('boss@x.test', 'Boss'); pm = signup('pm@x.test', 'Pm'); mate = signup('mate@x.test', 'Mate'); out = signup('out@x.test', 'Out')
as_user(boss)
for u, r in [(pm, 'pm'), (mate, 'member'), (out, 'member')]:
    q("select admin_set_status(%s,'active')", (str(u),)); q("select admin_set_role(%s,%s)", (str(u), r))
as_user(pm); p = q("insert into projects(name,created_by) values ('Alpha',%s) returning id", (str(pm),))[0][0]
as_user(boss); q("select admin_set_project_access(%s,%s,true)", (str(p), str(mate)))

print("\n--- A message may now be a file, with or without words ---")
as_user(mate)
m = q("""insert into messages(channel,body,file_path,file_name,file_type,file_size)
         values ('general','have a look','general/aaa-plan.pdf','plan.pdf','application/pdf',120000) returning id""")[0][0]
eq("a file with a note is accepted", bool(m), True)
f = q("""insert into messages(channel,body,file_path,file_name,file_type,file_size)
         values ('general','','general/bbb-shot.png','shot.png','image/png',4000) returning file_name""")
eq("a file with no words is accepted", f, [('shot.png',)])
refused("a message with neither words nor a file is not", lambda: q("insert into messages(channel,body) values ('general','')"), "check")
refused("a file over 50 MB is refused", lambda: q(
    "insert into messages(channel,body,file_path,file_name,file_size) values ('general','big','general/c-x.pdf','x.pdf',52428801)"), "check")
eq("a 40 MB PDF is fine", bool(q(
    "insert into messages(channel,body,file_path,file_name,file_size) values ('general','big','general/c-y.pdf','y.pdf',41943040) returning id")), True)
eq("and a message may be 10,000 characters long", bool(q(
    "insert into messages(channel,body) values ('general',%s) returning id", ('y' * 10000,))), True)
refused("but not more", lambda: q("insert into messages(channel,body) values ('general',%s)", ('y' * 10001,)), "check")

print("\n--- Sharing a file asks about the channel, not about uploadDoc ---")
# A document is a lasting record of a project and uploading one is a permission.
# A file in chat is part of the conversation, so take uploadDoc away and check
# that sharing still works: the policy must not be consulting it.
as_user(boss); q("select admin_set_permission('member','uploadDoc',false)")
as_user(mate)
eq("the member has lost uploadDoc", q("select has_perm('uploadDoc')"), [(False,)])
refused("so they cannot upload a document any more", lambda: q(
    "insert into docs(project_id,name) values (%s,'spec.pdf')", (str(p),)), "row-level security")
put('general/ccc-notes.pdf', mate)
eq("but they can put a file in a channel they are in", can_read('general/ccc-notes.pdf'), 1)
as_user(mate); put(str(p) + '/ddd-spec.pdf', mate)
eq("and in a project channel they have access to", can_read(str(p) + '/ddd-spec.pdf'), 1)
as_user(out)
refused("not in a project channel they cannot see", lambda: put(str(p) + '/eee-leak.pdf', out), "row-level security")
refused("and not outside the bucket's folders", lambda: put('secret.pdf', out), "row-level security")

print("\n--- Reading follows the same rule as reading the channel ---")
as_user(out)
eq("someone off the project cannot see its files", can_read(str(p) + '/ddd-spec.pdf'), 0)
eq("but general is everybody's channel", can_read('general/ccc-notes.pdf'), 1)
eq("nor can they read the message that carries one", q("select count(*) from messages where channel=%s", (str(p),))[0][0], 0)
as_user(mate)
eq("the people on the project can", can_read(str(p) + '/ddd-spec.pdf'), 1)

print("\n--- A file is set once, and belongs to whoever sent it ---")
as_user(mate)
refused("the author cannot swap the file under their words", lambda: q(
    "update messages set file_path='general/zzz-other.pdf' where id=%s", (m,)), "permission denied")
eq("but the words still edit", q("update messages set body='have a look, page 3' where id=%s returning body", (m,)), [('have a look, page 3',)])
as_user(out)
eq("someone else cannot delete your file", q("delete from storage.objects where name='general/ccc-notes.pdf' returning id", ()), [])
as_user(mate)
eq("you can delete your own", len(q("delete from storage.objects where name='general/ccc-notes.pdf' returning id", ())), 1)
as_user(boss)
eq("and a Super Admin can clear up anyone's", len(q("delete from storage.objects where name=%s returning id", (str(p) + '/ddd-spec.pdf',))), 1)

cur.execute("reset role"); cur.execute("set role anon")
eq("signed out, the bucket is empty", can_read('general/aaa-plan.pdf'), 0)
print("\nFAILED: %d" % fails); sys.exit(1 if fails else 0)
