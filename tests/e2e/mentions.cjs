/* @mentions, the notification bell, unread badges and alerts, through the real page.
 * 1. Demo mode: DEMO_URL (default http://127.0.0.1:8100/team/index.html)
 * 2. Real sign-in on the local stack after tests/e2e/roles.cjs ran on a fresh stack: BASE_URL (default http://127.0.0.1:8000)
 */
const { chromium } = require('playwright');
const DEMO = process.env.DEMO_URL || 'http://127.0.0.1:8100/team/index.html';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
let passes = 0, fails = 0;
const ok = (n, c, d) => { if (c) { passes++; console.log('PASS ' + n); } else { fails++; console.log('FAIL ' + n + (d ? ': ' + d : '')); } };

(async () => {
  const b = await chromium.launch(); const errs = [];
  const page = async () => { const c = await b.newContext({ viewport: { width: 1366, height: 860 } }); const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };
  const toast = async p => { try { await p.waitForSelector('#toast .toast', { timeout: 8000 }); return await p.locator('#toast .toast').innerText(); } catch (e) { return ''; } };
  const clearToast = p => p.evaluate(() => { document.getElementById('toast').innerHTML = ''; });
  const navBadge = async (p, id) => { const n = p.locator(`#side .nav[data-id="${id}"] .n`); return (await n.count()) ? await n.innerText() : ''; };
  const bell = async p => { const n = p.locator('#top .bell .n'); return (await n.count()) ? await n.innerText() : ''; };
  const mention = async (p, typed, pick) => { await p.click('#msgIn'); await p.keyboard.type(typed); await p.waitForSelector('#mbox .mbox'); await p.click(`#mbox button:has-text("${pick}")`); };
  try {
    console.log('--- Demo mode ---');
    const d = await page();
    await d.goto(DEMO, { waitUntil: 'domcontentloaded' }); await d.waitForSelector('#side .nav');
    ok('nothing unread when the demo opens', (await navBadge(d, 'chat')) === '' && (await bell(d)) === '');
    await d.click('#side .nav[data-id="chat"]'); await d.click('.chans button:has-text("ClarityOS")');
    await d.click('#msgIn'); await d.keyboard.type('Can you check this @aa');
    ok('typing @ opens a list of people in the channel', await d.locator('#mbox button').count() >= 1 && /Aarya/.test(await d.locator('#mbox').innerText()));
    await d.keyboard.press('Enter');
    ok('Enter picks the highlighted person', /@Aarya $/.test(await d.inputValue('#msgIn')));
    await d.keyboard.type('thanks');
    await clearToast(d); await d.keyboard.press('Enter');
    ok('sending says who was notified', /Aarya was notified/.test(await toast(d)));
    ok('the mention is highlighted in the message', await d.locator('#msgs .mention').count() === 1);
    await d.click('#msgIn'); await d.keyboard.type('@ak');
    ok('people outside a project channel are not offered', !/Akshat/.test(await d.locator('#mbox').innerText()));
    await d.keyboard.press('Escape'); await d.fill('#msgIn', '');
    await d.click('#side .nav[data-id="dashboard"]');   // leave the channel, so it is not read on arrival
    await d.selectOption('#who', 'aarya');
    ok('the person mentioned sees the bell count', (await bell(d)) === '1');
    { const nb = await navBadge(d, 'chat'); ok('and an unread count on Team chat', nb === '1', 'badge=' + JSON.stringify(nb) + ' unread=' + await d.evaluate(() => JSON.stringify(visChannels().map(([c]) => [c, unreadIn(c)])))); }
    await d.click('#top .bell');
    ok('the bell lists who mentioned them, where', /Viraj mentioned you in #ClarityOS/.test((await d.locator('.drawer').innerText()).replace(/\n/g, ' ')));
    await d.click('.notif');
    ok('opening it goes to the message and clears the bell', (await d.locator('#top h1').innerText()) === 'Team chat' && (await bell(d)) === '' && await d.locator('.msg.forme').count() === 1);
    ok('reading the channel clears the unread count', (await navBadge(d, 'chat')) === '');
    await d.selectOption('#who', 'pranjal');
    ok('someone not mentioned gets no bell count', (await bell(d)) === '');

    console.log('--- Real sign-in (local stack) ---');
    const login = async email => { const p = await page(); await p.goto(BASE + '/team', { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#authform');
      await p.fill('#auEmail', email); await p.fill('#auPass', 'Test-pass-1234'); await p.click('#authform button[type=submit]'); await p.waitForSelector('#side .nav'); return p; };
    const v = await login('viraj@goxl.test');
    await v.click('#side .nav[data-id="chat"]'); await v.click('.chans button:has-text("ClarityOS")');
    await mention(v, 'Please review the API notes @Aa', 'Aarya');
    await v.keyboard.type('today');
    await clearToast(v); await v.click('[data-act="send"]');
    ok('live: sending says who was notified', /Aarya was notified/.test(await toast(v)));
    await v.click('.chans button:has-text("general")');
    await v.fill('#msgIn', 'General update for everyone'); await v.click('[data-act="send"]'); await v.waitForTimeout(500);
    const a = await page();
    await a.goto(BASE + '/team', { waitUntil: 'domcontentloaded' }); await a.waitForSelector('#authform');
    await a.fill('#auEmail', 'aarya@goxl.test'); await a.fill('#auPass', 'Test-pass-1234'); await a.click('#authform button[type=submit]');
    await a.waitForSelector('#side .nav');
    const welcome = await toast(a);
    ok('live: right after signing in, what is waiting is shown', /unread message/.test(welcome) && /1 new mention/.test(welcome), welcome);
    ok('live: Team chat shows the unread count', /^\d+$/.test(await navBadge(a, 'chat')));
    ok('live: the bell shows 1', (await bell(a)) === '1');
    ok('live: the tab title shows that something is waiting', /^\(\d+\) GoXL Team Hub$/.test(await a.title()), await a.title());
    await a.click('#top .bell'); await a.click('.notif');
    ok('live: opening the notification lands on the highlighted message', /Please review the API notes/.test(await a.locator('.msg.forme').innerText()));
    await a.waitForTimeout(800);
    await a.reload({ waitUntil: 'domcontentloaded' }); await a.waitForSelector('#side .nav');
    ok('live: after reading, the bell stays clear on reload', (await bell(a)) === '');
    await a.click('#side .nav[data-id="chat"]'); await a.click('.chans button:has-text("general")'); await a.waitForTimeout(800);
    await a.click('#side .nav[data-id="dashboard"]');
    ok('live: read channels stay read', (await navBadge(a, 'chat')) === '');
    await clearToast(a);
    await v.click('.chans button:has-text("ClarityOS")');
    await mention(v, 'One more thing @Aa', 'Aarya'); await clearToast(v); await v.click('[data-act="send"]'); await toast(v);   // wait until it is saved
    await a.evaluate(() => window.dispatchEvent(new Event('focus')));   // the page re-checks on focus (and every 20 s, or instantly with realtime)
    const alert = await toast(a);
    ok('live: a new mention while the app is open pops an alert', /Viraj mentioned you in #ClarityOS/.test(alert), alert);
    ok('live: and the bell counts it', (await bell(a)) === '1');
    await v.click('.chans button:has-text("general")'); await v.fill('#msgIn', 'Lunch at 1?'); await v.click('[data-act="send"]');
    await v.waitForFunction(() => /Lunch at 1\?/.test(document.getElementById('msgs').innerText));   // wait until it is saved
    await clearToast(a); await a.evaluate(() => window.dispatchEvent(new Event('focus')));
    const alert2 = await toast(a);
    ok('live: a new message elsewhere pops an alert too', /New message from Viraj in #general/.test(alert2), alert2);
    const peek = await v.evaluate(async () => { const cfg = window.GOXL_CONFIG, k = Object.keys(localStorage).find(x => /auth-token$/.test(x)), t = JSON.parse(localStorage.getItem(k)).access_token;
      const r = await fetch(cfg.supabaseUrl + '/rest/v1/notifications?select=id', { headers: { apikey: cfg.supabaseKey, authorization: 'Bearer ' + t } }); return (await r.json()).length; });
    ok("live: the author cannot read the notifications they caused", peek === 0, String(peek));
    ok('no script errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) { fails++; console.log('FAIL test run stopped early: ' + e.message.split('\n')[0] + ' @ ' + (e.stack.split('\n').find(l => /mentions.cjs/.test(l)) || '')); }
  await b.close(); console.log(`\nPASSED: ${passes}  FAILED: ${fails}`); process.exit(fails ? 1 : 0);
})();
