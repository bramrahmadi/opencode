import { expect, test } from "bun:test"
import { Effect } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_CONFIG } from "../src/config"
import { applyContextPolicy, loadPlan } from "../src/context"
import { StateStore } from "../src/state"
import { FakeTokenizer } from "./helpers/fake-tokenizer"

const config = { ...DEFAULT_CONFIG, keepLastFiles: 1, boundaryFraction: 0.5 }

const textOf = (part: unknown): string =>
  typeof part === "object" && part !== null && "text" in part ? String((part as { text: unknown }).text) : ""

const toolOutputValue = (message: unknown): string =>
  (message as { content: Array<{ output: { value: string } }> }).content[0].output.value

const policyInput = (overrides: Partial<Parameters<typeof applyContextPolicy>[0]> = {}) => ({
  state: new StateStore().get("s1"),
  config,
  messages: [] as unknown[],
  system: [] as unknown[],
  tokenizer: new FakeTokenizer(),
  windowTokens: 10_000,
  maxOutputTokens: 0,
  repoMap: null,
  planText: "",
  originalRequest: "hi",
  requestTokens: 10,
  ...overrides,
})

test("under the boundary nothing is touched", () => {
  const state = new StateStore().get("s1")
  const messages: unknown[] = [{ role: "user", content: [{ type: "text", text: "hi" }] }]
  const out = applyContextPolicy({
    state,
    config,
    messages,
    system: [],
    tokenizer: new FakeTokenizer(),
    windowTokens: 1000,
    maxOutputTokens: 0,
    repoMap: null,
    planText: "",
    originalRequest: "hi",
    requestTokens: 10,
  })
  expect(out.boundary.kind).toBe("none")
  expect(out.evicted).toEqual([])
})

test("over the boundary, old reads are stubbed in the oldest prefix", () => {
  const state = new StateStore().get("s1")
  const big = "x".repeat(400)
  const messages: unknown[] = [
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: { path: "old.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "read", output: { type: "text", value: big } }] },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "c2", toolName: "read", input: { path: "new.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "c2", toolName: "read", output: { type: "text", value: big } }] },
  ]
  const out = applyContextPolicy({
    state,
    config,
    messages,
    system: [],
    tokenizer: new FakeTokenizer(),
    windowTokens: 1000,
    maxOutputTokens: 0,
    repoMap: null,
    planText: "",
    originalRequest: "hi",
    requestTokens: 900,
  })
  expect(out.evicted).toEqual(["c1"])
  expect(toolOutputValue(messages[1])).toContain("evicted")
})

test("injections are marker-deduped and reorientation runs once", () => {
  const state = new StateStore().get("s1")
  state.reorientPending = true
  const system: unknown[] = []
  const input = {
    state,
    config,
    messages: [] as unknown[],
    system,
    tokenizer: new FakeTokenizer(),
    windowTokens: 10_000,
    maxOutputTokens: 0,
    repoMap: "a.ts:\n  function a",
    planText: "## Goal\ng",
    originalRequest: "fix",
    requestTokens: 1,
  }
  applyContextPolicy(input)
  applyContextPolicy(input)
  const texts = system.map(textOf).join("\n")
  expect(texts.match(/a\.ts:/g)).toHaveLength(1)
  expect(texts.match(/## Original request/g)).toHaveLength(1)
  expect(state.reorientPending).toBe(false)
})

test("over the boundary with nothing evictable still compacts and terminates", () => {
  const state = new StateStore().get("s1")
  const messages: unknown[] = [{ role: "user", content: [{ type: "text", text: "x".repeat(800) }] }]
  const out = applyContextPolicy({
    state,
    config,
    messages,
    system: [],
    tokenizer: new FakeTokenizer(),
    windowTokens: 1000,
    maxOutputTokens: 0,
    repoMap: null,
    planText: "",
    originalRequest: "hi",
    requestTokens: 900,
  })
  expect(out.boundary.kind).toBe("compact")
  expect(out.evicted).toEqual([])
})

test("eviction: false stubs nothing", () => {
  const big = "x".repeat(400)
  const messages: unknown[] = [
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: { path: "old.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "read", output: { type: "text", value: big } }] },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "c2", toolName: "read", input: { path: "new.ts" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "c2", toolName: "read", output: { type: "text", value: big } }] },
  ]
  const out = applyContextPolicy(
    policyInput({ config: { ...config, eviction: false }, messages, requestTokens: 900, windowTokens: 1000 }),
  )
  expect(out.evicted).toEqual([])
  expect(toolOutputValue(messages[1])).toBe(big)
})

test("repoMap: false injects no repo map", () => {
  const input = policyInput({ config: { ...config, repoMap: false }, repoMap: "a.ts:\n  function a" })
  applyContextPolicy(input)
  expect(input.system.map(textOf).join("\n")).not.toContain("a.ts:")
})

test("plan: false injects no plan", () => {
  const input = policyInput({ config: { ...config, plan: false }, planText: "## Goal\ng" })
  applyContextPolicy(input)
  expect(input.system.map(textOf).join("\n")).not.toContain("## Goal")
})

test("reorientation: false injects nothing after a pending flag", () => {
  const state = new StateStore().get("s1")
  state.reorientPending = true
  const input = policyInput({ state, config: { ...config, reorientation: false }, originalRequest: "fix" })
  applyContextPolicy(input)
  expect(input.system.map(textOf).join("\n")).not.toContain("## Original request")
  expect(state.reorientPending).toBe(true)
})

test("plan: false leaves .context/PLAN.md untouched", async () => {
  const root = await mkdtemp(join(tmpdir(), "ctx-plan-"))
  try {
    expect(await Effect.runPromise(loadPlan({ ...DEFAULT_CONFIG, root, plan: false }, "do the thing"))).toBe("")
    expect(await Bun.file(join(root, ".context/PLAN.md")).exists()).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("plan: true seeds and writes .context/PLAN.md", async () => {
  const root = await mkdtemp(join(tmpdir(), "ctx-plan-"))
  try {
    const text = await Effect.runPromise(loadPlan({ ...DEFAULT_CONFIG, root }, "do the thing"))
    expect(text.length).toBeGreaterThan(0)
    expect(await Bun.file(join(root, ".context/PLAN.md")).text()).toBe(text)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
