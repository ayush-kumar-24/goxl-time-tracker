/* Editing and deleting chat messages, and who is online, through the real page.
 * 1. Demo mode: DEMO_URL (default http://127.0.0.1:8100/team/index.html)
 * 2. Real sign-in on the local stack after tests/e2e/roles.cjs ran on a fresh stack: BASE_URL (default http://127.0.0.1:8000)
 *    Uses psql to age a last-seen time (PGHOST/PGPORT/PGUSER, DB=goxl_local).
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
  const page = async () => { const c = await b.newContext({ viewport: { width: 1366, height: 860 } }); const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept()); return p; };
  const toast = async p => { try { await p.waitForSelector('#toast .toast', { timeout: 8000 }); return await p.locator('#toast .toast').innerText(); } catch (e) { return ''; } };
  const clearToast = p => p.evaluate(() => { document.getElementById('toast').innerHTML = ''; });
  const last = p => p.locator('#msgs .msg').last();
  try {
    console.log('--- Demo mode ---');
    const d = await page();
    await d.goto(DEMO, { waitUntil: 'domcontentloaded' }); await d.waitForSelector('#side .nav');
    ok('the sidebar shows how many people are online', /\d+ online/.test(await d.locator('#onlineBtn').innerText()));
    ok('online people have a green dot on their avatar', await d.locator('#main .av.on').count() > 0);
    await d.click('#onlineBtn');
    const pl = await d.locator('.drawer').innerText();
    ok('the online list shows who is online and who is not', /Who is online/.test(pl) && /Online/.test(pl) && /Offline/.test(pl));
    await d.click('.drawer [data-act="close"]');
    await d.click('#side .nav[data-id="chat"]');
    await d.fill('#msgIn', 'Draft message'); await d.click('[data-act="send"]');
    await last(d).hover();
    ok('my own message offers Edit and Delete', await last(d).locator('[data-act="msgedit"]').count() === 1 && await last(d).locator('[data-act="msgdel"]').count() === 1);
    ok("on other people's messages a Super Admin gets Delete but not Edit", await d.locator('#msgs .msg').first().locator('[data-act="msgedit"]').count() === 0 && await d.locator('#msgs .msg').first().locator('[data-act="msgdel"]').count() === 1);
    await d.selectOption('#who', 'sumit'); await d.click('#side .nav[data-id="chat"]');
    ok("a regular member gets neither on someone else's message", await d.locator('#msgs .msg[data-mid="m1"] .mact [data-act="msgedit"], #msgs .msg[data-mid="m1"] .mact [data-act="msgdel"]').count() === 0);
    await d.selectOption('#who', 'viraj'); await d.click('#side .nav[data-id="chat"]');
    await last(d).locator('[data-act="msgedit"]').click();
    await d.fill('#msgEdit', 'Final message\n- with a list'); await clearToast(d); await d.keyboard.press('Enter');
    ok('Enter saves the edit', /Message updated/.test(await toast(d)));
    ok('the message shows the new text, formatted, and "(edited)"', /Final message/.test(await last(d).innerText()) && await last(d).locator('li').count() === 1 && /\(edited\)/.test(await last(d).innerText()));
    await last(d).hover(); await last(d).locator('[data-act="msgedit"]').click(); await d.fill('#msgEdit', 'changed my mind'); await d.keyboard.press('Escape');
    ok('Esc cancels an edit', /Final message/.test(await last(d).innerText()));
    const before = await d.locator('#msgs .msg').count();
    await last(d).hover(); await clearToast(d); await last(d).locator('[data-act="msgdel"]').click();
    ok('Delete removes the message after confirming', /Message deleted/.test(await toast(d)) && await d.locator('#msgs .msg').count() === before - 1);

    console.log('--- Real sign-in (local stack) ---');
    const login = async email => { const p = await page(); await p.goto(BASE + '/team', { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#authform');
      await p.fill('#auEmail', email); await p.fill('#auPass', 'Test-pass-1234'); await p.click('#authform button[type=submit]'); await p.waitForSelector('#side .nav'); return p; };
    const a = await login('aarya@goxl.test');
    const v = await login('viraj@goxl.test');
    await a.evaluate(() => window.dispatchEvent(new Event('focus'))); await a.waitForTimeout(800);
    ok('live: each signed-in person shows as online to the other', /Viraj/.test(await (async () => { await a.click('#onlineBtn'); const t = await a.locator('.drawer').innerText(); await a.click('.drawer [data-act="close"]'); return t.split('Offline')[0]; })()));
    await a.click('#side .nav[data-id="chat"]'); await a.fill('#msgIn', 'Live draft'); await a.click('[data-act="send"]'); await a.waitForTimeout(500);
    await last(a).hover(); await last(a).locator('[data-act="msgedit"]').click(); await a.fill('#msgEdit', 'Live final'); await clearToast(a); await a.click('[data-act="msgsave"]');
    ok('live: the author edits a message', /Message updated/.test(await toast(a)) && /Live final[\s\S]*\(edited\)|\(edited\)[\s\S]*Live final/.test(await last(a).innerText()));
    await v.click('#side .nav[data-id="chat"]'); await v.waitForTimeout(300);
    ok('live: others see the edited text and the label', /Live final/.test(await last(v).innerText()) && /\(edited\)/.test(await last(v).innerText()));
    ok('live: others get no Edit button on it', await last(v).locator('[data-act="msgedit"]').count() === 0);
    const id = await last(v).getAttribute('data-mid');
    const forged = await v.evaluate(async id => { const cfg = window.GOXL_CONFIG, k = Object.keys(localStorage).find(x => /auth-token$/.test(x)), t = JSON.parse(localStorage.getItem(k)).access_token;
      const r = await fetch(cfg.supabaseUrl + '/rest/v1/messages?id=eq.' + id, { method: 'PATCH', headers: { apikey: cfg.supabaseKey, authorization: 'Bearer ' + t, 'content-type': 'application/json', prefer: 'return=representation' }, body: JSON.stringify({ body: 'hijacked' }) });
      return r.status < 300 ? await r.text() : 'refused'; }, id);
    ok('live: a hand-made edit by someone else changes nothing', forged === '[]' || forged === 'refused', forged);
    await last(v).hover(); await clearToast(v); await last(v).locator('[data-act="msgdel"]').click();
    ok('live: a Super Admin can delete any message', /Message deleted/.test(await toast(v)));
    await a.evaluate(() => window.dispatchEvent(new Event('focus'))); await a.waitForTimeout(800);
    ok('live: the deleted message is gone for everyone', !/Live final/.test(await a.locator('#msgs').innerText()));
    sql("update public.profiles set last_seen_at = now() - interval '2 hours' where email = 'viraj@goxl.test'");
    await a.evaluate(() => window.dispatchEvent(new Event('focus'))); await a.waitForTimeout(800);
    await a.click('#onlineBtn');
    ok('live: someone who left shows "Last seen" instead of online', /Viraj[\s\S]*Last seen 2 h ago/.test(await a.locator('.drawer').innerText()));
    ok('no script errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) { fails++; console.log('FAIL test run stopped early: ' + e.message.split('\n')[0] + ' @ ' + (e.stack.split('\n').find(l => /chat_edit.cjs/.test(l)) || '')); }
  await b.close(); console.log(`\nPASSED: ${passes}  FAILED: ${fails}`); process.exit(fails ? 1 : 0);
})();
