#!/usr/bin/env bash
# Runs every schema test on scratch databases. Needs PostgreSQL 15+ and python3 with psycopg2.
#   PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres supabase/tests/run_all.sh
# Creates and drops scratch databases named goxl_test_*. Touches nothing else.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${PGHOST:=127.0.0.1}" "${PGPORT:=5432}" "${PGUSER:=postgres}"
export PGHOST PGPORT PGUSER
dsn() { echo "host=$PGHOST port=$PGPORT user=$PGUSER dbname=$1"; }
fresh() {
  dropdb --if-exists "$1"; createdb "$1"
  psql -q -v ON_ERROR_STOP=1 -d "$1" -f tests/stubs.sql -f schema.sql >/dev/null
}
migrate() { for f in migrations/*.sql; do psql -q -v ON_ERROR_STOP=1 -d "$1" -f "$f" >/dev/null; done; }
rc=0

echo "== 1/3 Baseline WITHOUT the migration: the audit findings must reproduce =="
fresh goxl_test_baseline
python3 tests/run_hardening_tests.py "$(dsn goxl_test_baseline)" --expect vulnerable || rc=1

echo; echo "== 2/3 Original 49 checks WITH the migration: nothing existing may break =="
fresh goxl_test_regress; migrate goxl_test_regress
python3 tests/run_tests.py "$(dsn goxl_test_regress)" || rc=1

echo; echo "== 3/3 Hardening checks WITH the migration: every attack must be refused =="
fresh goxl_test_fixed; migrate goxl_test_fixed
python3 tests/run_hardening_tests.py "$(dsn goxl_test_fixed)" --expect fixed || rc=1

echo; echo "== Invitations =="
fresh goxl_test_invite; migrate goxl_test_invite
python3 tests/run_invite_tests.py "$(dsn goxl_test_invite)" || rc=1
dropdb --if-exists goxl_test_invite

echo; echo "== Several timers at once =="
fresh goxl_test_parallel; migrate goxl_test_parallel
python3 tests/run_parallel_tests.py "$(dsn goxl_test_parallel)" || rc=1
dropdb --if-exists goxl_test_parallel

echo; echo "== Extra timers private until done =="
fresh goxl_test_hidden; migrate goxl_test_hidden
python3 tests/run_hidden_tests.py "$(dsn goxl_test_hidden)" || rc=1
dropdb --if-exists goxl_test_hidden

echo; echo "== Tasks open to everyone on the project =="
fresh goxl_test_opentasks; migrate goxl_test_opentasks
python3 tests/run_open_tasks_tests.py "$(dsn goxl_test_opentasks)" || rc=1
dropdb --if-exists goxl_test_opentasks

echo; echo "== Manual time and repeating tasks =="
fresh goxl_test_sched; migrate goxl_test_sched
python3 tests/run_schedule_tests.py "$(dsn goxl_test_sched)" || rc=1
dropdb --if-exists goxl_test_sched

echo; echo "== Assistant: private chats, the daily cap, suggestions =="
fresh goxl_test_ai; migrate goxl_test_ai
python3 tests/run_assistant_tests.py "$(dsn goxl_test_ai)" || rc=1
dropdb --if-exists goxl_test_ai

echo; echo "== Document text the assistant can read =="
fresh goxl_test_doctext; migrate goxl_test_doctext
python3 tests/run_doctext_tests.py "$(dsn goxl_test_doctext)" || rc=1
dropdb --if-exists goxl_test_doctext

echo; echo "== Morning briefing: tasks for other people, added in one go =="
fresh goxl_test_brief; migrate goxl_test_brief
python3 tests/run_briefing_tests.py "$(dsn goxl_test_brief)" || rc=1
dropdb --if-exists goxl_test_brief

echo; echo "== A task someone assigns you reaches your bell =="
fresh goxl_test_tasknotif; migrate goxl_test_tasknotif
python3 tests/run_tasknotif_tests.py "$(dsn goxl_test_tasknotif)" || rc=1
dropdb --if-exists goxl_test_tasknotif

echo; echo "== Everyone adds their own work =="
fresh goxl_test_own; migrate goxl_test_own
python3 tests/run_owntasks_tests.py "$(dsn goxl_test_own)" || rc=1
dropdb --if-exists goxl_test_own

echo; echo "== Document details =="
fresh goxl_test_docs; migrate goxl_test_docs
python3 tests/run_docs_tests.py "$(dsn goxl_test_docs)" || rc=1
dropdb --if-exists goxl_test_docs

echo; echo "== Mentions and notifications =="
fresh goxl_test_mentions; migrate goxl_test_mentions
python3 tests/run_mentions_tests.py "$(dsn goxl_test_mentions)" || rc=1
dropdb --if-exists goxl_test_mentions

echo; echo "== Files in chat =="
fresh goxl_test_chatfiles; migrate goxl_test_chatfiles
python3 tests/run_chatfiles_tests.py "$(dsn goxl_test_chatfiles)" || rc=1
dropdb --if-exists goxl_test_chatfiles

echo; echo "== Editing and deleting messages, presence =="
fresh goxl_test_chatedit; migrate goxl_test_chatedit
python3 tests/run_chat_edit_tests.py "$(dsn goxl_test_chatedit)" || rc=1
dropdb --if-exists goxl_test_chatedit

echo; echo "== Assistant: conversation history trimming and streamed replies =="
if command -v node >/dev/null; then node functions/assistant/history.test.mjs || rc=1
  node functions/assistant/stream.test.mjs || rc=1
  node ../tests/static_checks.cjs || rc=1
else echo "SKIP node not installed"; fi

echo; echo "== Auto daily log at 6:30 PM =="
fresh goxl_test_autolog; migrate goxl_test_autolog
python3 tests/run_autolog_tests.py "$(dsn goxl_test_autolog)" || rc=1
dropdb --if-exists goxl_test_autolog

echo; echo "== Migrations can be applied twice without error =="
migrate goxl_test_fixed && echo "PASS migration is re-runnable" || { echo "FAIL migration is not re-runnable"; rc=1; }

dropdb --if-exists goxl_test_baseline; dropdb --if-exists goxl_test_regress; dropdb --if-exists goxl_test_fixed
echo; [ $rc -eq 0 ] && echo "ALL SUITES PASSED" || echo "SOME SUITES FAILED"
exit $rc
