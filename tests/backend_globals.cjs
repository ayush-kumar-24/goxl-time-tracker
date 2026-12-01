/* team/backend.js runs in strict mode and works by replacing functions that
 * team/index.html declares. Assigning to a name index.html never declared throws
 * ReferenceError at load and leaves a blank page — and only in live mode, which the
 * demo tests never reach. This checks every name, in a second, without a browser.
 *
 *   node tests/backend_globals.cjs
 */
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'team/backend.js'), 'utf8');
const page = fs.readFileSync(path.join(root, 'team/index.html'), 'utf8');

// Top-level assignments in backend.js: two spaces of indent, a bare name, then "=".
const assigned = new Set();
for (const m of backend.matchAll(/^ {2}([A-Za-z_$][\w$]*)\s*=\s*(?!=)/gm)) assigned.add(m[1]);

const declaredIn = (name, text) =>
  new RegExp(`(^|[^\\w$.])(function\\s+${name}\\s*\\(|(const|let|var)\\s+${name}\\s*=)`).test(text);

const missing = [...assigned].filter(n => !declaredIn(n, page) && !declaredIn(n, backend));
let fails = 0;
if (missing.length) {
  fails++;
  console.log('FAIL backend.js assigns names index.html never declares: ' + missing.join(', '));
  console.log('     In strict mode that throws at load and the page stays blank.');
  console.log('     Declare each one in team/index.html (a demo version, even an empty one).');
} else {
  console.log(`PASS every one of the ${assigned.size} functions backend.js replaces is declared in index.html`);
}

// The guard that would have hidden it: a global the page calls must exist, not be sniffed for.
if (/typeof\s+loadChat\s*===\s*'function'/.test(page)) {
  fails++; console.log('FAIL loadChat is still called behind a typeof guard; declare it instead');
} else {
  console.log('PASS the page calls its own functions directly, so a missing one fails loudly');
}

console.log('\nFAILED: ' + fails);
process.exit(fails ? 1 : 0);
