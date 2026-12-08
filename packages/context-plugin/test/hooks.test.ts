import { afterAll, expect, mock } from "bun:test"
import { Agent, Tool as ToolSchema } from "@opencode/plugin/effect"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { Tool } from "@opencode/core/tool"
import type { ToolHooks } from "@opencode/plugin/effect/tool"
import { Effect, Schema } from "effect"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { StateStore } from "../src/state"
import { FakeTokenizer } from "./helpers/fake-tokenizer"

// Setup loads the Qwen tokenizer from disk; these tests exercise wiring, so use the fake.
mock.module("@company/context/src/tokens/tokenizer", () => ({
  QwenTokenizer: { load: async () => new FakeTokenizer() },
}))
afterAll(() => mock.restore())
const { makePlugin } = await import("../index")

const it = testEffect(PluginTestLayer)

const tempDir = () =>
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "ctx-hooks-"))),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  )

const activate = (options: Record<string, unknown>, state: StateStore) =>
  Effect.gen(function* () {
    const tools = yield* Tool.Service
    yield* tools.transform((editor) => {
      editor.add({
        name: "read",
        description: "stand-in for the host's read tool",
        input: Schema.Struct({ path: Schema.String }),
        execute: () => Effect.die("unused"),
      })
    })
    const plugins = yield* Plugin.Service
    const host = yield* PluginHost.make(plugins, "company.context")
    yield* makePlugin(state).effect({ ...host, options })
    return yield* PluginHooks.Service
  })

const readEvent = (input: {
  sessionID: Session.ID
  path: string
  page: string
  offset?: number
  limit?: number
  result?: ToolSchema.Result
}): ToolHooks["execute.after"] => ({
  tool: "read",
  codemode: false,
  sessionID: input.sessionID,
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_read"),
  id: ToolSchema.CallID.make("call_read"),
  input: {
    path: input.path,
    ...(input.offset === undefined ? {} : { offset: input.offset }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  },
  status: "completed",
  result: input.result ?? { output: { type: "text", offset: 1, content: input.page }, content: "host page" },
})

const editEvent = (sessionID: Session.ID, path: string): ToolHooks["execute.after"] => ({
  tool: "edit",
  codemode: false,
  sessionID,
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_edit"),
  id: ToolSchema.CallID.make("call_edit"),
  input: { path },
  status: "completed",
  result: { content: "ok" },
})

const completed = (event: ToolHooks["execute.after"]) => {
  if (event.status !== "completed") throw new Error("expected a completed tool event")
  return event
}

it.effect("a read is rewritten, indexed and ledgered", () =>
  Effect.gen(function* () {
    const root = yield* tempDir()
    const path = join(root, "a.ts")
    yield* Effect.promise(() => writeFile(path, "a\nb\nc"))
    const state = new StateStore()
    const hooks = yield* activate({ tokenizerDir: "/fake/tokenizer", root }, state)
    const sessionID = Session.ID.make("ses_read")

    const after = completed(
      yield* hooks.trigger("tool", "execute.after", readEvent({ sessionID, path, page: "a\nb\nc" })),
    )
    expect(after.result.content).toContain("1| a")
    expect(after.result.content).toContain("3| c")
    expect(state.get(sessionID).index.render(2000, (text) => text.length)).toContain(path)
    expect(state.get(sessionID).ledger.byTool().read).toBeGreaterThan(0)
  }),
)

it.effect("an edit invalidates the cached read", () =>
  Effect.gen(function* () {
    const root = yield* tempDir()
    const path = join(root, "a.ts")
    yield* Effect.promise(() => writeFile(path, "a\nb\nc"))
    const state = new StateStore()
    const hooks = yield* activate({ tokenizerDir: "/fake/tokenizer", root }, state)
    const sessionID = Session.ID.make("ses_edit")

    completed(yield* hooks.trigger("tool", "execute.after", readEvent({ sessionID, path, page: "a\nb\nc" })))
    const repeat = completed(
      yield* hooks.trigger("tool", "execute.after", readEvent({ sessionID, path, page: "a\nb\nc" })),
    )
    expect(repeat.result.content).toContain("already read")

    yield* hooks.trigger("tool", "execute.after", editEvent(sessionID, path))

    const after = completed(
      yield* hooks.trigger("tool", "execute.after", readEvent({ sessionID, path, page: "a\nb\nc" })),
    )
    expect(after.result.content).toContain("1| a")
    expect(after.result.content).not.toContain("already read")
  }),
)

it.effect("grep output is grouped and formatted", () =>
  Effect.gen(function* () {
    const state = new StateStore()
    const hooks = yield* activate({ tokenizerDir: "/fake/tokenizer" }, state)
    const event: ToolHooks["execute.after"] = {
      tool: "grep",
      codemode: false,
      sessionID: Session.ID.make("ses_grep"),
      agent: Agent.ID.make("build"),
      messageID: SessionMessage.ID.make("msg_grep"),
      id: ToolSchema.CallID.make("call_grep"),
      input: { pattern: "foo" },
      status: "completed",
      result: {
        output: [
          { entry: { path: "a.ts" }, line: 3, text: "foo" },
          { entry: { path: "a.ts" }, line: 9, text: "foo again" },
        ],
        content: "Found 2 matches\n  Line 3: foo\n  Line 9: foo again",
      },
    }
    const after = completed(yield* hooks.trigger("tool", "execute.after", event))
    expect(after.result.content).toBe("a.ts\n  3| foo\n  9| foo again")
  }),
)

it.effect("readCaps: false returns the host page untouched even with dedupe on", () =>
  Effect.gen(function* () {
    const root = yield* tempDir()
    const path = join(root, "a.ts")
    yield* Effect.promise(() => writeFile(path, "a\nb\nc"))
    const state = new StateStore()
    const hooks = yield* activate({ tokenizerDir: "/fake/tokenizer", readCaps: false, dedupe: true }, state)
    const sessionID = Session.ID.make("ses_uncapped")
    const result: ToolSchema.Result = {
      output: { type: "text", offset: 1, content: "a\nb\nc" },
      content: "host page",
    }

    for (let call = 0; call < 2; call++) {
      const after = completed(
        yield* hooks.trigger("tool", "execute.after", readEvent({ sessionID, path, page: "a\nb\nc", result })),
      )
      expect(after.result.content).toBe("host page")
    }
  }),
)
