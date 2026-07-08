// Reducer for verbatim Claude Code stream-json events (--include-partial-messages).
//
// Each session.event is one stream-json object. We fold a sequence of them into an
// ordered list of render Parts. Handles BOTH:
//   - partial deltas: { type:'stream_event', event:<Anthropic SSE event> }
//   - full messages:  { type:'assistant'|'user'|'result'|'system', ... }
// Unknown event kinds become a raw Part instead of crashing.

export type Part =
  | { id: string; kind: 'text'; text: string }
  | {
      id: string;
      kind: 'tool';
      toolId: string;
      name: string;
      input: unknown;
      inputBuf: string; // accumulates streamed input_json_delta
      result?: string;
      isError: boolean;
      done: boolean;
    }
  | { id: string; kind: 'result'; text: string; isError: boolean; cost?: number; durationMs?: number }
  | { id: string; kind: 'raw'; raw: unknown };

export interface StreamState {
  parts: Part[];
  curMsg: string | null; // id of the assistant message currently streaming
  seq: number; // monotonic counter for stable ids on id-less events
}

export const initialState: StreamState = { parts: [], curMsg: null, seq: 0 };

function upsert(parts: Part[], part: Part): Part[] {
  const i = parts.findIndex((p) => p.id === part.id);
  if (i === -1) return [...parts, part];
  const next = parts.slice();
  next[i] = part;
  return next;
}

function get(parts: Part[], id: string): Part | undefined {
  return parts.find((p) => p.id === id);
}

function asAny(v: unknown): any {
  return v as any;
}

function stringifyToolResult(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && 'text' in b ? String(asAny(b).text) : JSON.stringify(b)))
      .join('\n');
  }
  if (content == null) return '';
  return JSON.stringify(content, null, 2);
}

// Fold one Anthropic SSE streaming event (inner `event` of a stream_event wrapper).
function reduceStream(state: StreamState, ev: any): StreamState {
  switch (ev?.type) {
    case 'message_start':
      return { ...state, curMsg: ev.message?.id ?? `m${state.seq}`, seq: state.seq + 1 };
    case 'content_block_start': {
      const id = `${state.curMsg}:${ev.index}`;
      const block = ev.content_block ?? {};
      if (block.type === 'tool_use') {
        return {
          ...state,
          parts: upsert(state.parts, {
            id,
            kind: 'tool',
            toolId: block.id ?? id,
            name: block.name ?? 'tool',
            input: block.input ?? {},
            inputBuf: '',
            isError: false,
            done: false,
          }),
        };
      }
      // text (and any other block start) → text part
      return { ...state, parts: upsert(state.parts, { id, kind: 'text', text: block.text ?? '' }) };
    }
    case 'content_block_delta': {
      const id = `${state.curMsg}:${ev.index}`;
      const prev = get(state.parts, id);
      const d = ev.delta ?? {};
      if (d.type === 'text_delta') {
        const base = prev && prev.kind === 'text' ? prev.text : '';
        return { ...state, parts: upsert(state.parts, { id, kind: 'text', text: base + (d.text ?? '') }) };
      }
      if (d.type === 'input_json_delta' && prev && prev.kind === 'tool') {
        return { ...state, parts: upsert(state.parts, { ...prev, inputBuf: prev.inputBuf + (d.partial_json ?? '') }) };
      }
      return state;
    }
    case 'content_block_stop': {
      const id = `${state.curMsg}:${ev.index}`;
      const prev = get(state.parts, id);
      if (prev && prev.kind === 'tool' && prev.inputBuf) {
        try {
          return { ...state, parts: upsert(state.parts, { ...prev, input: JSON.parse(prev.inputBuf) }) };
        } catch {
          return state; // keep partial buffer; final assistant message will fix it
        }
      }
      return state;
    }
    default:
      return state; // message_delta / message_stop / ping — nothing to render
  }
}

// Fold a complete assistant message (final, authoritative content).
function reduceAssistant(state: StreamState, msg: any): StreamState {
  const msgId = msg?.id ?? state.curMsg ?? `m${state.seq}`;
  let parts = state.parts;
  const content: any[] = Array.isArray(msg?.content) ? msg.content : [];
  content.forEach((block, index) => {
    const id = `${msgId}:${index}`;
    if (block?.type === 'text') {
      parts = upsert(parts, { id, kind: 'text', text: block.text ?? '' });
    } else if (block?.type === 'tool_use') {
      const prev = get(parts, id);
      const existing = prev && prev.kind === 'tool' ? prev : undefined;
      parts = upsert(parts, {
        id,
        kind: 'tool',
        toolId: block.id ?? id,
        name: block.name ?? 'tool',
        input: block.input ?? {},
        inputBuf: '',
        result: existing?.result,
        isError: existing?.isError ?? false,
        done: existing?.done ?? false,
      });
    }
  });
  return { ...state, parts, seq: state.seq + 1 };
}

// Fold a user message (carries tool_result blocks).
function reduceUser(state: StreamState, msg: any): StreamState {
  const content = msg?.content;
  if (!Array.isArray(content)) return state;
  let parts = state.parts;
  for (const block of content) {
    if (block?.type !== 'tool_result') continue;
    const i = parts.findIndex((p) => p.kind === 'tool' && p.toolId === block.tool_use_id);
    if (i === -1) continue;
    const tool = parts[i] as Extract<Part, { kind: 'tool' }>;
    const next = parts.slice();
    next[i] = {
      ...tool,
      result: stringifyToolResult(block.content),
      isError: !!block.is_error,
      done: true,
    };
    parts = next;
  }
  return { ...state, parts };
}

/** Fold one verbatim stream-json event into the transcript state. Never throws. */
export function reduce(state: StreamState, event: unknown): StreamState {
  try {
    const ev = asAny(event);
    switch (ev?.type) {
      case 'stream_event':
        return reduceStream(state, ev.event);
      case 'assistant':
        return reduceAssistant(state, ev.message);
      case 'user':
        return reduceUser(state, ev.message);
      case 'result':
        return {
          ...state,
          seq: state.seq + 1,
          parts: [
            ...state.parts,
            {
              id: `result:${state.seq}`,
              kind: 'result',
              text: ev.result ?? (ev.is_error ? 'Error' : 'Done'),
              isError: !!ev.is_error,
              cost: ev.total_cost_usd,
              durationMs: ev.duration_ms,
            },
          ],
        };
      case 'system':
        return state; // init/handshake noise — nothing to render
      default:
        return {
          ...state,
          seq: state.seq + 1,
          parts: [...state.parts, { id: `raw:${state.seq}`, kind: 'raw', raw: event }],
        };
    }
  } catch {
    return state; // never crash the UI on a malformed event
  }
}

/** One-line summary of a tool call for the collapsed row. Pure + presentation-safe. */
export function toolSummary(name: string, input: unknown): string {
  const inp = asAny(input) ?? {};
  switch (name) {
    case 'Bash':
      return inp.command ?? '';
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return inp.file_path ?? inp.path ?? '';
    case 'Glob':
      return inp.pattern ?? '';
    case 'Grep':
      return inp.pattern ? `"${inp.pattern}"${inp.path ? ' in ' + inp.path : ''}` : '';
    case 'WebFetch':
    case 'WebSearch':
      return inp.url ?? inp.query ?? '';
    case 'Task':
      return inp.description ?? '';
    default: {
      const first = Object.values(inp)[0];
      return typeof first === 'string' ? first : '';
    }
  }
}
