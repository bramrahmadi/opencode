import type { ToolCallRecord } from "@company/context/src/telemetry/ledger"
import type { Tokenizer } from "@company/context/src/tokens/tokenizer"
import type { Tool } from "@opencode/plugin/effect"
import { turnOf, type SessionState } from "./state"

export function resultText(result: Tool.Result): string {
  const content = result.content
  if (content === undefined) return ""
  if (typeof content === "string") return content
  return content.map((part) => (part.type === "text" ? part.text : "")).join("")
}

export function recordToolResult(
  state: SessionState,
  input: { tool: string; messageID: string; text: string },
  tokenizer: Tokenizer,
): ToolCallRecord {
  const record = { turn: turnOf(state, input.messageID), tool: input.tool, tokens: tokenizer.count(input.text) }
  state.ledger.record(record)
  return record
}
