import { Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import { parseConfig } from "./src/config"
import { StateStore } from "./src/state"

export default Plugin.define({
  id: "company.context",
  effect: Effect.fn(function* (ctx) {
    const config = parseConfig(ctx.options)
    const state = new StateStore()
    yield* Effect.logInfo(`context plugin: ${config.root} (${state.size()} sessions)`)
  }),
})
