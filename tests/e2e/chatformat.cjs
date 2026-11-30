/* Chat message formatting and the multi-line message box.
 * 1. Demo mode: DEMO_URL (default http://127.0.0.1:8100/team/index.html)
 * 2. Real sign-in on the local stack after tests/e2e/roles.cjs ran on a fresh stack: BASE_URL (default http://127.0.0.1:8000)
 */
const { chromium } = require('playwright');
const DEMO = process.env.DEMO_URL || 'http://127.0.0.1:8100/team/index.html';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
let passes = 0, fails = 0;
const ok = (n, c, d) => { if (c) { passes++; console.log('PASS ' + n); } else { fails++; console.log('FAIL ' + n + (d ? ': ' + d : '')); } };

const UPDATE = [
  '# GoXL Procurement: update, 30 November',
  'Written for everyone, not just developers.',
  '',
  '## What we finished today',
  'Everyone is now on the **same plan**. See https://example.com/plan for details.',
  '',
  '- Ayush: 13 screens',
  '- Aarya: 13 screens',
  '- Savitri: 4 screens',
  '',
  '1. Confirm roles',
  '2. Pick a price data source',
  '',
  'Run `npm test` before pushing. <img src=x onerror="document.title=\'HACKED\'">'
].join('\n');

async function check(p, label, send) {
  await p.click('#side .nav[data-id="chat"]');
  await p.click('#msgIn'); await p.keyboard.type('Line one'); await p.keyboard.down('Shift'); await p.keyboard.press('Enter'); await p.keyboard.up('Shift'); await p.keyboard.type('Line two');
  ok(label + ': Shift+Enter adds a new line instead of sending', (await p.inputValue('#msgIn')) === 'Line one\nLine two');
  ok(label + ': the box grows with its text', (await p.locator('#msgIn').evaluate(e => e.offsetHeight)) > 45);
  await p.keyboard.press('Enter'); await p.waitForTimeout(600);
  const last = () => p.locator('#msgs .msg').last();
  ok(label + ': Enter sends, and the line break is kept', /Line one\nLine two/.test(await last().locator('.mtext').innerText()));
  ok(label + ': the box shrinks back after sending', (await p.locator('#msgIn').evaluate(e => e.offsetHeight)) < 45 && (await p.inputValue('#msgIn')) === '');
  await p.locator('#msgIn').evaluate((el, t) => { el.value = t; el.dispatchEvent(new Event('input', { bubbles: true })); }, UPDATE);   // as if pasted
  await send(); await p.waitForTimeout(600);
  const m = last();
  ok(label + ': headings show as headings', await m.locator('.mh').count() === 2 && /What we finished today/.test(await m.locator('.mh').nth(1).innerText()));
  ok(label + ': bullet and numbered lists show as lists', await m.locator('ul li').count() === 3 && await m.locator('ol li').count() === 2);
  ok(label + ': bold and code are formatted', (await m.locator('b').filter({ hasText: 'same plan' }).count()) === 1 && (await m.locator('code').innerText()) === 'npm test');
  ok(label + ': links are clickable and open safely', (await m.locator('a[href="https://example.com/plan"][rel="noopener noreferrer"][target="_blank"]').count()) === 1);
  ok(label + ': HTML in a message is shown as text, never run', (await m.locator('img').count()) === 0 && /<img src=x onerror=/.test(await m.innerText()) && (await p.title()) !== 'HACKED');
  const long = Array.from({ length: 30 }, (_, i) => 'Paragraph ' + (i + 1) + ' of a long update.').join('\n\n');
  await p.locator('#msgIn').evaluate((el, t) => { el.value = t; el.dispatchEvent(new Event('input', { bubbles: true })); }, long);
  await send(); await p.waitForTimeout(600);
  ok(label + ': long messages are folded with Show more', (await last().locator('.mtext.clamp').count()) === 1 && /Show more/.test(await last().locator('.more').innerText()));
  await last().locator('.more').click();
  ok(label + ': Show more opens it fully', (await last().locator('.mtext.clamp').count()) === 0 && /Show less/.test(await last().locator('.more').innerText()));
  await p.locator('#msgIn').evaluate(el => { el.value = 'x'.repeat(4100); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await p.evaluate(() => { document.getElementById('toast').innerHTML = ''; }); await send();
  await p.waitForSelector('#toast .toast', { timeout: 8000 });
  ok(label + ': a message over 4000 characters is refused with a clear reason, and kept in the box', /too long: 4100 characters/.test(await p.locator('#toast .toast').innerText()) && (await p.inputValue('#msgIn')).length === 4100);
  await p.fill('#msgIn', '');
}

(async () => {
  const b = await chromium.launch(); const errs = [];
  const page = async () => { const c = await b.newContext({ viewport: { width: 1366, height: 900 } }); const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };
  try {
    console.log('--- Demo mode ---');
    const d = await page(); await d.goto(DEMO, { waitUntil: 'domcontentloaded' }); await d.waitForSelector('#side .nav');
    await check(d, 'demo', () => d.click('[data-act="send"]'));
    console.log('--- Real sign-in (local stack) ---');
    const a = await page(); await a.goto(BASE + '/team', { waitUntil: 'domcontentloaded' }); await a.waitForSelector('#authform');
    await a.fill('#auEmail', 'viraj@goxl.test'); await a.fill('#auPass', 'Test-pass-1234'); await a.click('#authform button[type=submit]'); await a.waitForSelector('#side .nav');
    await check(a, 'live', () => a.click('[data-act="send"]'));
    await a.reload({ waitUntil: 'domcontentloaded' }); await a.waitForSelector('#side .nav'); await a.click('#side .nav[data-id="chat"]');
    ok('live: formatting is still there after a reload (line breaks are stored)', (await a.locator('#msgs .mh').count()) >= 2 && (await a.locator('#msgs ul li').count()) >= 3);
    ok('no script errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) { fails++; console.log('FAIL test run stopped early: ' + e.message.split('\n')[0] + ' @ ' + (e.stack.split('\n').find(l => /chatformat.cjs/.test(l)) || '')); }
  await b.close(); console.log(`\nPASSED: ${passes}  FAILED: ${fails}`); process.exit(fails ? 1 : 0);
})();
