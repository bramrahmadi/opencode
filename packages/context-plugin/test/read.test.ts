import { expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { StateStore } from "../src/state"
import { applyReadPolicy, readTransform, shouldHandleRead } from "../src/read"
import { FakeTokenizer } from "./helpers/fake-tokenizer"

const small = "a\nb\nc"

test("reads a small file, then stubs the repeat", () => {
  const state = new StateStore().get("s1")
  const input = { path: "a.ts", content: small, mtimeMs: 1 }
  expect(applyReadPolicy(input, state, new FakeTokenizer()).kind).toBe("content")
  expect(applyReadPolicy(input, state, new FakeTokenizer()).kind).toBe("stub")
})

test("force bypasses the stub", () => {
  const state = new StateStore().get("s1")
  const input = { path: "a.ts", content: small, mtimeMs: 1 }
  applyReadPolicy(input, state, new FakeTokenizer())
  expect(applyReadPolicy({ ...input, force: true }, state, new FakeTokenizer()).kind).toBe("content")
})

test("an offset/limit read becomes a capped range", () => {
  const state = new StateStore().get("s1")
  const big = Array.from({ length: 900 }, (_, i) => `l${i + 1}`).join("\n")
  const out = applyReadPolicy(
    { path: "big.ts", content: big, mtimeMs: 1, offset: 100, limit: 900 },
    state,
    new FakeTokenizer(),
  )
  expect(out.text).toContain("lines 100-399")
})

test("a changed file with the same mtime is stale", () => {
  const state = new StateStore().get("s1")
  applyReadPolicy({ path: "a.ts", content: "a\nb", mtimeMs: 1 }, state, new FakeTokenizer())
  expect(applyReadPolicy({ path: "a.ts", content: "a\nb\nc", mtimeMs: 1 }, state, new FakeTokenizer()).kind).toBe(
    "stale",
  )
})

test("only completed textual reads are handled", () => {
  expect(shouldHandleRead({ tool: "read", status: "completed", contentType: "text" })).toBe(true)
  expect(shouldHandleRead({ tool: "read", status: "completed", contentType: "directory" })).toBe(false)
  expect(shouldHandleRead({ tool: "read", status: "completed", contentType: "media" })).toBe(false)
  expect(shouldHandleRead({ tool: "read", status: "error", contentType: "text" })).toBe(false)
  expect(shouldHandleRead({ tool: "grep", status: "completed", contentType: "text" })).toBe(false)
})

test("readTransform adds force without dropping the existing fields", () => {
  const read = { input: Schema.Struct({ path: Schema.String }) }
  readTransform({
    get: (id) => (id === "read" ? read : undefined),
    update: (id, update) => {
      if (id === "read") update(read)
    },
  })
  const decode = (value: unknown): unknown => Option.getOrUndefined(Schema.decodeUnknownOption(read.input)(value))
  expect(decode({ path: "a.ts" })).toEqual({ path: "a.ts" })
  expect(decode({ path: "a.ts", force: true })).toEqual({ path: "a.ts", force: true })
})
