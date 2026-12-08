import { Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import { parseConfig } from "./src/config"

export default Plugin.define({
  id: "company.context",
  effect: Effect.fn(function* (ctx) {
    const config = parseConfig(ctx.options)
    yield* Effect.logInfo(`context plugin: ${config.root}`)
  }),
})
