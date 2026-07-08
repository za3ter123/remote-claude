import { describe, it, expect } from 'vitest';
import { reduce, initialState, toolSummary, type Part, type StreamState } from './reducer';

function fold(events: unknown[]): StreamState {
  return events.reduce<StreamState>((s, e) => reduce(s, e), initialState);
}

const text = (p: Part) => (p.kind === 'text' ? p.text : '');

describe('stream-json reducer', () => {
  it('assembles streamed text deltas into one message part', () => {
    const state = fold([
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ', world' } } },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
    ]);
    expect(state.parts).toHaveLength(1);
    expect(text(state.parts[0])).toBe('Hello, world');
  });

  it('does not duplicate when the full assistant message follows the deltas', () => {
    const state = fold([
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } } },
      { type: 'assistant', message: { id: 'msg_1', content: [{ type: 'text', text: 'Hi there' }] } },
    ]);
    expect(state.parts).toHaveLength(1);
    expect(text(state.parts[0])).toBe('Hi there'); // final message is authoritative
  });

  it('groups a tool_use with its later tool_result into one part', () => {
    const state = fold([
      {
        type: 'assistant',
        message: {
          id: 'msg_2',
          content: [{ type: 'tool_use', id: 'toolu_9', name: 'Bash', input: { command: 'ls -la' } }],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_9', content: 'file.txt', is_error: false }] },
      },
    ]);
    expect(state.parts).toHaveLength(1);
    const tool = state.parts[0];
    expect(tool.kind).toBe('tool');
    if (tool.kind === 'tool') {
      expect(tool.name).toBe('Bash');
      expect(tool.result).toBe('file.txt');
      expect(tool.done).toBe(true);
      expect(tool.isError).toBe(false);
    }
  });

  it('assembles streamed tool input_json_delta into parsed input', () => {
    const state = fold([
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'm3' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Read' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"/a/b.ts"}' } } },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
    ]);
    const tool = state.parts[0];
    expect(tool.kind).toBe('tool');
    if (tool.kind === 'tool') {
      expect(toolSummary(tool.name, tool.input)).toBe('/a/b.ts');
    }
  });

  it('turns unknown event kinds into a raw part instead of crashing', () => {
    const state = fold([{ type: 'totally_unknown', weird: 1 }, null, { type: 'result', result: 'ok', is_error: false }]);
    expect(state.parts.some((p) => p.kind === 'raw')).toBe(true);
    expect(state.parts.some((p) => p.kind === 'result')).toBe(true);
  });
});
