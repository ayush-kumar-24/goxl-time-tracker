// Reassembling a streamed reply.
//
// The Claude API sends a reply as a run of server-sent events. We need two things
// from them at once: the words, as soon as they arrive, so the screen can fill in;
// and the finished content blocks, because the tool loop and the stored message
// need the whole thing. These functions do both, and are pure so they can be
// tested without a network.

export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown; json?: string };

export type StreamState = {
  blocks: Block[];
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number };
};

export const newStream = (): StreamState => ({
  blocks: [], stop_reason: null,
  usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 }
});

type Ev = Record<string, unknown> & { type?: string };
const num = (v: unknown) => typeof v === 'number' ? v : 0;

/** Folds one event into the state. Returns the text that just arrived, and the
 *  name of a tool call that just began, so the caller can report both. */
export function applyEvent(s: StreamState, ev: Ev): { text?: string; tool?: string } {
  const t = ev.type;
  if (t === 'message_start') {
    const u = ((ev.message as Record<string, unknown>)?.usage || {}) as Record<string, unknown>;
    s.usage.input_tokens = num(u.input_tokens);
    s.usage.cache_read_input_tokens = num(u.cache_read_input_tokens);
    return {};
  }
  if (t === 'content_block_start') {
    const b = (ev.content_block || {}) as Record<string, unknown>;
    if (b.type === 'text') { s.blocks.push({ type: 'text', text: String(b.text || '') }); return {}; }
    if (b.type === 'tool_use') {
      s.blocks.push({ type: 'tool_use', id: String(b.id || ''), name: String(b.name || ''), input: {}, json: '' });
      return { tool: String(b.name || '') };
    }
    return {};
  }
  if (t === 'content_block_delta') {
    const d = (ev.delta || {}) as Record<string, unknown>;
    const b = s.blocks[num(ev.index)] || s.blocks[s.blocks.length - 1];
    if (!b) return {};
    if (d.type === 'text_delta' && b.type === 'text') { b.text += String(d.text || ''); return { text: String(d.text || '') }; }
    if (d.type === 'input_json_delta' && b.type === 'tool_use') { b.json = (b.json || '') + String(d.partial_json || ''); return {}; }
    return {};
  }
  if (t === 'content_block_stop') {
    const b = s.blocks[num(ev.index)];
    if (b && b.type === 'tool_use') {
      try { b.input = b.json ? JSON.parse(b.json) : {}; } catch { b.input = {}; }
      delete b.json;
    }
    return {};
  }
  if (t === 'message_delta') {
    const d = (ev.delta || {}) as Record<string, unknown>;
    if (d.stop_reason) s.stop_reason = String(d.stop_reason);
    const u = (ev.usage || {}) as Record<string, unknown>;
    if (u.output_tokens !== undefined) s.usage.output_tokens = num(u.output_tokens);
    return {};
  }
  return {};
}

/** The content blocks as the API wants them back: no half-parsed JSON left over. */
export function finish(s: StreamState) {
  return s.blocks.map(b => b.type === 'tool_use'
    ? { type: 'tool_use', id: b.id, name: b.name, input: b.input }
    : { type: 'text', text: b.text });
}

/** Turns a run of raw SSE text into the JSON objects it carries. Events arrive
 *  split across network chunks, so whatever is left over is kept for next time. */
export class SseReader {
  private buf = '';
  push(chunk: string): Ev[] {
    this.buf += chunk;
    const out: Ev[] = [];
    let i;
    while ((i = this.buf.indexOf('\n\n')) !== -1) {
      const frame = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const body = line.slice(5).trim();
        if (!body || body === '[DONE]') continue;
        try { out.push(JSON.parse(body)); } catch { /* a frame cut in half is not ours to fix */ }
      }
    }
    return out;
  }
}
