import { languageForPath, SymbolExtractor } from "@company/context/src/discovery/symbols"
import type { Tokenizer } from "@company/context/src/tokens/tokenizer"
import { Plugin } from "@opencode/plugin/effect"
import { Effect, Option, Schema } from "effect"
import { readFile, stat } from "node:fs/promises"
import { resolve } from "node:path"
import { parseConfig } from "./src/config"
import { applyReadPolicy, readTransform, shouldHandleRead } from "./src/read"
import { StateStore } from "./src/state"

const ReadCallInput = Schema.Struct({
  path: Schema.String,
  offset: Schema.optionalKey(Schema.Int),
  limit: Schema.optionalKey(Schema.Int),
  force: Schema.optionalKey(Schema.Boolean),
})

const ReadToolOutput = Schema.Struct({
  type: Schema.Literals(["text", "directory", "media"]),
})

const decodeReadInput = Schema.decodeUnknownOption(ReadCallInput)
const decodeReadOutput = Schema.decodeUnknownOption(ReadToolOutput)

// shortcut: code-point estimate until the Qwen tokenizer is wired in; the read policy does not count tokens yet
const tokenizer: Tokenizer = { count: (text) => [...text].length }

export default Plugin.define({
  id: "company.context",
  effect: Effect.fn(function* (ctx) {
    const config = parseConfig(ctx.options)
    const state = new StateStore()
    const extractor = yield* Effect.tryPromise(() => SymbolExtractor.create()).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("context plugin: symbol outlines unavailable", cause).pipe(Effect.as(undefined)),
      ),
    )

    yield* ctx.tool.transform((editor) => readTransform(editor))
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.gen(function* () {
        if (event.status !== "completed") return
        const output = Option.getOrUndefined(decodeReadOutput(event.result.output))
        if (!shouldHandleRead({ tool: event.tool, status: event.status, contentType: output?.type ?? "other" })) return
        const input = Option.getOrUndefined(decodeReadInput(event.input))
        if (!input) return
        const path = resolve(ctx.location.directory, input.path)
        const file = yield* Effect.tryPromise(async () => {
          const [content, info] = await Promise.all([readFile(path, "utf8"), stat(path)])
          return { content, mtimeMs: info.mtimeMs }
        }).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!file) return
        const language = languageForPath(path)
        const symbols = extractor && language ? extractor.extract(file.content, language) : []
        const outline =
          symbols.map((symbol) => `${symbol.kind} ${symbol.name} (line ${symbol.line})`).join("\n") || undefined
        const result = applyReadPolicy(
          {
            path,
            offset: input.offset,
            limit: input.limit,
            force: input.force,
            content: file.content,
            mtimeMs: file.mtimeMs,
            outline,
          },
          state.get(event.sessionID),
          tokenizer,
        )
        event.result = { ...event.result, content: result.text }
      }),
    )
    yield* Effect.logInfo(`context plugin: ${config.root} (${state.size()} sessions)`)
  }),
})
