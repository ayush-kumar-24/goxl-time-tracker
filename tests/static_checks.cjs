/* The checks a browser test cannot make, because they only bite in live mode or
 * inside the Edge Function, which neither the demo nor this container can run.
 *
 *   node tests/static_checks.cjs
 *
 * 1. team/backend.js runs in strict mode and works by replacing functions that
 *    team/index.html declares. Assigning to a name index.html never declared throws
 *    ReferenceError at load and leaves a blank page.
 * 2. A supabase-js query builder is a thenable, not a Promise: it has .then but no
 *    .catch. Chaining .catch on one throws "catch is not a function" where it runs,
 *    which inside the Edge Function means a failed reply.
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

// --- 2. no .catch chained onto a Supabase query builder ---
const tsFiles = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full); else if (e.name.endsWith('.ts')) tsFiles.push(full);
  }
})(path.join(root, 'supabase/functions'));

const chained = [];
for (const file of tsFiles) {
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (/\.(rpc|from|select|insert|update|delete|upsert|storage)\b[^;]*\.catch\s*\(/.test(line))
      chained.push(path.relative(root, file) + ':' + (i + 1));
  });
}
if (chained.length) {
  fails++;
  console.log('FAIL .catch chained onto a Supabase query builder at ' + chained.join(', '));
  console.log('     A builder has .then but no .catch. Wrap the call in try/catch instead.');
} else {
  console.log('PASS no Supabase builder is given a .catch in the ' + tsFiles.length + ' Edge Function files');
}

// --- 3. nothing in the Edge Function that a model may refuse ---
// claude-sonnet-5-5 rejects tool_choice of type "tool" or "any": every briefing and
// every set of suggestions failed on it. Asking for the tool in the prompt works on
// every model, so the parameter is not used at all.
const forced = [];
for (const file of tsFiles) {
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (/tool_choice\s*:/.test(line)) forced.push(path.relative(root, file) + ':' + (i + 1));
  });
}
if (forced.length) {
  fails++;
  console.log('FAIL tool_choice used at ' + forced.join(', '));
  console.log('     Not every model accepts type "tool" or "any". Ask for the tool in the prompt.');
} else {
  console.log('PASS no model call forces a tool choice');
}

console.log('\nFAILED: ' + fails);
process.exit(fails ? 1 : 0);
