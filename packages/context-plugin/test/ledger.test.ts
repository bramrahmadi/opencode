import { expect, test } from "bun:test"
import { recordToolResult, resultText } from "../src/ledger"
import { StateStore } from "../src/state"
import { FakeTokenizer } from "./helpers/fake-tokenizer"

test("tool results are recorded with their turn and counted tokens", () => {
  const state = new StateStore().get("s1")
  const record = recordToolResult(state, { tool: "read", messageID: "m1", text: "12345" }, new FakeTokenizer())
  expect(record).toEqual({ turn: 1, tool: "read", tokens: 5 })
  expect(state.ledger.total()).toBe(5)
})

test("an empty result records a zero-token entry", () => {
  const state = new StateStore().get("s1")
  expect(recordToolResult(state, { tool: "read", messageID: "m1", text: "" }, new FakeTokenizer())).toEqual({
    turn: 1,
    tool: "read",
    tokens: 0,
  })
})

test("result text joins text parts and ignores files", () => {
  expect(resultText({ content: "hello" })).toBe("hello")
  expect(resultText({ content: [{ type: "text", text: "a" }, { type: "file", uri: "u", mime: "m" }] })).toBe("a")
  expect(resultText({})).toBe("")
})
