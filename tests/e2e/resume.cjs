/* Paused work is offered again, through the real page.
 *
 * Someone starts a timer, pauses it, and comes back later: the page has to show that work
 * straight away so one tap carries on with it, and keep showing it until the task is marked
 * done (or, for general work with no task, until they say it is finished).
 *
 * Demo mode only (sample data): the list is worked out in the page from the time entries and the
 * task status, so it is the same code in real mode. Starting and pausing itself is covered by
 * tests/e2e/parallel.cjs and tests/e2e/roles.cjs.
 *   DEMO_URL, default http://127.0.0.1:8100/team/index.html
 */
const { chromium } = require('playwright');
const DEMO = process.env.DEMO_URL || 'http://127.0.0.1:8100/team/index.html';
let passes = 0, fails = 0;
const ok = (n, c, d) => { if (c) { passes++; console.log('PASS ' + n); } else { fails++; console.log('FAIL ' + n + (d ? ': ' + d : '')); } };

(async () => {
  const b = await chromium.launch(); const errs = [];
  const c = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message));
  const toast = async () => { try { await p.waitForSelector('#toast .toast', { timeout: 8000 }); return await p.locator('#toast .toast').innerText(); } catch (e) { return ''; } };
  const act = async fn => { await p.evaluate(() => { document.getElementById('toast').innerHTML = ''; }); await fn(); return toast(); };
  const top = () => p.locator('#top').innerText();
  const card = async () => await p.locator('#paused').count() ? p.locator('#paused').innerText() : '';
  const row = t => p.locator('#paused .li', { hasText: t });
  try {
    await p.goto(DEMO, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#side .nav');

    // Sumit left two things unfinished in the sample week: a task and a stretch of general work.
    await p.selectOption('#who', 'sumit');
    ok('the landing screen shows what was paused', /Pick up where you left off/.test(await card()));
    ok('the top bar offers the newest one on every screen', /Resume/.test(await top()) && /2 paused/.test(await top()), await top());
    await p.click('#side .nav[data-id="time"]');
    let pc = await card();
    ok('the Time screen lists the task and the general work', /Sprint plan and weekly report/.test(pc) && /Partner call/.test(pc), pc);
    ok('each row says how much is logged and when it was left', /logged/.test(pc) && /Paused /.test(pc));
    ok('the one left most recently comes first', /Partner call[\s\S]*Sprint plan and weekly report/.test(pc), pc);
    ok('each row has a Resume button', await p.locator('#paused [data-act="resume"]').count() === 2);

    // The start panel says Resume, not Start, for a task that was already begun.
    await p.click('#top [data-act="quickstart"]');
    const dr = await p.locator('.drawer').innerText();
    ok('the start panel marks a paused task as Resume', /Paused/.test(dr) && /Resume/.test(dr), dr.slice(0, 400));
    ok('the start panel offers paused general work too', /Partner call/.test(dr));
    await p.keyboard.press('Escape');

    // Resuming a task.
    ok('resuming a task starts a timer', /Timer started/.test(await act(() => row('Sprint plan and weekly report').locator('[data-act="resume"]').click())));
    pc = await card();
    ok('the resumed task leaves the list while it runs', !/Sprint plan and weekly report/.test(pc), pc);
    ok('the other paused work is still offered', /Partner call/.test(pc));
    ok('the timer card shows the resumed task', /Sprint plan and weekly report/.test(await p.locator('#main').innerText()));
    await act(() => p.click('#main [data-act="stop"]'));
    ok('pausing it again puts it back on the list', /Sprint plan and weekly report/.test(await card()));

    // Resuming general work keeps the same note, so its hours add up under one name.
    const before = await p.evaluate(() => pausedWork('sumit').find(x => x.kind === 'general').min);
    ok('resuming general work starts a timer', /Timer started/.test(await act(() => row('Partner call').locator('[data-act="resume"]').click())));
    ok('it runs under the same note', await p.evaluate(() => runs('sumit').some(r => !r.task && r.note === 'Partner call')));
    await act(() => p.click('#main [data-act="stopone"], #main [data-act="stop"]'));
    const after = await p.evaluate(() => { const x = pausedWork('sumit').find(y => y.kind === 'general'); return x ? x.min : -1; });
    ok('the resumed time adds to what was logged before', after >= before, before + ' -> ' + after);

    // General work has no task to mark done, so "Finished" is how it leaves the list, for good.
    ok('finishing general work says so', /marked finished/.test(await act(() => row('Partner call').locator('[data-act="finishwork"]').click())));
    ok('finished general work is gone', !/Partner call/.test(await card()));
    await p.reload({ waitUntil: 'domcontentloaded' }); await p.waitForSelector('#side .nav');
    await p.selectOption('#who', 'sumit'); await p.click('#side .nav[data-id="time"]');
    ok('it stays gone after a reload', !/Partner call/.test(await card()));
    ok('the paused task is still offered after a reload', /Sprint plan and weekly report/.test(await card()));

    // A task leaves the list the moment it is done, from the list itself.
    ok('Mark done works from the list', /Done/.test(await act(() => p.click('#paused [data-act="pdone"]'))));
    ok('a task that is done is not offered again', await p.locator('#paused').count() === 0);
    ok('the top bar goes back to Start timer', /Start timer/.test(await top()) && !/paused/.test(await top()), await top());

    // The board says which tasks are sitting paused, for everyone to see.
    await p.click('#side .nav[data-id="tasks"]');
    ok('the board marks paused tasks', /Paused/.test(await p.locator('#main').innerText()));

    // Work that became blocked cannot be resumed; the list says what it waits on.
    await p.selectOption('#who', 'pranjal'); await p.click('#side .nav[data-id="time"]');
    const pz = await card();
    ok('blocked paused work says what it waits on, with no Resume',
      /Waiting on/.test(pz) && await p.locator('#paused [data-act="resume"]').count() === 0, pz);
    ok('the top bar does not offer Resume for blocked work', !/Resume/.test(await top()) && /1 paused/.test(await top()), await top());

    // Only people who track time have such a list.
    await p.selectOption('#who', 'viraj'); await p.click('#side .nav[data-id="time"]');
    ok('somebody who does not track time gets no list', await p.locator('#paused').count() === 0);

    // A second timer is private (see the hidden-timers rule), so its task must not look paused to
    // anyone else either: with no time the team may see, the board shows no chip at all.
    await p.click('#side .nav[data-id="tasks"]'); await p.click('[data-act="newtask"]');
    await p.fill('#nt', 'Second timer task'); await p.selectOption('#nw', 'ayush');
    await p.click('#newform button[type=submit]'); await p.keyboard.press('Escape');
    await p.selectOption('#who', 'ayush'); await p.click('#top [data-act="quickstart"]');
    ok('a second timer starts on the new task', /Timer started/.test(await act(() => p.click('.drawer [data-act="start"][data-id]:not([disabled]) >> nth=0'))));
    const chip = async who => { await p.selectOption('#who', who); await p.click('#side .nav[data-id="tasks"]');
      return p.locator('.tcard', { hasText: 'Second timer task' }).innerText(); };
    const own = await chip('ayush');
    ok('the owner sees their own second timer as running', /Timer running/.test(own), own);
    const other = await chip('aarya');
    ok('a teammate sees the private timer as neither running nor paused', !/Timer running/.test(other) && !/Paused/.test(other), other);

    ok('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) {
    fails++; console.log('FAIL test run stopped early: ' + (e.stack || e.message).split('\n').slice(0, 4).join(' / '));
  }
  await b.close();
  console.log('\nPASSED: ' + passes + '  FAILED: ' + fails);
  process.exit(fails ? 1 : 0);
})();
