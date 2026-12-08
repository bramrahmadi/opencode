import { expect, test } from "bun:test"
import { toSessionEntries, stubReadResults } from "../src/messages"

const messages = [
  { role: "user", content: [{ type: "text", text: "find the bug" }] },
  { role: "assistant", content: [
    { type: "tool-call", toolCallId: "c1", toolName: "read", input: { path: "a.ts" } },
    { type: "tool-call", toolCallId: "c2", toolName: "bash", input: { command: "bun test" } },
  ] },
  { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "read", output: { type: "text", value: "code" } }] },
  { role: "tool", content: [{ type: "tool-result", toolCallId: "c2", toolName: "bash", output: { type: "text", value: "ok" } }] },
]

test("maps roles and tools to entry kinds", () => {
  const entries = toSessionEntries(messages)
  expect(entries.map((e) => e.kind)).toEqual(["user", "assistant", "read", "test"])
  expect(entries[2].filePath).toBe("a.ts")
})

test("stubs exactly the named tool results, keeping ids and roles", () => {
  const copy = structuredClone(messages)
  const outputOf = (message: unknown, part: number) =>
    (message as { content: Array<{ output: { value: string } }> }).content[part].output.value
  expect(stubReadResults(copy, ["c1"])).toBe(1)
  expect(outputOf(copy[2], 0)).toContain("evicted")
  expect(outputOf(copy[3], 0)).toBe("ok")
  expect(stubReadResults(copy, ["c1"])).toBe(1) // idempotent
})

test("maps the production tool field names id, name and result", () => {
  const production = [
    { role: "user", content: [{ type: "text", text: "find the bug" }] },
    {
      role: "assistant",
      content: [{ type: "tool-call", id: "c1", name: "read", input: { path: "a.ts" } }],
    },
    {
      role: "tool",
      content: [{ type: "tool-result", id: "c1", name: "read", result: { type: "text", value: "code" } }],
    },
  ]
  const entries = toSessionEntries(production)
  expect(entries.map((entry) => entry.kind)).toEqual(["user", "assistant", "read"])
  expect(entries[2].id).toBe("c1")
  expect(entries[2].filePath).toBe("a.ts")

  const copy = structuredClone(production)
  expect(stubReadResults(copy, ["c1"])).toBe(1)
  expect((copy[2] as { content: Array<{ result: { value: string } }> }).content[0].result.value).toContain("evicted")
})
