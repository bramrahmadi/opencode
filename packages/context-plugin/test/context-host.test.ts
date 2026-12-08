import { afterAll, expect, mock } from "bun:test"
import { Agent, Model, Provider } from "@opencode/plugin/effect"
import { Session } from "@opencode/core/session"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Effect, Logger, Stream } from "effect"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { host } from "../../core/test/plugin/host"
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
    Effect.promise(() => mkdtemp(join(tmpdir(), "ctx-host-"))),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  )

const providerID = Provider.ID.make("test")
const modelID = Model.ID.make("fake")
const model = {
  ...Model.Info.default(providerID, modelID),
  limit: { context: 10_000, output: 1_000 },
}

/** A host whose hooks are the real hook service and whose model list is the given one. */
const activate = (options: Record<string, unknown>, state: StateStore, models: readonly Model.Info[]) =>
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.Service
    const base = host()
    const ctx = host({
      model: {
        list: () => Effect.succeed({ location: base.location, data: models }),
        default: () => Effect.die("unused model.default"),
        transform: () => Effect.die("unused model.transform"),
        reload: () => Effect.die("unused model.reload"),
      },
      tool: {
        ...base.tool,
        transform: () => Effect.succeed({ dispose: Effect.void }),
        hook: (name, callback) => hooks.register("tool", name, callback),
      },
      session: {
        ...base.session,
        hook: (name, callback) => hooks.register("session", name, callback),
      },
      event: { subscribe: () => Stream.empty },
    })
    yield* makePlugin(state).effect({ ...ctx, options })
    return hooks
  })

const contextEvent = (): SessionHooks["context"] => ({
  sessionID: Session.ID.make("ses_ctx"),
  model: Model.Ref.make({ providerID, id: modelID }),
  system: [],
  messages: [{ role: "user", content: [{ type: "text", text: "fix the bug" }] }],
  options: {},
  agent: Agent.ID.make("build"),
  tools: {},
})

const textOf = (part: unknown): string =>
  typeof part === "object" && part !== null && "text" in part ? String((part as { text: unknown }).text) : ""

it.effect("session.context injects the plan once and the file index in orientation", () =>
  Effect.gen(function* () {
    const root = yield* tempDir()
    yield* Effect.promise(async () => {
      await mkdir(join(root, ".context"), { recursive: true })
      await writeFile(join(root, ".context/PLAN.md"), "## Goal\nship it\n")
    })
    const state = new StateStore()
    const sessionID = Session.ID.make("ses_ctx")
    state.get(sessionID).reorientPending = true
    state.get(sessionID).index.record({
      path: "src/a.ts",
      symbols: ["run"],
      range: { from: 1, to: 4 },
      mtimeMs: 1,
    })
    const hooks = yield* activate({ tokenizerDir: "/fake/tokenizer", root, repoMap: false }, state, [model])
    const event = contextEvent()

    yield* hooks.trigger("session", "context", event)

    const texts = event.system.map(textOf).join("\n")
    expect(texts).toContain("<!-- ctx:plan -->")
    expect(texts).toContain("ship it")
    expect(texts.match(/## Goal/g)).toHaveLength(1)
    expect(texts).toContain("<!-- ctx:orientation -->")
    expect(texts).toContain("src/a.ts")
    expect(state.get(sessionID).reorientPending).toBe(false)
  }),
)

it.effect("an unknown model warns once per plugin instance", () =>
  Effect.gen(function* () {
    const state = new StateStore()
    const hooks = yield* activate({ tokenizerDir: "/fake/tokenizer", repoMap: false }, state, [])
    const warnings: unknown[] = []
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(message)
    })
    const event = contextEvent()
    yield* hooks.trigger("session", "context", event).pipe(Effect.provide(Logger.layer([logger])))
    yield* hooks.trigger("session", "context", contextEvent()).pipe(Effect.provide(Logger.layer([logger])))
    expect(warnings).toHaveLength(1)
  }),
)
