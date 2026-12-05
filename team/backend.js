/* GoXL Team Hub: real mode.
 *
 * Loaded after the main script in index.html. Does nothing unless team/config.js names a
 * Supabase project (LIVE). When it does, this file:
 *   1. signs the person in with Supabase Auth (email and password),
 *   2. loads what they are allowed to see into the same in-memory shape the demo uses
 *      (people, projects, S.tasks, ...), so every screen in index.html works unchanged,
 *   3. replaces each action function (startTimer, markDone, createTask, ...) with a
 *      database call, then reloads.
 *
 * Nothing here decides who may do what. The database does (Row Level Security and the
 * RPCs in supabase/schema.sql). A refused action comes back as a message and is shown.
 */
(function () {
  'use strict';
  if (!LIVE) return;
  const CFG = window.GOXL_CONFIG;
  const overlay = () => document.getElementById('overlay');
  if (!window.supabase) {
    overlay().innerHTML = '<div class="signin"><div class="card"><h2>GoXL Team Hub could not start</h2><p class="muted" style="margin:0">A required file did not load. Reload the page, and if this continues tell your Super Admin.</p></div></div>';
    return;
  }
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey);
  const must = r => { if (r.error) throw r.error; return r.data; };
  const rpc = async (fn, args) => must(await sb.rpc(fn, args || {}));

  // Database and auth messages are already written for people. A few generic ones are reworded.
  function say(e) {
    const m = (e && (e.message || e.error_description || e.msg)) || String(e);
    if (/row-level security|permission denied/i.test(m)) return 'Your role does not allow that.';
    if (/projects_name_key|duplicate key.*projects/i.test(m)) return 'A project with that name already exists.';
    if (/task_dependencies_pkey/i.test(m)) return 'That dependency already exists.';
    if (/JWT expired|invalid JWT/i.test(m)) return 'Your session has expired. Sign in again.';
    if (/Invalid login credentials/i.test(m)) return 'That email and password do not match an account.';
    if (/already registered|already been registered/i.test(m)) return 'An account with that email already exists. Sign in instead.';
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Could not reach the server. Check your connection and try again.';
    return m;
  }

  /* ---------- Loading: database rows -> the shapes index.html already renders ---------- */
  let lastSig = '', dirty = false, poll = null, channel = null, pendingAlerts = null;
  const stamp = iso => { const d = new Date(iso), t = tm(d.getTime()); return isoDay(d.getTime()) === today() ? t : dMon(d.getTime()) + ' ' + t; };

  async function loadAll() {
    const rs = (await Promise.all([
      sb.from('profiles').select('*').order('created_at'),   // '*' so the page still loads before a migration adds a column
      sb.from('role_permissions').select('role,perm,allowed'),
      sb.from('projects').select('id,name,description,lead_id').order('created_at'),
      sb.from('project_access').select('project_id,user_id'),
      sb.from('tasks').select('id,project_id,title,assignee_id,priority,status,est_hours,due_date').order('created_at'),
      sb.from('task_dependencies').select('task_id,depends_on_id'),
      sb.from('time_entries').select('*').order('started_at', { ascending: false }).limit(1000),
      sb.from('docs').select('*').order('created_at', { ascending: false }),
      sb.from('messages').select('*').order('id', { ascending: false }).limit(500),
      sb.from('lead_suggestions').select('id,project_id,nominee_id,suggested_by,status,decided_by,created_at'),
      sb.from('daily_logs').select('id,user_id,log_date,payload,submitted_at').gte('log_date', ago(45)),
      sb.from('audit_log').select('id,actor_id,action,created_at').order('id', { ascending: false }).limit(30),
      sb.from('invitations').select('email,full_name,job_title,role,project_ids,created_at').is('accepted_at', null).order('created_at')
    ])).map(must);
    const [prof, perms, projs, acc, tasks, deps, ents, docs, msgs, leads, logs, aud, invs] = rs;
    // Notifications, read markers and repeating tasks: loaded softly, so the page still works
    // before their migrations run.
    const soft = async q => { try { const r = await q; return r.error ? [] : (r.data || []); } catch (_) { return []; } };
    const [nts, rds, recs, sugs, briefs] = await Promise.all([
      soft(sb.from('notifications').select('*').order('id', { ascending: false }).limit(100)),
      soft(sb.from('chat_reads').select('channel,last_read_at')),
      soft(sb.from('task_recurrences').select('*').order('created_at')),
      soft(sb.from('ai_suggestions').select('*').gte('for_day', ago(7)).order('created_at', { ascending: false })),
      soft(sb.from('ai_briefings').select('*').order('created_at', { ascending: false }).limit(1))]);
    rs.push(nts, rds, recs, sugs, briefs);
    const sig = JSON.stringify(rs, (k, v) => k === 'last_seen_at' ? undefined : v);   // presence alone does not redraw the page
    const changed = sig !== lastSig; lastSig = sig;

    people.length = 0;
    prof.forEach((p, i) => people.push({
      id: p.id, name: p.full_name || p.email, email: p.email, role: p.job_title || ROLES[p.role] || '',
      cap: Number(p.weekly_capacity_hours), member: Number(p.weekly_capacity_hours) > 0, c: 'var(--c' + ((i % 7) + 1) + ')',
      rk: p.role, on: p.status === 'active', status: p.status,
      par: Number(p.max_parallel_timers) || 1,   // timers this person may run at once (set in the SQL editor)
      seen: p.last_seen_at ? Date.parse(p.last_seen_at) : 0,   // for the online dot
      autoLog: !!p.auto_daily_log,   // close my day at 6:30 PM
      acc: acc.filter(a => a.user_id === p.id).map(a => a.project_id)
    }));
    projects.length = 0;
    projs.forEach((p, i) => projects.push({ id: p.id, name: p.name, desc: p.description || '', lead: p.lead_id, c: 'var(--c' + ((i % 7) + 1) + ')' }));
    S.channels = [['general', 'general', null]].concat(projects.map(p => [p.id, p.name, p.id]));

    S.perms = {};
    Object.keys(ROLES).forEach(r => { S.perms[r] = {}; PERMS.forEach(([k]) => { S.perms[r][k] = r === 'super_admin'; }); });
    perms.forEach(x => { if (S.perms[x.role] && x.role !== 'super_admin') S.perms[x.role][x.perm] = !!x.allowed; });

    const seen = new Set(tasks.map(t => t.id));
    S.tasks = tasks.map(t => ({
      id: t.id, title: t.title, project: t.project_id, who: t.assignee_id || '', est: Number(t.est_hours), status: t.status,
      priority: t.priority, due: t.due_date || '',
      deps: deps.filter(d => d.task_id === t.id && seen.has(d.depends_on_id)).map(d => d.depends_on_id)
    }));
    S.entries = []; S.active = {};
    ents.filter(e => !e.task_id || seen.has(e.task_id)).forEach(e => {   // no task = general work
      const start = Date.parse(e.started_at);
      if (e.ended_at) S.entries.push({ id: e.id, person: e.user_id, task: e.task_id || '', note: e.note || '', start, end: Date.parse(e.ended_at), hidden: !!e.hidden, manual: e.source === 'manual' });
      else (S.active[e.user_id] = S.active[e.user_id] || []).push({ id: e.id, task: e.task_id || '', note: e.note || '', start, hidden: !!e.hidden });   // newest first
    });
    S.suggestions = sugs.map(x => ({
      id: x.id, kind: x.kind, title: x.title, body: x.body || '', payload: x.payload || {}, status: x.status,
      day: x.for_day, forUser: x.for_user || '', batch: x.batch || ''
    }));
    const b = briefs[0];
    S.briefing = b ? { day: b.for_day, summary: b.summary || '', people: b.people || [], batch: b.batch || '' } : null;
    S.recurrences = recs.map(r => ({
      id: r.id, title: r.title, project: r.project_id, who: r.assignee_id || '', est: Number(r.est_hours), priority: r.priority,
      pattern: r.pattern, days: r.days_of_week || [], from: r.starts_on || '', until: r.ends_on || '', active: !!r.active, last: r.last_run_on || ''
    }));
    S.docs = docs.map(d => ({
      id: d.id, name: d.name, type: d.file_type || 'file', ext: extOf(d.name) || d.file_type || '', project: d.project_id, owner: d.owner_id || '', upd: stamp(d.created_at), path: d.storage_path,
      body: d.preview_text || '', desc: d.description || '', size: Number(d.size_bytes) || 0, mime: d.mime_type || ''
    }));
    const seenMsg = S.msgs && S.msgs._live ? new Set(S.msgs.map(m => m.id)) : null;
    const seenNotif = S.notifs && S.notifs._live ? new Set(S.notifs.map(n => n.id)) : null;
    S.msgs = msgs.slice().reverse().map(m => ({ id: m.id, ch: m.channel, who: m.user_id, t: stamp(m.created_at), at: Date.parse(m.created_at), atIso: m.created_at, x: m.body, mentions: m.mentions || [], edited: !!m.edited_at,
      file: m.file_path ? { path: m.file_path, name: m.file_name || 'file', type: m.file_type || '', size: Number(m.file_size) || 0 } : null }));
    S.msgs._live = true;
    await signChatImages();
    S.notifs = nts.map(n => ({ id: n.id, kind: n.kind || 'mention', actor: n.actor_id || '', channel: n.channel,
      msg: n.message_id, task: n.task_id || '', excerpt: n.excerpt || '', when: stamp(n.created_at), read: !!n.read_at }));
    S.notifs._live = true;
    S.reads = {}; rds.forEach(r => { S.reads[r.channel] = Date.parse(r.last_read_at); });
    // What arrived since the last check, for alerts. Nothing on the first load.
    pendingAlerts = (seenMsg && seenNotif) ? { msgs: S.msgs.filter(m => !seenMsg.has(m.id) && m.who !== S.user), notifs: S.notifs.filter(n => !seenNotif.has(n.id) && !n.read) } : null;
    S.leadReqs = leads.map(l => ({ id: l.id, project: l.project_id, nominee: l.nominee_id, by: l.suggested_by, status: l.status, decidedBy: l.decided_by, at: Date.parse(l.created_at) }));
    // The name and date shown for a log always come from the database row, never from the stored text.
    S.logs = logs.map(l => { const p = P(l.user_id), b = l.payload || {};
      return Object.assign({ tasks: [], newTasksForOthers: [], wins: '', challenges: {}, learnings: {}, tomorrowPlan: '' }, b,
        { id: l.id, submittedAt: Date.parse(l.submitted_at), employee: Object.assign({}, b.employee, { name: p.name, role: p.role, date: l.log_date }) }); });
    S.audit = aud.map(a => ({ t: Date.parse(a.created_at), who: a.actor_id || '', x: a.action }));
    S.invites = invs;   // only a Super Admin receives any rows

    // Drop selections that point at things this person can no longer see.
    if (S.open && !['new', 'sheet', 'newproject', 'quickstart'].includes(S.open) && !seen.has(S.open)) S.open = null;
    if (!S.docs.some(d => d.id === S.docSel)) S.docSel = S.docs.length ? S.docs[0].id : '';
    if (S.fPerson !== 'all' && !people.some(p => p.id === S.fPerson)) S.fPerson = 'all';
    if (S.fProject !== 'all' && !projects.some(p => p.id === S.fProject)) S.fProject = 'all';
    if (S.docProj !== 'all' && !projects.some(p => p.id === S.docProj)) S.docProj = 'all';
    return changed;
  }

  const typing = () => { const a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
  // Background refresh. Never redraws the screen while someone is typing; it waits until they stop.
  async function refresh() {
    let changed;
    try { changed = await loadAll(); } catch (e) { return; }
    if (pendingAlerts && (pendingAlerts.msgs.length || pendingAlerts.notifs.length)) { const p = pendingAlerts; pendingAlerts = null; alertArrivals(p.msgs, p.notifs); }
    paintPresence();
    if (!changed && !dirty) return;
    if (typing()) {
      dirty = true;
      const b = document.getElementById('msgs');
      if (S.view === 'chat' && b) { const atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 40; b.innerHTML = msgList(); if (atEnd) b.scrollTop = b.scrollHeight; }
      return;
    }
    dirty = false; render();
  }
  document.addEventListener('focusout', () => { if (dirty) setTimeout(() => { if (dirty && !typing()) { dirty = false; render(); } }, 150); });

  // Runs one change, then reloads and redraws. Shows the database's own message if it is refused.
  async function run(fn, okMsg) {
    try {
      const r = await fn();
      await loadAll(); dirty = false; render();
      if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
      return r;
    } catch (e) {
      toast(say(e));
      try { await loadAll(); dirty = false; render(); } catch (_) { /* keep the current screen */ }
      return null;
    }
  }

  /* ---------- Actions: each replaces the demo function of the same name ---------- */
  audit = function () {};            // the database writes its own audit log
  sysMsg = function (pid, text) { sb.from('messages').insert({ channel: pid, user_id: S.user, body: text }).then(() => {}); };

  startTimer = function (pid, tid) {
    if (runOf(pid, tid)) return;
    return run(() => rpc('start_timer', { p_task: tid }), () => startedMsg(pid));
  };
  startGeneral = (pid, note) => run(() => rpc('start_general_timer', { p_note: note }), () => startedMsg(pid));
  pauseTimer = () => { const n = runs(S.user).length; return run(() => rpc('stop_timer'), n > 1 ? 'All timers paused. Time saved.' : 'Timer paused. Time saved.'); };
  pauseOne = id => run(() => rpc('stop_timer_entry', { p_entry: id }), 'Timer paused. Time saved.');
  markDone = tid => run(() => rpc('complete_task', { p_task: tid }), ids => {
    const freed = (ids || []).map(i => T(i)).filter(Boolean);
    return freed.length ? 'Done. Unblocked: ' + freed.map(x => x.title).join(', ') : 'Done. Timer stopped and end time saved.';
  });
  reopenTask = tid => run(() => rpc('reopen_task', { p_task: tid }), 'Task reopened.');
  addDep = function (tid, did) {
    if (!did) return;
    const wasDoing = T(tid) && T(tid).status === 'doing', dep = T(did);
    return run(async () => must(await sb.from('task_dependencies').insert({ task_id: tid, depends_on_id: did, created_by: S.user })),
      () => wasDoing && T(tid) && T(tid).status === 'todo' ? 'Dependency added. Task paused until ' + (dep ? dep.title : 'it') + ' is done.' : 'Dependency added.');
  };
  removeDep = (tid, did) => run(async () => must(await sb.from('task_dependencies').delete().eq('task_id', tid).eq('depends_on_id', did)), 'Dependency removed.');
  setPriority = (tid, v) => run(async () => must(await sb.from('tasks').update({ priority: v }).eq('id', tid)), 'Priority set to ' + PRIO[v].n + '.');
  setDue = (tid, v) => run(async () => must(await sb.from('tasks').update({ due_date: v || null }).eq('id', tid)), v ? 'Due date saved.' : 'Due date cleared.');
  assignTask = (tid, pid) => run(async () => must(await sb.from('tasks').update({ assignee_id: pid || null }).eq('id', tid)), () => pid ? 'Reassigned to ' + P(pid).name + '.' : 'Task is now unassigned.');
  renameTask = (tid, title) => {
    title = String(title || '').trim(); const t = T(tid);
    if (!title) { toast('A task needs a title.'); render(); return; }
    if (!t || title === t.title) return;
    return run(async () => must(await sb.from('tasks').update({ title: title.slice(0, 200) }).eq('id', tid)), 'Task renamed.');
  };
  setEst = (tid, v) => {
    const n = Number(v), t = T(tid);
    if (!(n > 0)) { toast('The estimate must be more than zero.'); render(); return; }
    if (!t || n === t.est) return;
    return run(async () => must(await sb.from('tasks').update({ est_hours: n }).eq('id', tid)), 'Estimate saved.');
  };
  logTime = (tid, note, startMs, minutes) => {
    minutes = Math.round(Number(minutes) || 0); note = String(note || '').trim();
    if (!tid && !note) return toast('Say which task this time is for, or what you were doing.');
    if (minutes < 1) return toast('Say how long the work took.');
    if (!startMs) return toast('Pick the day and the time it started.');
    return run(() => rpc('log_time', { p_task: tid || null, p_note: note, p_start: new Date(startMs).toISOString(), p_minutes: minutes }),
      'Logged ' + h(minutes) + '.');
  };
  deleteEntry = id => run(() => rpc('delete_time_entry', { p_entry: id }), 'Time entry removed.');

  createRecurrence = f => {
    if (!f.title) return toast('Give the repeating task a title.');
    return run(async () => {
      must(await sb.from('task_recurrences').insert({
        project_id: f.project, title: f.title, assignee_id: f.who || null, priority: f.priority,
        est_hours: f.est, pattern: f.pattern, days_of_week: f.pattern === 'weekly' ? [new Date().getDay()] : [],
        starts_on: isoDay(Date.now()), created_by: S.user
      }));
      await rpc('materialise_recurring_tasks', { p_date: isoDay(Date.now()) });
    }, 'Set to repeat. Today\'s task is ready if it falls today.');
  };
  stopRecurrence = id => run(async () => must(await sb.from('task_recurrences').update({ active: false }).eq('id', id)),
    'Stopped repeating. The tasks already created stay.');
  resumeRecurrence = id => run(async () => {
    must(await sb.from('task_recurrences').update({ active: true }).eq('id', id));
    await rpc('materialise_recurring_tasks', { p_date: isoDay(Date.now()) });
  }, 'Repeating again.');
  deleteRecurrence = id => run(async () => must(await sb.from('task_recurrences').delete().eq('id', id)),
    'Repeat removed. The tasks already created stay.');
  // Nightly pg_cron does this; calling it on load means a repeat still appears if cron is not set up.
  materialiseRepeats = () => { rpc('materialise_recurring_tasks', { p_date: isoDay(Date.now()) }).catch(() => {}); return 0; };

  /* ---------- Assistant ---------- */
  // The Claude API key lives in the Edge Function's secrets. The browser only ever
  // sends the person's own session token, and the function acts as that person.
  async function callAssistant(payload) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Your session has expired. Sign in again.');
    const r = await fetch(CFG.supabaseUrl.replace(/\/$/, '') + '/functions/v1/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify(payload)
    });
    let body = {};
    try { body = await r.json(); } catch (_) { /* a gateway error with no body */ }
    if (!r.ok || body.error) throw new Error(body.error || 'The assistant could not be reached (' + r.status + ').');
    return body;
  }

  // The step line under the dots while we wait. Nothing is polled; it is only there so a
  // ten-second wait does not look like a hung page.
  const AI_WAIT = ['Reading your work', 'Checking your tasks', 'Working it out', 'Almost there'];
  // Reads the streamed reply and paints it as it arrives. Falls back to the plain
  // JSON turn if this browser (or a proxy in front of it) cannot stream.
  async function streamAssistant(payload, onEvent) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Your session has expired. Sign in again.');
    const r = await fetch(CFG.supabaseUrl.replace(/\/$/, '') + '/functions/v1/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify(Object.assign({ stream: true }, payload))
    });
    if (!r.ok) {
      let body = {}; try { body = await r.json(); } catch (_) { /* a gateway error with no body */ }
      throw new Error(body.error || 'The assistant could not be reached (' + r.status + ').');
    }
    if (!r.body || !r.body.getReader) throw new Error('NO_STREAM');
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const body = line.slice(5).trim(); if (!body) continue;
          try { onEvent(JSON.parse(body)); } catch (_) { /* half a frame is not ours to fix */ }
        }
      }
    }
  }

  askAI = async function (text) {
    text = String(text || '').trim(); if (!text) return;
    S.ai.msgs.push({ role: 'user', text, at: Date.now() });
    S.ai.draft = ''; S.ai.err = ''; S.ai.last = text; S.ai.busy = true; S.ai.step = AI_WAIT[0]; render();
    let i = 0;
    const tick = setInterval(() => {
      S.ai.step = AI_WAIT[Math.min(++i, AI_WAIT.length - 1)];
      const el = document.querySelector('#aifeed .aib .muted'); if (el) el.textContent = S.ai.step;
    }, 2500);
    let reply = null;                       // the message being written, once words start
    const paint = () => { const el = document.querySelector('#aifeed .aim:last-child .aib .streaming'); if (el) el.textContent = reply.text; };
    try {
      let failed = null;
      await streamAssistant({ message: text, conversation_id: S.ai.conv }, ev => {
        if (ev.type === 'start') { S.ai.conv = ev.conversation_id || S.ai.conv; return; }
        if (ev.type === 'tool') { S.ai.step = AI_DID[ev.name] || 'Working it out'; S.ai.toolsNow = (S.ai.toolsNow || []).concat(ev.name);
          const el = document.querySelector('#aifeed .aib .muted'); if (el) el.textContent = S.ai.step; return; }
        if (ev.type === 'step') { S.ai.step = ev.text; return; }
        if (ev.type === 'delta') {
          if (!reply) { reply = { role: 'assistant', text: '', at: Date.now(), tools: [], streaming: true };
                        S.ai.msgs.push(reply); S.ai.busy = false; render(); }
          reply.text += ev.text; paint(); return;
        }
        if (ev.type === 'error') { failed = ev.message; return; }
        if (ev.type === 'done') {
          S.ai.conv = ev.conversation_id || S.ai.conv;
          if (!reply) { reply = { role: 'assistant', text: 'Done.', at: Date.now(), tools: [] }; S.ai.msgs.push(reply); }
          reply.tools = ev.tools_used || S.ai.toolsNow || []; reply.streaming = false;
          if (ev.cut) reply.text += '\n\nThat turned into more steps than I am allowed in one go. Ask me for the next part.';
        }
      });
      if (failed) throw new Error(failed);
      S.ai.busy = false; S.ai.step = ''; S.ai.toolsNow = [];
      await loadAll(); dirty = false;        // it may have changed tasks, timers or time
    } catch (e) {
      if (String(e && e.message) === 'NO_STREAM') {                 // older browser: ask again, plainly
        try {
          const r = await callAssistant({ message: text, conversation_id: S.ai.conv });
          S.ai.conv = r.conversation_id || S.ai.conv;
          S.ai.msgs.push({ role: 'assistant', text: r.reply || 'Done.', at: Date.now(), tools: r.tools_used || [] });
          await loadAll(); dirty = false;
        } catch (e2) { S.ai.err = say(e2); }
      } else {
        if (reply && !reply.text) S.ai.msgs.pop();                  // nothing was written: leave no empty bubble
        S.ai.err = say(e);
      }
      S.ai.busy = false; S.ai.step = ''; S.ai.toolsNow = [];
    }
    clearInterval(tick); render();
  };

  refreshInsights = async function () {
    S.sugBusy = true; S.ai.err = ''; render();
    try {
      await callAssistant({ mode: 'insights' });
      await loadAll(); dirty = false;
      const open = S.suggestions.filter(x => x.status === 'open').length;
      toast(open ? open + ' suggestion' + (open > 1 ? 's' : '') + ' from your week.' : 'Nothing worth flagging in your week.');
    } catch (e) { toast(say(e)); }
    S.sugBusy = false; render();
  };

  // The thread from last time. Stored messages are API content blocks, so the text
  // blocks become the bubbles and the tool calls become the chips under them.
  loadChat = async function () {
    if (S.ai.loaded || S.ai.busy) return;
    S.ai.loaded = true;
    try {
      const conv = (await sb.from('ai_conversations').select('id').order('updated_at', { ascending: false }).limit(1)).data;
      if (!conv || !conv.length) return;
      const rows = (await sb.from('ai_messages').select('role,content,created_at').eq('conversation_id', conv[0].id).order('id').limit(40)).data || [];
      const msgs = [];
      rows.forEach(m => {
        const blocks = Array.isArray(m.content) ? m.content : [];
        const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
        const tools = blocks.filter(b => b.type === 'tool_use').map(b => b.name);
        if (text) msgs.push({ role: m.role, text, at: Date.parse(m.created_at), tools: [] });
        if (tools.length && msgs.length) msgs[msgs.length - 1].tools = tools;   // the call belongs to the message that made it
      });
      if (!msgs.length) return;
      S.ai.conv = conv[0].id; S.ai.msgs = msgs; S.ai.msgs.forEach(m => { m.spoken = true; });   // not read aloud on arrival
      render();
    } catch (_) { /* an older database has no assistant tables */ }
  };

  // quiet = the morning's own run: no toast, and a failure says nothing. Pressing
  // the button is loud, because then somebody is waiting for an answer.
  refreshBriefing = async function (quiet) {
    if (S.briefBusy) return;
    S.briefBusy = true; render();
    try {
      await callAssistant({ mode: 'briefing' });
      await loadAll(); dirty = false;
      const n = S.suggestions.filter(x => x.status === 'open' && x.kind === 'task' && x.forUser).length;
      if (!quiet) toast(n ? 'Your week, read. ' + n + ' task' + (n > 1 ? 's' : '') + ' proposed.' : 'Your week, read. Nothing worth adding today.');
    } catch (e) { if (!quiet) toast(say(e)); }
    S.briefBusy = false; render();
  };
  // The uploaded plan: the sheet's rows go up, proposed tasks come back as cards.
  // Nothing is created here — every one of them still waits for a click.
  readPlan = async function () {
    if (!S.plan.rows || !S.plan.rows.length) return;
    S.plan.busy = true; S.plan.batch = ''; S.plan.unresolved = []; S.open = null; S.view = 'tasks'; render();
    try {
      const r = await callAssistant({ mode: 'plan', rows: S.plan.rows, sheet: S.plan.sheet });
      S.plan.batch = r.batch || ''; S.plan.unresolved = r.unresolved || [];
      await loadAll(); dirty = false;
      const n = (r.suggestions || []).length;
      toast(n ? n + ' task' + (n === 1 ? '' : 's') + ' read from your plan. Check them, then add.'
              : 'Nothing in that sheet could be turned into a task.');
    } catch (e) { toast(say(e)); S.plan.sheet = ''; }
    S.plan.busy = false; S.plan.rows = null; render();
  };

  // A roadmap document: the assistant reads it and schedules the days it covers.
  // Same cards, same single "Add all" — only the source is a document, not a sheet.
  planFromDoc = async function (docId) {
    const d = S.docs.find(x => x.id === docId);
    if (!d) return;
    if (!d.body) return toast('Press "Read for the assistant" first, so it can see what is in there.');
    S.plan.busy = true; S.plan.batch = ''; S.plan.unresolved = []; S.plan.covers = '';
    S.plan.sheet = d.name; S.plan.step = 'Reading ' + d.name + ' and planning the days it covers…';
    S.open = null; S.view = 'tasks'; render();
    try {
      const r = await callAssistant({ mode: 'roadmap', doc_id: docId });
      S.plan.batch = r.batch || ''; S.plan.unresolved = r.unresolved || []; S.plan.covers = r.covers || '';
      await loadAll(); dirty = false;
      const n = (r.suggestions || []).length;
      toast(n ? n + ' task' + (n === 1 ? '' : 's') + ' planned' + (r.covers ? ' — ' + r.covers : '') + '. Check them, then add.'
              : 'Nothing in that document could be turned into tasks.');
    } catch (e) { toast(say(e)); S.plan.sheet = ''; }
    S.plan.busy = false; S.plan.step = ''; render();
  };

  acceptPlan = function () {
    const batch = S.plan.batch;
    const open = S.suggestions.filter(x => x.status === 'open' && x.batch === batch && x.kind === 'task');
    if (!batch || !open.length) return toast('Nothing left to add.');
    return run(() => rpc('ai_accept_batch', { p_batch: batch }), rows => {
      const made = (rows || []).filter(r => r.task).length, failed = (rows || []).filter(r => r.error);
      return failed.length
        ? made + ' added. ' + failed.length + ' could not be: ' + failed[0].error
        : made + ' task' + (made === 1 ? '' : 's') + ' added from your plan.';
    });
  };

  // One call adds every open card of this morning's batch. Anything the database
  // refuses stays on the list with its reason, rather than stopping the rest.
  acceptBatch = function () {
    const batch = S.briefing && S.briefing.batch;
    const open = S.suggestions.filter(x => x.status === 'open' && x.kind === 'task' && x.batch === batch);
    if (!batch || !open.length) return toast('Nothing left to add.');
    return run(() => rpc('ai_accept_batch', { p_batch: batch }), rows => {
      const made = (rows || []).filter(r => r.task).length, failed = (rows || []).filter(r => r.error);
      return failed.length
        ? made + ' added. ' + failed.length + ' could not be: ' + failed[0].error
        : made + ' task' + (made === 1 ? '' : 's') + ' added.';
    });
  };

  acceptSuggestion = id => run(() => rpc('ai_accept_suggestion', { p_id: id }), 'Added.');
  dismissSuggestion = id => run(() => rpc('ai_dismiss_suggestion', { p_id: id }), 'Dismissed.');

  // The database removes the task's time entries and dependencies with it (on delete cascade).
  deleteTask = tid => run(async () => { must(await sb.from('tasks').delete().eq('id', tid)); if (S.open === tid) S.open = null; },
    'Task deleted. Its time entries went with it.');
  createTask = f => run(async () => {
    const t = must(await sb.from('tasks').insert({ project_id: f.project, title: f.title, assignee_id: f.who || null, est_hours: f.est, priority: f.priority, due_date: f.due || null, created_by: S.user }).select('id').single());
    S.open = t.id;
  }, 'Task created.');

  importSheet = function () {
    const R = S.sheetRows; if (!R || !R.rows) return;
    if (!can('uploadSheet')) return toast('Your role cannot upload task sheets.');
    const ok = R.rows.filter(r => !r.errs.length); if (!ok.length) return;
    let skipped = 0;
    return run(async () => {
      const made = must(await sb.from('tasks').insert(ok.map(r => ({ project_id: r.proj.id, title: r.title, assignee_id: r.m.id, est_hours: r.est, priority: r.pr, due_date: r.due || null, created_by: S.user }))).select('id,title'));
      const byTitle = {}; S.tasks.forEach(t => { byTitle[t.title.toLowerCase()] = t.id; }); made.forEach(t => { byTitle[t.title.toLowerCase()] = t.id; });
      for (let i = 0; i < ok.length; i++) for (const dt of ok[i].depTitles) {
        const dep = byTitle[dt.toLowerCase()], me = made[i] && made[i].id;
        if (!dep || !me || dep === me) { skipped++; continue; }
        const r = await sb.from('task_dependencies').insert({ task_id: me, depends_on_id: dep, created_by: S.user });
        if (r.error) skipped++;
      }
      S.sheetRows = null; S.sheetText = ''; S.open = null;
    }, () => 'Imported ' + ok.length + ' task' + (ok.length === 1 ? '' : 's') + (skipped ? '. ' + skipped + ' dependency link(s) skipped.' : '.'));
  };

  setRole = (pid, rk) => run(() => rpc('admin_set_role', { p_user: pid, p_role: rk }), () => P(pid).name + ' is now ' + ROLES[rk] + '.');
  toggleOn = function (pid) {
    const p = P(pid), next = p.on ? 'inactive' : 'active';
    return run(() => rpc('admin_set_status', { p_user: pid, p_status: next }),
      () => next === 'active' ? P(pid).name + ' can sign in now.' : P(pid).name + ' can no longer sign in. Their timer was stopped.');
  };
  setAccess = (pid, pr, on) => run(() => rpc('admin_set_project_access', { p_project: pr, p_user: pid, p_allowed: !!on }), () => 'Access updated for ' + P(pid).name + '.');
  setPerm = (r, k, on) => run(() => rpc('admin_set_permission', { p_role: r, p_perm: k, p_allowed: !!on }), 'Permission updated for ' + ROLES[r] + '.');

  addDocFile = function (f, pid) {
    if (f.size > MAX_DOC) { toast(f.name + ' is larger than 50 MB.'); return; }
    return run(async () => {
      if (!pid) throw new Error('Choose a project for this document first.');
      const safe = f.name.replace(/[^\w.\-]+/g, '_').slice(-120), path = pid + '/' + crypto.randomUUID() + '-' + safe;
      must(await sb.storage.from('project-docs').upload(path, f, { contentType: f.type || 'application/octet-stream' }));
      // PDF, Word and PowerPoint are read here too, so a roadmap is searchable the moment it lands.
      let preview = '';
      try { preview = await extractDocText(f, f.name); } catch (_) { preview = ''; }
      const row = { project_id: pid, name: f.name, file_type: (extOf(f.name) || 'file').slice(0, 12), owner_id: S.user, storage_path: path, preview_text: preview };
      let r = await sb.from('docs').insert(Object.assign({ size_bytes: f.size, mime_type: f.type || '' }, row)).select('id').single();
      if (r.error && /size_bytes|mime_type/.test(r.error.message || '')) r = await sb.from('docs').insert(row).select('id').single();   // before the docs-details migration
      if (r.error) { await sb.storage.from('project-docs').remove([path]); throw r.error; }   // do not leave a file without its record
      S.docSel = r.data.id; S.docProj = pid; S.docEdit = true;
    }, 'Uploaded ' + f.name + '. Add a short description so others know what it is.');
  };
  docUrl = async d => d.path ? must(await sb.storage.from('project-docs').createSignedUrl(d.path, 600)).signedUrl : null;

  // Reads an already-uploaded document so the assistant can use it. The file is
  // fetched with the person's own signed link and the text never leaves their browser
  // except to this project's own row.
  readDoc = async function (id) {
    const d = S.docs.find(x => x.id === id); if (!d) return;
    S.docReading = id; render();
    try {
      const url = await docUrl(d);
      if (!url) throw new Error('The file is not available.');
      const res = await fetch(url);
      if (!res.ok) throw new Error('The file could not be downloaded.');
      const text = await extractDocText(await res.blob(), d.name);
      if (!text) throw new Error('No text could be read from this file. A scanned PDF holds pictures, not words.');
      const n = await rpc('set_doc_text', { p_doc: id, p_text: text });
      S.docReading = '';
      await loadAll(); dirty = false; render();
      toast('Read ' + Number(n).toLocaleString() + ' characters from ' + d.name + '.');
    } catch (e) {
      S.docReading = ''; render(); toast(say(e));
    }
  };
  setDocDesc = (id, text) => run(async () => {
    const r = must(await sb.from('docs').update({ description: text }).eq('id', id).select('id'));
    if (!r.length) throw new Error('Only the person who uploaded this document, or a Super Admin, can change its description.');
    S.docEdit = false;
  }, 'Description saved.');
  openDoc = async function (id) {
    const d = S.docs.find(x => x.id === id); if (!d || !d.path) return;
    const w = window.open('about:blank', '_blank');   // opened now, while the click still counts, so it is not blocked as a pop-up
    try {
      const r = must(await sb.storage.from('project-docs').createSignedUrl(d.path, 120));
      if (w) { w.opener = null; w.location = r.signedUrl; } else window.location = r.signedUrl;
    } catch (e) { if (w) w.close(); toast(say(e)); }
  };
  createProject = async function () {
    if (!can('addProject')) return toast('Your role cannot create projects.');
    const name = $('#npName').value.trim(), desc = $('#npDesc').value.trim();
    if (!name) return toast('Give the project a name.');
    const files = S.npFiles || []; S.npFiles = [];
    let pid = null;
    await run(async () => {
      pid = must(await sb.from('projects').insert({ name, description: desc, created_by: S.user }).select('id').single()).id;
      S.open = null; S.view = 'projects';
    }, 'Project "' + name + '" created' + (files.length ? '. Uploading ' + files.length + ' document(s).' : '.'));
    if (pid) for (const f of files) await addDocFile(f, pid);
  };

  suggestLead = (pid, nid) => run(async () => {
    await rpc('suggest_project_lead', { p_project: pid, p_nominee: nid });
    sysMsg(pid, 'Suggested ' + P(nid).name + ' as project lead. Waiting for a Founder or Super Admin to approve.');
  }, 'Suggestion sent. A Founder or Super Admin needs to approve it.');
  decideLead = function (rid, ok) {
    const r = S.leadReqs.find(x => x.id === rid); if (!r) return;
    const n = P(r.nominee), p = PR(r.project);
    return run(async () => {
      await rpc('decide_lead_suggestion', { p_id: rid, p_approve: !!ok });
      sysMsg(r.project, ok ? n.name + ' is now the project lead.' : 'The suggestion of ' + n.name + ' as project lead was not approved.');
    }, ok ? n.name + ' is now lead of ' + (p ? p.name : 'the project') + '.' : 'Suggestion rejected.');
  };

  sendMsg = async function () {
    const i = $('#msgIn'), x = i.value.trim(), at = S.attach;
    if (!x && !at) return;
    if (x.length > MAX_MSG) return toast('That message is too long: ' + x.length + ' characters. The limit is ' + MAX_MSG + '. Split it, or upload it to Docs.');
    if (at && at.busy) return;
    i.value = ''; i.style.height = ''; const mentions = mentionsIn(x); S.mentionPick.clear(); S.mbox = null; const mb = $('#mbox'); if (mb) mb.innerHTML = '';
    const row = { channel: S.channel, user_id: S.user, body: x.slice(0, MAX_MSG) };

    // The file goes up first. If the message then fails to insert we take the
    // object back out, rather than leave a file nobody can reach.
    let path = '';
    if (at) {
      at.busy = true; paintAttach();
      path = S.channel + '/' + crypto.randomUUID() + '-' + at.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
      const up = await sb.storage.from('chat-files').upload(path, at.file, { contentType: at.type || 'application/octet-stream' });
      at.busy = false;
      if (up.error) { i.value = x; paintAttach(); return toast(say(up.error)); }
      Object.assign(row, { file_path: path, file_name: at.name, file_type: at.type || '', file_size: at.size });
      S.attach = null; paintAttach(); const fi = $('#chatFile'); if (fi) fi.value = '';
    }

    let r = await sb.from('messages').insert(mentions.length ? Object.assign({ mentions }, row) : row);
    if (r.error && mentions.length && /mentions/.test(r.error.message || '')) r = await sb.from('messages').insert(row);   // before the mentions migration
    if (r.error && path && /file_path|file_name|file_type|file_size/.test(r.error.message || '')) {
      await sb.storage.from('chat-files').remove([path]);
      return toast('Files in chat need the latest migration. Run supabase/migrations/20261207090000_chat_files.sql, then try again.');
    }
    if (r.error) { i.value = x; if (path) await sb.storage.from('chat-files').remove([path]); return toast(say(r.error)); }
    if (mentions.length) toast('Sent. ' + mentions.map(id => P(id).name).join(', ') + (mentions.length === 1 ? ' was' : ' were') + ' notified.');
    try { await loadAll(); } catch (_) { return; }
    delete S.chatDrafts[S.channel]; S.newFrom[S.channel] = 0;
    const b = $('#msgs'); if (b) { b.innerHTML = msgList(); b.scrollTop = b.scrollHeight; }
  };

  saveMsgEdit = (id, text) => run(async () => {
    const r = must(await sb.from('messages').update({ body: text }).eq('id', id).select('id'));
    if (!r.length) throw new Error('Only the person who wrote a message can edit it.');
    S.editing = null;
  }, 'Message updated.');
  deleteMsg = id => run(async () => {
    const m = S.msgs.find(x => String(x.id) === String(id));
    const r = must(await sb.from('messages').delete().eq('id', id).select('id'));
    if (!r.length) throw new Error('Only the person who wrote a message, or a Super Admin, can delete it.');
    // The row is gone; take its file with it, so the bucket does not fill up
    // with things no message points at any more.
    if (m && m.file && m.file.path) await sb.storage.from('chat-files').remove([m.file.path]);
  }, 'Message deleted.');

  // Images shown inline need a URL the <img> can load, and a private bucket
  // gives out only short-lived ones. Sign the recent ones in a single call and
  // remember them until they are nearly expired, so scrolling costs nothing.
  const signedUrls = new Map();
  async function signChatImages() {
    const isImg = f => f && (/^image\//.test(f.type || '') || /\.(png|jpe?g|gif|webp|svg)$/i.test(f.name || ''));
    const now = Date.now();
    const want = S.msgs.filter(m => isImg(m.file)).slice(-60);
    want.forEach(m => { const c = signedUrls.get(m.file.path); if (c && c.until > now) m.file.url = c.url; });
    const missing = [...new Set(want.filter(m => !m.file.url).map(m => m.file.path))];
    if (!missing.length) return;
    const r = await sb.storage.from('chat-files').createSignedUrls(missing, 3600);
    if (r.error || !r.data) return;                       // the cards still open on click
    const byPath = new Map(r.data.filter(x => x.signedUrl).map(x => [x.path, x.signedUrl]));
    byPath.forEach((url, path) => signedUrls.set(path, { url, until: now + 55 * 60000 }));
    want.forEach(m => { if (!m.file.url && byPath.has(m.file.path)) m.file.url = byPath.get(m.file.path); });
  }

  // A private file has no permanent URL: ask for a short-lived one each time.
  openChatFile = async function (id) {
    const m = S.msgs.find(x => String(x.id) === String(id));
    if (!m || !m.file || !m.file.path) return toast('That file is not available.');
    try {
      const r = must(await sb.storage.from('chat-files').createSignedUrl(m.file.path, 300));
      window.open(r.signedUrl, '_blank', 'noopener');
    } catch (e) { toast(say(e)); }
  };
  // Presence: check in now, every minute, and whenever the tab comes back into view.
  const touch = () => { if (!document.hidden) sb.rpc('touch_presence').then(() => {}, () => {}); };
  setInterval(touch, 60000);
  document.addEventListener('visibilitychange', touch);

  persistRead = (ch, at) => {
    S.reads[ch] = at; const m = S.msgs.filter(x => x.ch === ch && x.at === at)[0];
    sb.from('chat_reads').upsert({ user_id: S.user, channel: ch, last_read_at: m && m.atIso ? m.atIso : new Date(at).toISOString() }, { onConflict: 'user_id,channel' }).then(() => {});
  };
  markNotifRead = id => { const n = S.notifs.find(x => x.id === id); if (n) n.read = true; sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id).then(() => {}); };
  markAllNotifsRead = () => { S.notifs.forEach(n => { n.read = true; }); sb.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null).then(() => {}); };

  setAutoLog = on => run(async () => {
    must(await sb.rpc('set_auto_daily_log', { p_on: on }));
    P(S.user).autoLog = on;
  }, on ? 'On. Your day closes by itself at 6:30 PM.' : 'Off. Your day will not close by itself.');
  autoCloseMyDay = async () => {
    const r = await sb.rpc('auto_close_my_day');
    if (r.error) return;   // before the migration, or offline: the schedule still runs on the server
    if (r.data === 'skipped') return;
    try { await loadAll(); } catch (_) { /* show what we have */ }
    delete S.drafts[S.user];
    toast(r.data === 'submitted' ? '6:30 PM: timers stopped and your daily log was submitted.' : '6:30 PM: your timers were stopped.');
    render();
  };
  saveLog = async function (log) {
    const existed = !!myLog(log.employee.date);
    const payload = JSON.parse(JSON.stringify(log)); delete payload.id;
    const r = await sb.from('daily_logs').upsert({ user_id: S.user, log_date: log.employee.date, payload, submitted_at: new Date().toISOString() }, { onConflict: 'user_id,log_date' });
    if (r.error) { toast(say(r.error)); return null; }
    try { await loadAll(); } catch (_) { /* the caller redraws with what we have */ }
    return existed;
  };

  signOut = async function () {
    stopLive();
    try { await sb.auth.signOut(); } catch (_) { /* signing out locally is enough */ }
    location.reload();
  };

  /* ---------- Inviting people (Admin screen) ----------
   * The Super Admin records an email, role and projects. When that person creates an account with
   * the same email they are let straight in with that role and those projects. No email is sent. */
  window.liveInviteCard = function () {
    const roles = Object.keys(ROLES).filter(k => k !== 'super_admin'), inv = S.invites || [];
    return `<div class="card"><h2>Invite a person</h2><form id="invform" style="display:flex;flex-direction:column;gap:10px" novalidate>
      <label class="field">Work email<input type="email" id="inEmail" placeholder="name@goxl.in" autocomplete="off"></label>
      <label class="field">Full name<input type="text" id="inName" placeholder="Full name" autocomplete="off"></label>
      <label class="field">Job title<input type="text" id="inJob" placeholder="For example, QA engineer" autocomplete="off"></label>
      <label class="field">Role<select id="inRole">${roles.map(k => `<option value="${k}" ${k === 'member' ? 'selected' : ''}>${ROLES[k]}</option>`).join('')}</select></label>
      ${projects.length ? `<div class="field">Projects<div class="meta" style="font-weight:400">${projects.map(p => `<label style="display:inline-flex;gap:6px;align-items:center;color:var(--ink)"><input type="checkbox" data-invproj="${p.id}">${esc(p.name)}</label>`).join('')}</div></div>` : ''}
      <button class="btn pri" type="submit" style="align-self:flex-start">Invite</button>
      <p class="muted" style="margin:0">No email is sent. Ask the person to open the Team Hub and create an account with this email; they get in straight away with this role and these projects. Anyone who signs up without an invitation still waits for your approval.</p></form>
      ${inv.length ? `<div class="sec" style="margin-top:14px"><h3>Waiting to sign up (${inv.length})</h3><div class="list">${inv.map(i => `<div class="li"><div class="grow"><div><b>${esc(i.full_name || i.email)}</b> <span class="chip">${esc(ROLES[i.role] || i.role)}</span></div><div class="muted">${esc(i.email)}${(i.project_ids || []).length ? ' · ' + i.project_ids.map(id => PR(id)).filter(Boolean).map(p => esc(p.name)).join(', ') : ' · no projects yet'}</div></div><button class="btn sm danger" data-inv-cancel="${esc(i.email)}">Cancel</button></div>`).join('')}</div></div>` : ''}</div>`;
  };
  document.addEventListener('submit', e => {
    if (e.target.id !== 'invform') return;
    e.preventDefault();
    const email = $('#inEmail').value.trim(), name = $('#inName').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) return toast('Enter the person\'s email address.');
    if (!name) return toast('Enter the person\'s name.');
    const projs = [...document.querySelectorAll('[data-invproj]:checked')].map(x => x.dataset.invproj);
    run(() => rpc('admin_invite', { p_email: email, p_full_name: name, p_job_title: $('#inJob').value.trim(), p_role: $('#inRole').value, p_projects: projs }),
      name + ' is invited. Ask them to create an account with ' + email.toLowerCase() + '.');
  });
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-inv-cancel]'); if (!el) return;
    run(() => rpc('admin_cancel_invite', { p_email: el.dataset.invCancel }), 'Invitation cancelled.');
  });

  /* ---------- Live updates ---------- */
  function startLive() {
    stopLive();
    poll = setInterval(refresh, 20000);
    window.addEventListener('focus', refresh);
    if (CFG.realtime !== false) {
      let t = null; const soon = () => { clearTimeout(t); t = setTimeout(refresh, 400); };
      try { channel = sb.channel('goxl-hub').on('postgres_changes', { event: '*', schema: 'public' }, soon).subscribe(); } catch (_) { channel = null; }
    }
  }
  function stopLive() {
    if (poll) clearInterval(poll); poll = null;
    window.removeEventListener('focus', refresh);
    if (channel) { try { sb.removeChannel(channel); } catch (_) {} channel = null; }
  }

  /* ---------- Sign-in ---------- */
  let mode = 'in', note = '', busy = false;
  function showAuth() {
    const up = mode === 'up';
    overlay().innerHTML = `<div class="signin"><form class="card" id="authform" novalidate>
      <h2>${up ? 'Create your GoXL Team Hub account' : 'Sign in to GoXL Team Hub'}</h2>
      <p class="muted" style="margin:0">${up ? 'A Super Admin approves new accounts before they can see anything.' : 'Use your work email. You stay signed in on this device until you sign out.'}</p>
      ${up ? '<label class="field">Full name<input type="text" id="auName" autocomplete="name" required></label>' : ''}
      <label class="field">Email<input type="email" id="auEmail" autocomplete="email" required></label>
      <label class="field">Password<input type="password" id="auPass" autocomplete="${up ? 'new-password' : 'current-password'}" required minlength="8"></label>
      ${note ? `<div class="chip ${/^(Check|Account created)/.test(note) ? 'good' : 'bad'}" role="alert" style="align-self:flex-start;white-space:normal;height:auto;padding:6px 10px">${esc(note)}</div>` : ''}
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn pri" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Please wait…' : up ? 'Create account' : 'Sign in'}</button>
      <button class="btn" type="button" data-auth="${up ? 'in' : 'up'}">${up ? 'I already have an account' : 'Create an account'}</button></div>
    </form></div>`;
    const f = $(up ? '#auName' : '#auEmail'); if (f) f.focus();
  }
  function showGate(title, text) {
    overlay().innerHTML = `<div class="signin"><div class="card"><h2>${esc(title)}</h2><p class="muted" style="margin:0">${esc(text)}</p>
      <div style="display:flex;gap:8px"><button class="btn pri" data-auth="recheck">Check again</button><button class="btn" data-auth="out">Sign out</button></div></div></div>`;
  }
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-auth]'); if (!el) return;
    const a = el.dataset.auth;
    if (a === 'in' || a === 'up') { mode = a; note = ''; showAuth(); }
    else if (a === 'out') signOut();
    else if (a === 'recheck') start();
  });
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'authform') return;
    e.preventDefault(); if (busy) return;
    const email = $('#auEmail').value.trim(), pass = $('#auPass').value, name = mode === 'up' ? $('#auName').value.trim() : '';
    const again = msg => { note = msg; busy = false; showAuth(); $('#auEmail').value = email; if ($('#auName')) $('#auName').value = name; };
    if (mode === 'up' && !name) return again('Enter your full name.');
    if (!/^\S+@\S+\.\S+$/.test(email)) return again('Enter your email address.');
    if (pass.length < 8) return again('Use a password of at least 8 characters.');
    busy = true; note = ''; showAuth(); $('#auEmail').value = email;
    try {
      if (mode === 'up') {
        const r = await sb.auth.signUp({ email, password: pass, options: { data: { full_name: name } } });
        if (r.error) throw r.error;
        if (!r.data.session) { mode = 'in'; return again('Check your email to confirm your address, then sign in.'); }
      } else {
        const r = await sb.auth.signInWithPassword({ email, password: pass });
        if (r.error) throw r.error;
      }
      busy = false; note = ''; await start();
    } catch (err) { again(say(err)); }
  });

  async function start() {
    let user = null;
    try { user = (await sb.auth.getSession()).data.session; user = user && user.user; } catch (_) { user = null; }
    if (!user) { stopLive(); return showAuth(); }
    const r = await sb.from('profiles').select('id,status').eq('id', user.id).maybeSingle();
    if (r.error) { note = say(r.error); return showAuth(); }
    if (!r.data) return showGate('Your account is not set up yet', 'We could not find your profile. Ask a Super Admin to check your account.');
    if (r.data.status === 'pending') return showGate('Waiting for approval', 'Your account was created. A Super Admin needs to approve it before you can see projects, tasks or chat.');
    if (r.data.status !== 'active') return showGate('Account deactivated', 'This account can no longer sign in to the Team Hub. Ask a Super Admin if this is a mistake.');
    S.user = user.id;
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); WEEK0 = d.getTime();
    S.drafts = {}; S.exec = null; S.open = null; S.view = 'dashboard'; S.channel = 'general';
    // The morning briefing, ready before they ask for it. Once a day, in the background,
    // and only for someone who may plan other people's work. Nothing is created: the
    // cards still wait for a click.
    setTimeout(() => {
      try {
        if (!can('addTask')) return;
        const today = isoDay(Date.now());
        if (S.briefing && S.briefing.day === today) return;
        if (sessionStorage.getItem('goxl_brief_' + today)) return;    // one try per tab per day
        sessionStorage.setItem('goxl_brief_' + today, '1');
        refreshBriefing(true);
      } catch (_) { /* no session storage, or an older database */ }
    }, 1500);

    // Today's repeating tasks, in case pg_cron is not set up on this project. Idempotent.
    try { await rpc('materialise_recurring_tasks', { p_date: isoDay(Date.now()) }); } catch (_) { /* older database, or no repeats */ }
    try { await loadAll(); } catch (e) { return showGate('Could not load your workspace', say(e)); }
    overlay().innerHTML = ''; touch(); render(); startLive();
    const um = unreadTotal(), un = unreadNotifs();   // what is waiting, shown right after signing in
    if (um || un) toast('You have ' + [um ? um + ' unread message' + (um === 1 ? '' : 's') : '', un ? un + ' new mention' + (un === 1 ? '' : 's') : ''].filter(Boolean).join(' and ') + '.');
  }
  // Another tab signed out, or the session ended: return to the sign-in screen.
  sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT' && S.user && people.length) setTimeout(() => location.reload(), 0); });

  start();
})();
