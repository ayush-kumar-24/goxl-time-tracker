// Checks trimHistory without Deno: the file is transpiled and imported as plain JS.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('/opt/node-tools/node_modules/typescript');

const here = new URL('.', import.meta.url).pathname;
const src = readFileSync(join(here, 'history.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const dir = mkdtempSync(join(tmpdir(), 'hist-'));
const file = join(dir, 'history.mjs');
writeFileSync(file, js);
const { trimHistory } = await import(file);

let fails = 0;
const text = t => ({ role: 'user', content: [{ type: 'text', text: t }] });
const say = t => ({ role: 'assistant', content: [{ type: 'text', text: t }] });
const call = () => ({ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'list_tasks', input: {} }] });
const result = () => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '[]' }] });
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) console.log('PASS ' + name);
  else { console.log(`FAIL ${name}: got ${g} want ${w}`); fails++; }
};
const roles = m => m.map(x => x.role + ':' + (Array.isArray(x.content) ? x.content[0].type : '?'));

eq('a clean thread is untouched', roles(trimHistory([text('hi'), say('hello')])), ['user:text', 'assistant:text']);
eq('a leading tool_result is dropped', roles(trimHistory([result(), say('done'), text('next'), say('ok')])), ['user:text', 'assistant:text']);
eq('a leading assistant message is dropped', roles(trimHistory([say('…'), text('hi'), say('hello')])), ['user:text', 'assistant:text']);
eq('an unanswered tool call at the end is dropped', roles(trimHistory([text('hi'), call()])), ['user:text']);
eq('a trailing tool_result is dropped too', roles(trimHistory([text('hi'), call(), result()])), ['user:text']);
eq('a finished tool round survives', roles(trimHistory([text('hi'), call(), result(), say('four tasks')])),
   ['user:text', 'assistant:tool_use', 'user:tool_result', 'assistant:text']);
eq('nothing usable leaves nothing', trimHistory([result(), call()]), []);
eq('an empty thread stays empty', trimHistory([]), []);

console.log('\nFAILED: ' + fails);
process.exit(fails ? 1 : 0);
