// Checks the stream reassembly without Deno or a network: the file is transpiled and imported.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('/opt/node-tools/node_modules/typescript');
const here = new URL('.', import.meta.url).pathname;
const js = ts.transpileModule(readFileSync(join(here, 'stream.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const dir = mkdtempSync(join(tmpdir(), 'stream-'));
writeFileSync(join(dir, 'stream.mjs'), js);
const { newStream, applyEvent, finish, SseReader } = await import(join(dir, 'stream.mjs'));

let fails = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) console.log('PASS ' + name);
  else { console.log(`FAIL ${name}:\n  got  ${g}\n  want ${w}`); fails++; }
};

// --- a plain answer, word by word ---
let s = newStream(), seen = '';
for (const ev of [
  { type:'message_start', message:{ usage:{ input_tokens: 1200, cache_read_input_tokens: 800 } } },
  { type:'content_block_start', index:0, content_block:{ type:'text', text:'' } },
  { type:'content_block_delta', index:0, delta:{ type:'text_delta', text:'Three ' } },
  { type:'content_block_delta', index:0, delta:{ type:'text_delta', text:'tasks pending.' } },
  { type:'content_block_stop', index:0 },
  { type:'message_delta', delta:{ stop_reason:'end_turn' }, usage:{ output_tokens: 42 } },
  { type:'message_stop' }
]) { const r = applyEvent(s, ev); if (r.text) seen += r.text; }
eq('the words arrive as they are sent', seen, 'Three tasks pending.');
eq('the finished block holds the whole answer', finish(s), [{ type:'text', text:'Three tasks pending.' }]);
eq('usage is counted, cache reads included', s.usage, { input_tokens:1200, output_tokens:42, cache_read_input_tokens:800 });
eq('the turn ended', s.stop_reason, 'end_turn');

// --- a tool call, its arguments split across deltas ---
s = newStream(); let tool = '';
for (const ev of [
  { type:'content_block_start', index:0, content_block:{ type:'text', text:'' } },
  { type:'content_block_delta', index:0, delta:{ type:'text_delta', text:'Let me look.' } },
  { type:'content_block_stop', index:0 },
  { type:'content_block_start', index:1, content_block:{ type:'tool_use', id:'t1', name:'list_tasks' } },
  { type:'content_block_delta', index:1, delta:{ type:'input_json_delta', partial_json:'{"assignee_' } },
  { type:'content_block_delta', index:1, delta:{ type:'input_json_delta', partial_json:'id":"me","limit":5}' } },
  { type:'content_block_stop', index:1 },
  { type:'message_delta', delta:{ stop_reason:'tool_use' }, usage:{ output_tokens: 10 } }
]) { const r = applyEvent(s, ev); if (r.tool) tool = r.tool; }
eq('the tool is named as it starts', tool, 'list_tasks');
eq('its arguments are rebuilt from the pieces', finish(s),
   [{ type:'text', text:'Let me look.' }, { type:'tool_use', id:'t1', name:'list_tasks', input:{ assignee_id:'me', limit:5 } }]);
eq('and the loop knows to run it', s.stop_reason, 'tool_use');

// --- broken JSON must not take the whole reply down ---
s = newStream();
applyEvent(s, { type:'content_block_start', index:0, content_block:{ type:'tool_use', id:'t2', name:'list_tasks' } });
applyEvent(s, { type:'content_block_delta', index:0, delta:{ type:'input_json_delta', partial_json:'{"broken' } });
applyEvent(s, { type:'content_block_stop', index:0 });
eq('half an argument becomes no arguments, not a crash', finish(s), [{ type:'tool_use', id:'t2', name:'list_tasks', input:{} }]);

// --- the SSE reader, fed the way a network feeds it ---
const r = new SseReader();
eq('half a frame yields nothing yet', r.push('event: x\ndata: {"type":"a"'), []);
eq('the rest of it completes the event', r.push('}\n\n'), [{ type:'a' }]);
eq('two frames in one chunk', r.push('data: {"type":"b"}\n\ndata: {"type":"c"}\n\n'), [{ type:'b' }, { type:'c' }]);
eq('[DONE] and blank data are skipped', r.push('data: [DONE]\n\ndata:\n\n'), []);
eq('a frame that is not JSON is dropped quietly', r.push('data: not json\n\n'), []);

console.log('\nFAILED: ' + fails);
process.exit(fails ? 1 : 0);
