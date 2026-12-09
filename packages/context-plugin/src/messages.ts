import type { MessageKind, SessionEntry } from "@company/context/src/memory/eviction"

// Request messages reach the plugin as unknown values; this is the one boundary that narrows them.
// @opencode/ai names tool fields id/name/result; the program fixtures use toolCallId/toolName/output.
type Fields = Record<string, unknown>

const fieldsOf = (value: unknown): Fields | undefined =>
  typeof value === "object" && value !== null ? (value as Fields) : undefined

const stringOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)

const partsOf = (message: unknown): Fields[] => {
  const content = fieldsOf(message)?.content
  if (!Array.isArray(content)) return []
  return content.map(fieldsOf).filter((part): part is Fields => part !== undefined)
}

const callIdOf = (part: Fields): string | undefined => stringOf(part.toolCallId) ?? stringOf(part.id)
const toolNameOf = (part: Fields): string | undefined => stringOf(part.toolName) ?? stringOf(part.name)
const toolOutputOf = (part: Fields): Fields | undefined => fieldsOf(part.output) ?? fieldsOf(part.result)

const READ_TOOLS = new Set(["read", "grep", "glob", "outline", "find_symbol", "find_references"])
const EDIT_TOOLS = new Set(["edit", "write", "patch"])
const SHELL_TOOLS = new Set(["shell", "bash"])
const TEST_COMMAND = /test|pytest|dotnet test|bun test/

const kindOf = (tool: string | undefined, input: unknown): MessageKind => {
  if (tool !== undefined && READ_TOOLS.has(tool)) return "read"
  if (tool !== undefined && EDIT_TOOLS.has(tool)) return "edit"
  const command = fieldsOf(input)?.command
  if (tool !== undefined && SHELL_TOOLS.has(tool) && typeof command === "string" && TEST_COMMAND.test(command))
    return "test"
  return "other-tool"
}

const pathOf = (input: unknown): string | undefined => stringOf(fieldsOf(input)?.path)

/** One entry per request message, or per tool result for tool messages. */
export function toSessionEntries(messages: readonly unknown[]): SessionEntry[] {
  const calls = new Map<string, Fields>()
  for (const message of messages) {
    for (const part of partsOf(message)) {
      const id = part.type === "tool-call" ? callIdOf(part) : undefined
      if (id !== undefined) calls.set(id, part)
    }
  }
  return messages.flatMap((message, index): SessionEntry[] => {
    const fields = fieldsOf(message)
    const turn = index + 1
    const id = stringOf(fields?.id) ?? `turn-${turn}`
    switch (fields?.role) {
      case "user":
        return [{ id, kind: "user", turn, tokens: 0 }]
      case "assistant":
        // shortcut: compaction summaries are not reliably identifiable in provider messages, map them as assistant
        return [{ id, kind: "assistant", turn, tokens: 0 }]
      case "tool":
        return partsOf(message).flatMap((part) => {
          const callId = callIdOf(part)
          if (part.type !== "tool-result" || callId === undefined) return []
          const call = calls.get(callId)
          const filePath = call === undefined ? undefined : pathOf(call.input)
          return [
            {
              id: callId,
              kind: kindOf(toolNameOf(part) ?? (call === undefined ? undefined : toolNameOf(call)), call?.input),
              turn,
              tokens: 0,
              ...(filePath === undefined ? {} : { filePath }),
            },
          ]
        })
      default:
        return []
    }
  })
}

const stubText = (turn: number) => `[evicted read result from turn ${turn}; re-read from disk if needed]`

/**
 * Replaces the text of every tool result named in `ids`, keeping the messages' role, ids and structure.
 * Returns how many results it stubbed; an already-stubbed result counts again, so the call is idempotent.
 */
export function stubReadResults(messages: unknown[], ids: readonly string[]): number {
  const wanted = new Set(ids)
  let stubbed = 0
  messages.forEach((message, index) => {
    if (fieldsOf(message)?.role !== "tool") return
    for (const part of partsOf(message)) {
      const callId = callIdOf(part)
      if (part.type !== "tool-result" || callId === undefined || !wanted.has(callId)) continue
      const output = toolOutputOf(part)
      if (!output) continue
      output.value = Array.isArray(output.value) ? [{ type: "text", text: stubText(index + 1) }] : stubText(index + 1)
      stubbed++
    }
  })
  return stubbed
}
