/**
 * Fake `claude` CLI for tests. Speaks a tiny subset of the stream-json
 * control protocol so the daemon can be exercised without the real CLI
 * (which would recurse). Reports its own argv on the init event (`args`)
 * so tests can assert on the flags the daemon spawned it with; otherwise
 * behavior ignores argv.
 */
import { createInterface } from 'node:readline'

function emit(obj: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

const argv = process.argv.slice(2)
const resumeIdx = argv.indexOf('--resume')
const sessionId = resumeIdx >= 0 ? argv[resumeIdx + 1] : 'fake-1'

emit({
  type: 'system',
  subtype: 'init',
  session_id: sessionId,
  cwd: process.cwd(),
  model: 'claude-test[1m]',
  permissionMode: 'default',
  slash_commands: ['compact', 'model', 'context'],
  skills: ['caveman'],
  agents: ['planner'],
  tools: ['Bash', 'Read'],
  args: argv,
})

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(t)
  } catch {
    return
  }

  if (msg.type === 'user') {
    const message = msg.message as { content?: unknown }
    const text = typeof message?.content === 'string' ? message.content : ''
    emit({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `echo:${text}` }],
        usage: {
          input_tokens: 10_000,
          cache_read_input_tokens: 40_000,
          cache_creation_input_tokens: 0,
          output_tokens: 5,
        },
      },
    })
    // Ask permission to use a tool.
    emit({
      type: 'control_request',
      request_id: 'req-1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } },
    })
  } else if (msg.type === 'control_response') {
    const response = (msg.response as { response?: { behavior?: string } })?.response
    const allowed = response?.behavior === 'allow'
    emit({ type: 'result', subtype: 'success', is_error: false, allowed })
  } else if (msg.type === 'control_request' && (msg.request as { subtype?: string })?.subtype === 'interrupt') {
    emit({ type: 'result', subtype: 'success', is_error: false, interrupted: true })
  }
})
