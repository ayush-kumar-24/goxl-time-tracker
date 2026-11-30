/* Docs: projects first, document list, typed previews, descriptions.
 * 1. Demo mode: DEMO_URL (default http://127.0.0.1:8100/team/index.html)
 * 2. Real sign-in on the local stack after tests/e2e/roles.cjs ran on a fresh stack: BASE_URL (default http://127.0.0.1:8000)
 * Uses the small sample files in tests/e2e/fixtures.
 */
const { chromium } = require('playwright');
const path = require('path');
const DEMO = process.env.DEMO_URL || 'http://127.0.0.1:8100/team/index.html';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const FX = n => path.join(__dirname, 'fixtures', n);
let passes = 0, fails = 0;
const ok = (n, c, d) => { if (c) { passes++; console.log('PASS ' + n); } else { fails++; console.log('FAIL ' + n + (d ? ': ' + d : '')); } };

async function previews(p, label) {
  const toast = async () => { try { await p.waitForSelector('#toast .toast', { timeout: 8000 }); return await p.locator('#toast .toast').innerText(); } catch (e) { return ''; } };
  const upload = async (file) => { await p.evaluate(() => { document.getElementById('toast').innerHTML = ''; }); await p.setInputFiles('#upload', FX(file)); const t = await toast(); await p.waitForSelector(`#docbody[data-id]`); return t; };
  const body = () => p.locator('#docbody');
  const settle = async (pred, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await pred()) return true; await p.waitForTimeout(200); } return false; };

  let t = await upload('sample-image.png');
  ok(label + ': upload asks for a description', /Add a short description/.test(t), t);
  ok(label + ': description box opens straight away', await p.locator('#docDescIn').count() === 1);
  await p.fill('#docDescIn', 'Logo test image for the landing page.');
  await p.click('[data-act="docsave"]'); await p.waitForTimeout(400);
  ok(label + ': description is saved and shown', /Logo test image/.test(await p.locator('.docdesc').innerText()));
  ok(label + ': image previews, with its size in pixels', await settle(async () => (await body().locator('img').count()) === 1 && /320 × 180 px/.test(await p.locator('#docfacts').innerText())));

  await upload('sample-report.pdf');
  ok(label + ': PDF previews in a frame', await settle(async () => (await body().locator('iframe[src]').count()) === 1));
  ok(label + ': PDF is labelled', /PDF document/.test(await p.locator('#docprev .meta').innerText()));

  await upload('sample-page.html');
  ok(label + ': HTML previews in a sandboxed frame', await settle(async () => (await body().locator('iframe[sandbox=""]').count()) === 1));
  const fr = p.frameLocator('#docbody iframe');
  ok(label + ': the page content shows', await settle(async () => /Landing page draft/.test(await fr.locator('body').innerText().catch(() => ''))));
  ok(label + ': scripts inside the uploaded page do not run', /Static text from the uploaded page/.test(await fr.locator('#msg').innerText()) && (await p.title()) !== 'HACKED');

  await upload('sample-notes.docx');
  ok(label + ': Word document previews with its text', await settle(async () => /What went well: staging is live/.test(await p.frameLocator('#docbody iframe').locator('body').innerText().catch(() => ''))));
  ok(label + ': Word document shows a word count', /\d+ words/.test(await p.locator('#docfacts').innerText()));

  await upload('sample-deck.pptx');
  ok(label + ': presentation previews slide by slide', await settle(async () => (await body().locator('.slide').count()) === 3));
  const deck = await body().innerText();
  ok(label + ': slide text is shown in order', /Slide 1[\s\S]*Ally launch plan[\s\S]*Slide 2[\s\S]*Beta in January[\s\S]*Slide 3[\s\S]*Budget approval/.test(deck));
  ok(label + ': presentation shows the slide count', /3 slides/.test(await p.locator('#docfacts').innerText()));

  await p.click('.docrow:has-text("sample-image.png")');
  ok(label + ': picking a document from the list switches the preview', await settle(async () => (await body().locator('img').count()) === 1));
  await p.fill('#docQ', 'deck');
  ok(label + ': search narrows the list', await settle(async () => (await p.locator('#doclist .docrow').count()) === 1));
  await p.fill('#docQ', '');
}

(async () => {
  const b = await chromium.launch(); const errs = [];
  const page = async () => { const c = await b.newContext({ viewport: { width: 1366, height: 900 } }); const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };
  try {
    console.log('--- Demo mode ---');
    const d = await page();
    await d.goto(DEMO, { waitUntil: 'domcontentloaded' }); await d.waitForSelector('#side .nav');
    await d.click('#side .nav[data-id="docs"]');
    ok('Docs opens on the list of projects', await d.locator('.docproj').count() === 4 && /Projects/.test(await d.locator('.crumb').innerText()));
    ok('each project card shows how many documents it has', /ClarityOS[\s\S]*3 documents/.test(await d.locator('#docmain').innerText()));
    ok('no upload button before a project is picked', await d.locator('#upload').count() === 0);
    await d.fill('#docQ', 'staging');
    ok('searching from the project list finds documents in any project', /AWS staging architecture/.test(await d.locator('#docmain').innerText()));
    await d.click('#docmain .docrow:has-text("AWS staging architecture")');
    ok('a search result opens its project and the document', /ClarityOS/.test(await d.locator('.crumb').innerText()) && /AWS staging architecture/.test(await d.locator('#docprev h2').innerText()));
    ok('sample documents show their description', /How the AWS staging environment is laid out/.test(await d.locator('.docdesc').innerText()));
    await d.click('.crumb button');
    await d.click('.docproj:has-text("ClarityOS")');
    ok('opening a project lists only its documents', await d.locator('#doclist .docrow').count() === 3);
    await previews(d, 'demo');
    await d.selectOption('#who', 'pranjal'); await d.click('#side .nav[data-id="docs"]');
    if (await d.locator('.crumb button').count()) await d.click('.crumb button');   // back to the project list
    ok('people outside a project do not see its card', !/Work Intelligence Engine/.test(await d.locator('#docmain').innerText()));
    await d.click('.docproj:has-text("ClarityOS")'); await d.click('.docrow:has-text("sample-deck.pptx")');
    ok('only the uploader (or a Super Admin) can edit a description', await d.locator('[data-act="docedit"]').count() === 0);

    console.log('--- Real sign-in (local stack) ---');
    const a = await page();
    await a.goto(BASE + '/team', { waitUntil: 'domcontentloaded' }); await a.waitForSelector('#authform');
    await a.fill('#auEmail', 'aarya@goxl.test'); await a.fill('#auPass', 'Test-pass-1234'); await a.click('#authform button[type=submit]'); await a.waitForSelector('#side .nav');
    await a.click('#side .nav[data-id="docs"]');
    ok('live: Docs opens on the list of projects', await a.locator('.docproj').count() >= 1);
    await a.click('.docproj:has-text("ClarityOS")');
    await previews(a, 'live');
    const v = await page();
    await v.goto(BASE + '/team', { waitUntil: 'domcontentloaded' }); await v.waitForSelector('#authform');
    await v.fill('#auEmail', 'ayush@goxl.test'); await v.fill('#auPass', 'Test-pass-1234'); await v.click('#authform button[type=submit]'); await v.waitForSelector('#side .nav');
    await v.click('#side .nav[data-id="docs"]'); await v.click('.docproj:has-text("ClarityOS")'); await v.click('.docrow:has-text("sample-image.png")');
    ok('live: a teammate sees the description', /Logo test image/.test(await v.locator('.docdesc').innerText()));
    ok('live: a teammate cannot edit it', await v.locator('[data-act="docedit"]').count() === 0);
    const forged = await v.evaluate(async () => { const cfg = window.GOXL_CONFIG, k = Object.keys(localStorage).find(x => /auth-token$/.test(x)), t = JSON.parse(localStorage.getItem(k)).access_token;
      const r = await fetch(cfg.supabaseUrl + '/rest/v1/docs?name=eq.sample-image.png', { method: 'PATCH', headers: { apikey: cfg.supabaseKey, authorization: 'Bearer ' + t, 'content-type': 'application/json', prefer: 'return=representation' }, body: JSON.stringify({ description: 'hijacked' }) });
      return { s: r.status, b: await r.text() }; });
    ok('live: a hand-made request from a teammate changes nothing', forged.s < 300 ? forged.b === '[]' : true, JSON.stringify(forged));
    const moved = await a.evaluate(async () => { const cfg = window.GOXL_CONFIG, k = Object.keys(localStorage).find(x => /auth-token$/.test(x)), t = JSON.parse(localStorage.getItem(k)).access_token;
      const r = await fetch(cfg.supabaseUrl + '/rest/v1/docs?name=eq.sample-image.png', { method: 'PATCH', headers: { apikey: cfg.supabaseKey, authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify({ storage_path: 'other/x' }) });
      return r.status; });
    ok('live: even the uploader cannot change anything but the description', moved >= 400, String(moved));
    ok('no script errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) { fails++; console.log('FAIL test run stopped early: ' + e.message.split('\n')[0] + ' @ ' + (e.stack.split('\n').find(l => /docs.cjs/.test(l)) || '')); }
  await b.close(); console.log(`\nPASSED: ${passes}  FAILED: ${fails}`); process.exit(fails ? 1 : 0);
})();
