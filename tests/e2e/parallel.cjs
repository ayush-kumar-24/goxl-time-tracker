/* Several timers at once, checked through the real page.
 * 1. Demo mode (sample data, Ayush may run 3): DEMO_URL, default http://127.0.0.1:8100/team/index.html
 * 2. Real sign-in on the local stack, after tests/e2e/roles.cjs has run on a fresh stack:
 *    BASE_URL (default http://127.0.0.1:8000). The limit is set with psql, as it would be in the SQL editor.
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const DEMO = process.env.DEMO_URL || 'http://127.0.0.1:8100/team/index.html';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-p', process.env.PGPORT || '5432', '-U', process.env.PGUSER || 'postgres', '-d', process.env.DB || 'goxl_local', '-Atc'];
const sql = q => execFileSync('psql', PG.concat(q), { encoding: 'utf8' }).trim();
let passes = 0, fails = 0;
const ok = (n, c, d) => { if (c) { passes++; console.log('PASS ' + n); } else { fails++; console.log('FAIL ' + n + (d ? ': ' + d : '')); } };

(async () => {
  const b = await chromium.launch(); const errs = [];
  const page = async () => { const c = await b.newContext({ viewport: { width: 1366, height: 800 } }); const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };
  const toast = async p => { try { await p.waitForSelector('#toast .toast', { timeout: 8000 }); return await p.locator('#toast .toast').innerText(); } catch (e) { return ''; } };
  const act = async (p, fn) => { await p.evaluate(() => { document.getElementById('toast').innerHTML = ''; }); await fn(); return toast(p); };
  const top = p => p.locator('#top').innerText();
  try {
    console.log('--- Demo mode ---');
    const d = await page();
    await d.goto(DEMO, { waitUntil: 'domcontentloaded' }); await d.waitForSelector('#side .nav');
    ok('parallel timers each count in full: the example adds up to 3.75 hours', await d.evaluate(() => {
      const t = (h, m) => (h * 60 + m) * MIN;   // the example: A 10:00-11:30, B 10:15-11:00, call 10:30-12:00
      const es = [{ person: 'x', task: 'a', start: t(10, 0), end: t(11, 30) }, { person: 'x', task: 'b', start: t(10, 15), end: t(11, 0) }, { person: 'x', task: '', note: 'Client call', start: t(10, 30), end: t(12, 0) }];
      return personMin(es, 'x') === 225 && teamMin(es) === 225 && emin(es[0]) === 90 && emin(es[1]) === 45; }));
    await d.selectOption('#who', 'ayush'); await d.click('#side .nav[data-id="time"]');
    ok('Ayush sees "1 of 3 running"', /1 of 3 running/.test(await d.locator('#main').innerText()));
    ok('top bar offers Start another', await d.locator('#top [data-act="quickstart"]').count() === 1);
    await d.click('#top [data-act="quickstart"]');
    ok('the running task shows as Running in the panel', /Running/.test(await d.locator('.drawer').innerText()));
    await d.fill('#genNote', 'Standup');
    const t2 = await act(d, () => d.click('#genform button[type=submit]'));
    ok('a second timer starts and the first keeps running', /2 of 3 timers running/.test(t2), t2);
    await d.click('#top [data-act="quickstart"]'); await d.fill('#genNote', 'Client call');
    const t3 = await act(d, () => d.click('#genform button[type=submit]'));
    ok('a third (general) timer starts', /3 of 3 timers running/.test(t3), t3);
    ok('top bar shows "3 timers running" and Pause all, no Start another', /3 timers running/.test(await top(d)) && /Pause all/.test(await top(d)) && await d.locator('#top [data-act="quickstart"]').count() === 0);
    await d.click('#side .nav[data-id="time"]');
    ok('Time page lists three timers, each with its own Pause', await d.locator('#main [data-act="stopone"]').count() === 3);
    ok('Time page says the maximum is reached', /most timers allowed \(3\)/.test(await d.locator('#main').innerText()));
    const tmain = await d.locator('#main').innerText();
    ok('the first timer is labelled as the one the team sees, the others as private', (tmain.match(/Your team sees this one/g) || []).length === 1 && (tmain.match(/Only you see this until you/g) || []).length === 2);
    await d.selectOption('#who', 'pranjal'); await d.click('#side .nav[data-id="dashboard"]');
    const pv = await d.locator('#main').innerText();
    ok('a teammate sees Ayush on just one task, the first one', /Ayush Kumar\s*Ally conversation memory design/.test(pv) && !/Ayush Kumar\s*\d timers/.test(pv) && !/Standup|Client call/.test(pv));
    await d.selectOption('#who', 'ayush'); await d.click('#side .nav[data-id="time"]');
    const p1 = await act(d, () => d.click('#main [data-act="stopone"] >> nth=0'));
    ok('pausing one leaves two', /Timer paused/.test(p1) && await d.locator('#main [data-act="stopone"]').count() === 2);
    await d.click('#side .nav[data-id="dashboard"]');
    ok('Overview shows Ayush with 2 timers', /Ayush Kumar\s*2 timers/.test(await d.locator('#main').innerText()));
    await d.selectOption('#who', 'pranjal'); await d.click('#side .nav[data-id="time"]');
    ok('everyone else still has a single timer', /Pranjal: timer\b/.test(await d.locator('#main').innerText()) && !/of \d running/.test(await d.locator('#main').innerText()));
    await d.selectOption('#who', 'ayush');
    const pa = await act(d, () => d.click('#top [data-act="stop"]'));
    ok('Pause all stops both', /All timers paused/.test(pa) && await d.locator('#top .pill.run').count() === 0);

    console.log('--- Real sign-in (local stack) ---');
    const ayushId = sql("select id from public.profiles where email='ayush@goxl.test'");
    const pid = sql("select id from public.projects order by created_at limit 1");
    ok('stack has Ayush and a project', !!ayushId && !!pid);
    sql(`update public.profiles set max_parallel_timers=3 where lower(email)=lower('ayush@goxl.test')`);
    const login = async (email) => { const p = await page(); await p.goto(BASE + '/team', { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#authform');
      await p.fill('#auEmail', email); await p.fill('#auPass', 'Test-pass-1234'); await p.click('#authform button[type=submit]'); await p.waitForSelector('#side .nav'); return p; };
    const a = await login('ayush@goxl.test');
    for (const n of ['Parallel A', 'Parallel B']) {
      await a.click('#side .nav[data-id="tasks"]'); await a.click('[data-act="newtask"]'); await a.fill('#nt', n);
      await act(a, () => a.click('#newform button[type=submit]')); await a.keyboard.press('Escape');
    }
    await a.click('#side .nav[data-id="time"]');
    await act(a, () => a.click('#main [data-act="start"] >> nth=0'));
    await act(a, () => a.click('#main [data-act="start"]:not([disabled]) >> nth=0'));
    await a.click('#top [data-act="quickstart"]'); await a.fill('#genNote', 'Design review');
    const r3 = await act(a, () => a.click('#genform button[type=submit]'));
    ok('Ayush runs three timers on the real database', /3 of 3 timers running/.test(r3) && sql(`select count(*) from public.time_entries where user_id='${ayushId}' and ended_at is null`) === '3', r3);
    const forced = await a.evaluate(async () => { const cfg = window.GOXL_CONFIG, k = Object.keys(localStorage).find(x => /auth-token$/.test(x)), t = JSON.parse(localStorage.getItem(k)).access_token;
      const r = await fetch(cfg.supabaseUrl + '/rest/v1/rpc/start_general_timer', { method: 'POST', headers: { apikey: cfg.supabaseKey, authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify({ p_note: 'fourth' }) });
      return { s: r.status, b: await r.text() }; });
    ok('a fourth is refused by the database even from a hand-made request', forced.s >= 400 && /at most 3 timers/.test(forced.b), JSON.stringify(forced));
    const v = await login('viraj@goxl.test'); await v.click('#side .nav[data-id="dashboard"]');
    let vm = await v.locator('#main').innerText();
    ok('the Super Admin sees Ayush on one task only, the first started', /Ayush Kumar\s*Parallel A/.test(vm) && !/3 timers|Parallel B|Design review/.test(vm), vm.slice(0, 300));
    const readAs = (p, path) => p.evaluate(async path => { const cfg = window.GOXL_CONFIG, k = Object.keys(localStorage).find(x => /auth-token$/.test(x)), t = JSON.parse(localStorage.getItem(k)).access_token;
      const r = await fetch(cfg.supabaseUrl + path, { headers: { apikey: cfg.supabaseKey, authorization: 'Bearer ' + t } }); return r.json(); }, path);
    const peek = await readAs(v, `/rest/v1/time_entries?select=id&user_id=eq.${ayushId}&ended_at=is.null`);
    ok('even a hand-made request shows the Super Admin only one running Ayush timer', peek.length === 1, JSON.stringify(peek));
    const bRow = await readAs(v, `/rest/v1/tasks?select=status&title=eq.Parallel%20B`);
    ok('the hidden task is not shown as In progress', bRow.length === 1 && bRow[0].status === 'todo', JSON.stringify(bRow));
    await a.click('#side .nav[data-id="tasks"]'); await a.click('.tcard:has-text("Parallel B")');
    await act(a, () => a.click('.drawer [data-act="done"]')); await a.keyboard.press('Escape');
    await v.reload({ waitUntil: 'domcontentloaded' }); await v.waitForSelector('#side .nav'); await v.click('#side .nav[data-id="tasks"]');
    const doneCol = await v.locator('.board .col').nth(3).innerText();
    ok('after Ayush marks it done, the Super Admin sees it in Done', /Parallel B/.test(doneCol), doneCol.slice(0, 200));
    const bTime = await readAs(v, `/rest/v1/time_entries?select=id,task_id&user_id=eq.${ayushId}&task_id=not.is.null`);
    ok('and its time entry becomes visible', bTime.some(x => x.task_id === sql("select id from public.tasks where title='Parallel B'")), JSON.stringify(bTime));
    await a.click('#side .nav[data-id="time"]');
    const po = await act(a, () => a.click('#main [data-act="stopone"] >> nth=0'));
    ok('pausing the visible one leaves one running', /Timer paused/.test(po) && sql(`select count(*) from public.time_entries where user_id='${ayushId}' and ended_at is null`) === '1', po);
    await v.reload({ waitUntil: 'domcontentloaded' }); await v.waitForSelector('#side .nav'); await v.click('#side .nav[data-id="dashboard"]');
    vm = await v.locator('#main').innerText();
    ok('the next timer becomes the one the team sees', /Ayush Kumar\s*Design review/.test(vm), vm.slice(0, 300));
    const aarya = await login('aarya@goxl.test');
    const aaryaId = sql("select id from public.profiles where email='aarya@goxl.test'");
    if (await aarya.locator('#top [data-act="stop"]').count()) { await act(aarya, () => aarya.click('#top [data-act="stop"]')); }
    await aarya.click('#top [data-act="quickstart"]'); await aarya.fill('#genNote', 'Standup');
    await act(aarya, () => aarya.click('#genform button[type=submit]'));
    ok('a limit-1 person gets no Start another button while a timer runs', await aarya.locator('#top [data-act="quickstart"]').count() === 0);
    await aarya.click('#side .nav[data-id="time"]');
    await act(aarya, () => aarya.click('#main [data-act="start"]:not([disabled]) >> nth=0'));
    ok('Aarya (limit 1) still has one timer: a new one replaces the old', sql(`select count(*) from public.time_entries where user_id='${aaryaId}' and ended_at is null`) === '1');
    await a.keyboard.press('Escape'); await a.click('#side .nav[data-id="time"]');
    const pall = await act(a, () => a.click('#top [data-act="stop"]'));
    ok('pausing from the top bar stops the last Ayush timer', /paused/.test(pall) && sql(`select count(*) from public.time_entries where user_id='${ayushId}' and ended_at is null`) === '0', pall);
    ok('no script errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) { fails++; console.log('FAIL test run stopped early: ' + e.message.split('\n')[0]); }
  await b.close(); console.log(`\nPASSED: ${passes}  FAILED: ${fails}`); process.exit(fails ? 1 : 0);
})();
