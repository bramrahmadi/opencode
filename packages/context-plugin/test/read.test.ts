import { expect, test } from "bun:test"
import { Option, Schema } from "effect"
import { StateStore } from "../src/state"
import { applyReadPolicy, matchesReadPage, MAX_RESULT_BYTES, readTransform, shouldHandleRead } from "../src/read"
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

test("limit without offset starts at the first line", () => {
  const state = new StateStore().get("s1")
  const out = applyReadPolicy(
    { path: "big.ts", content: Array.from({ length: 900 }, (_, i) => `l${i + 1}`).join("\n"), mtimeMs: 1, limit: 10 },
    state,
    new FakeTokenizer(),
  )
  expect(out.text).toContain("lines 1-10")
})

test("a changed file with the same mtime recovers with fresh content, then stubs", () => {
  const state = new StateStore().get("s1")
  applyReadPolicy({ path: "a.ts", content: "a\nb", mtimeMs: 1 }, state, new FakeTokenizer())
  const second = applyReadPolicy({ path: "a.ts", content: "a\nb\nc", mtimeMs: 1 }, state, new FakeTokenizer())
  expect(second.kind).toBe("content")
  expect(second.text).toContain("3| c")
  expect(applyReadPolicy({ path: "a.ts", content: "a\nb\nc", mtimeMs: 1 }, state, new FakeTokenizer()).kind).toBe(
    "stub",
  )
})

test("only completed textual reads are handled", () => {
  expect(shouldHandleRead({ tool: "read", status: "completed", contentType: "text" })).toBe(true)
  expect(shouldHandleRead({ tool: "read", status: "completed", contentType: "directory" })).toBe(false)
  expect(shouldHandleRead({ tool: "read", status: "completed", contentType: "media" })).toBe(false)
  expect(shouldHandleRead({ tool: "read", status: "error", contentType: "text" })).toBe(false)
  expect(shouldHandleRead({ tool: "grep", status: "completed", contentType: "text" })).toBe(false)
})

test("one enormous line is capped instead of flooding the context", () => {
  const state = new StateStore().get("s1")
  const out = applyReadPolicy(
    { path: "blob.json", content: "x".repeat(1_000_000), mtimeMs: 1 },
    state,
    new FakeTokenizer(),
  )
  expect(out.kind).toBe("content")
  expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(MAX_RESULT_BYTES)
  expect(out.text).toContain("capped")
})

test("lines dropped by the byte cap are not recorded as read", () => {
  const state = new StateStore().get("s1")
  const lines = Array.from({ length: 300 }, (_, i) => `${i + 1} ${"x".repeat(200)}`)
  const content = lines.join("\n")
  const first = applyReadPolicy({ path: "long.txt", content, mtimeMs: 1 }, state, new FakeTokenizer())
  expect(first.kind).toBe("content")
  expect(first.text).toContain("capped")
  expect(Buffer.byteLength(first.text)).toBeLessThanOrEqual(MAX_RESULT_BYTES)
  expect(first.range?.to).toBeLessThan(300)

  // Line 290 was past the cap, so the model may still read it.
  const later = applyReadPolicy(
    { path: "long.txt", content, mtimeMs: 1, offset: 290, limit: 5 },
    state,
    new FakeTokenizer(),
  )
  expect(later.kind).toBe("content")
  expect(later.text).toContain("290| ")
})

test("dedupe: false returns content on every read", () => {
  const state = new StateStore().get("s1")
  const input = { path: "a.ts", content: small, mtimeMs: 1 }
  expect(applyReadPolicy(input, state, new FakeTokenizer(), { dedupe: false }).kind).toBe("content")
  expect(applyReadPolicy(input, state, new FakeTokenizer(), { dedupe: false }).kind).toBe("content")
})

test("the guard only accepts a local file whose page matches", () => {
  expect(matchesReadPage({ offset: 1, content: "a\nb" }, "a\nb\nc")).toBe(true)
  expect(matchesReadPage({ offset: 1, content: "a\nb" }, "x\ny")).toBe(false)
  expect(matchesReadPage({ offset: 2, content: "b\nexcerpt" }, "a\nb\nexcerpt\n")).toBe(true)
  expect(matchesReadPage({ offset: 3, content: "c" }, "a\nb")).toBe(false)
  expect(matchesReadPage({ offset: 1, content: "" }, "not empty")).toBe(false)
  expect(matchesReadPage({ offset: 1, content: "" }, "anything\n")).toBe(false)
  expect(matchesReadPage({ offset: 1, content: "" }, "")).toBe(true)
  expect(matchesReadPage({ offset: 1, content: "ab" }, "abc\n")).toBe(false)
  expect(matchesReadPage({ offset: 1, content: "abc" }, "ab\n")).toBe(false)
  expect(matchesReadPage({ offset: 1, content: "a\r\nb" }, "a\nb\n")).toBe(true)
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
