import { afterAll, expect, mock } from "bun:test"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Tool } from "@opencode/core/tool"
import { Effect, Option, Schema } from "effect"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { FakeTokenizer } from "./helpers/fake-tokenizer"

// Setup loads the Qwen tokenizer from disk; this smoke test only checks wiring, so use the fake.
mock.module("@company/context/src/tokens/tokenizer", () => ({
  QwenTokenizer: { load: async () => new FakeTokenizer() },
}))
afterAll(() => mock.restore())
const { default: plugin } = await import("../index")

const it = testEffect(PluginTestLayer)

it.effect("registers its tools and hooks in the real host", () =>
  Effect.gen(function* () {
    const tools = yield* Tool.Service
    // In the host the built-in read tool is a pre internal plugin, activated before external plugins.
    // This fixture runs no internal plugins, so register the read tool the transform depends on.
    yield* tools.transform((editor) => {
      editor.add({
        name: "read",
        description: "stand-in for the host's read tool",
        input: Schema.Struct({ path: Schema.String }),
        execute: () => Effect.die("unused"),
      })
    })

    const host = yield* PluginHost.make(yield* Plugin.Service, "company.context")
    yield* plugin.effect({ ...host, options: { tokenizerDir: "/fake/tokenizer" } })

    const registered = yield* tools.list()
    expect(registered.map((tool) => tool.id)).toEqual(
      expect.arrayContaining(["outline", "find_symbol", "find_references"]),
    )
    const read = registered.find((tool) => tool.id === "read")
    expect(read).toBeDefined()
    const decodeRead = (value: unknown) => {
      if (read === undefined || !Schema.isSchema(read.input)) return undefined
      return Option.getOrUndefined(Schema.decodeUnknownOption(read.input)(value))
    }
    expect(decodeRead({ path: "a.ts" })).toEqual({ path: "a.ts" })
    expect(decodeRead({ path: "a.ts", force: true })).toEqual({ path: "a.ts", force: true })
    expect(decodeRead({ path: "a.ts", force: "yes" })).toBeUndefined()

    const hooks = yield* PluginHooks.Service
    expect(yield* hooks.has("session", "context")).toBe(true)
    expect(yield* hooks.has("tool", "execute.after")).toBe(true)
  }),
)
