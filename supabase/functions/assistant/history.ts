// A tool call and its result must stay together. The API refuses a thread that starts with
// an orphan tool_result, or ends with a tool_use nobody answered. Cutting a long thread down
// to the last few messages, or a run that stopped mid-loop, leaves exactly those loose ends,
// so drop them rather than send something that will be rejected.

export type Msg = { role: string; content: unknown };

export const blocksOf = (m: Msg) => Array.isArray(m.content) ? m.content as Array<{ type: string }> : [];

export function trimHistory(msgs: Msg[]): Msg[] {
  const out = msgs.slice();
  // from the front: until a plain user message
  while (out.length && !(out[0].role === 'user' && blocksOf(out[0]).length > 0 && blocksOf(out[0]).every(b => b.type === 'text'))) out.shift();
  // from the back: no unanswered tool call, and never end on a tool_result
  while (out.length && (blocksOf(out[out.length - 1]).some(b => b.type === 'tool_use')
                     || blocksOf(out[out.length - 1]).some(b => b.type === 'tool_result'))) out.pop();
  return out;
}
