import { languageForPath, SymbolExtractor } from "@company/context/src/discovery/symbols"
import { parsePlan, renderPlan, seedPlanFromHandoff } from "@company/context/src/memory/plan-file"
import { countRequest } from "@company/context/src/tokens/request"
import { QwenTokenizer } from "@company/context/src/tokens/tokenizer"
import { Plugin } from "@opencode/plugin/effect"
import type { SessionRequestMessage } from "@opencode/plugin/effect/session"
import { Effect, Option, Schema, Stream } from "effect"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { parseConfig } from "./src/config"
import { applyContextPolicy } from "./src/context"
import { recordToolResult, resultText } from "./src/ledger"
import { invalidateAfterEdit, MUTATION_TOOLS } from "./src/mutations"
import { applyReadPolicy, matchesReadPage, readTransform, shouldHandleRead } from "./src/read"
import { ensureRepoMap, repoMapText } from "./src/repo-map"
import { StateStore, turnOf } from "./src/state"
import { symbolToolInfos } from "./src/symbol-tools"

const ReadCallInput = Schema.Struct({
  path: Schema.String,
  offset: Schema.optionalKey(Schema.Int),
  limit: Schema.optionalKey(Schema.Int),
  force: Schema.optionalKey(Schema.Boolean),
})

const ReadToolOutput = Schema.Struct({
  type: Schema.Literals(["text", "directory", "media"]),
  offset: Schema.optionalKey(Schema.Int),
  content: Schema.optionalKey(Schema.String),
})

const decodeReadInput = Schema.decodeUnknownOption(ReadCallInput)
const decodeReadOutput = Schema.decodeUnknownOption(ReadToolOutput)

/** Loads the Qwen tokenizer named by QWEN_TOKENIZER_DIR; setup fails instead of estimating. */
function loadTokenizer(dir: string | undefined): Effect.Effect<QwenTokenizer> {
  if (dir === undefined)
    return Effect.die(new Error("context plugin: QWEN_TOKENIZER_DIR is not set; point it at a Qwen tokenizer directory"))
  return Effect.tryPromise({
    try: () => QwenTokenizer.load(dir),
    catch: (cause) =>
      new Error(
        `context plugin: cannot load the Qwen tokenizer from ${dir} (QWEN_TOKENIZER_DIR): ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
  }).pipe(Effect.orDie)
}

const partText = (part: SessionRequestMessage["content"][number]): string => {
  switch (part.type) {
    case "text":
    case "reasoning":
      return part.text
    case "tool-call":
      return JSON.stringify(part.input) ?? ""
    case "tool-result":
      return typeof part.result.value === "string" ? part.result.value : JSON.stringify(part.result.value) ?? ""
    case "compaction":
      return part.text ?? ""
    default:
      return ""
  }
}

const messageText = (message: SessionRequestMessage): string => message.content.map(partText).join("\n")

const firstUserText = (messages: readonly SessionRequestMessage[]): string => {
  const message = messages.find((item) => item.role === "user")
  return message === undefined ? "" : messageText(message)
}

/** Reads PLAN.md, seeding it from the first user message and writing it back when missing. */
const readPlan = (path: string, seed: string): Effect.Effect<string> =>
  Effect.tryPromise(() => readFile(path, "utf8")).pipe(
    Effect.catchCause(() => {
      const text = renderPlan(seedPlanFromHandoff(seed))
      return Effect.tryPromise(async () => {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, text, "utf8")
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning(`context plugin: cannot write ${path}`, cause)),
        Effect.as(text),
      )
    }),
  )

export default Plugin.define({
  id: "company.context",
  effect: Effect.fn(function* (ctx) {
    const config = parseConfig(ctx.options)
    const state = new StateStore()
    const tokenizer = yield* loadTokenizer(config.tokenizerDir)
    const extractor = yield* Effect.tryPromise(() => SymbolExtractor.create()).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("context plugin: symbol outlines unavailable", cause).pipe(Effect.as(undefined)),
      ),
    )

    yield* ctx.tool.transform((editor) => readTransform(editor))
    if (extractor) {
      yield* ctx.tool.transform((editor) =>
        symbolToolInfos({ root: ctx.location.directory, extractor }).forEach((tool) => editor.add(tool)),
      )
    }
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.gen(function* () {
        if (event.status !== "completed") return
        const output = Option.getOrUndefined(decodeReadOutput(event.result.output))
        if (!shouldHandleRead({ tool: event.tool, status: event.status, contentType: output?.type ?? "other" })) return
        if (output?.offset === undefined || output.content === undefined) return
        const input = Option.getOrUndefined(decodeReadInput(event.input))
        if (!input) return
        const path = resolve(ctx.location.directory, input.path)
        const file = yield* Effect.tryPromise(async () => {
          const [content, info] = await Promise.all([readFile(path, "utf8"), stat(path)])
          return { content, mtimeMs: info.mtimeMs }
        }).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!file) return
        // The path may resolve elsewhere (a `cd` cwd, another machine): only act when the
        // local file demonstrably holds the page the read tool returned.
        if (!matchesReadPage({ offset: output.offset, content: output.content }, file.content)) return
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
    // A failed edit may still have changed the file, so both outcomes invalidate.
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.sync(() => {
        if (!MUTATION_TOOLS.some((name) => name === event.tool)) return
        const session = state.get(event.sessionID)
        invalidateAfterEdit(session, event.tool, event.input, turnOf(session, event.messageID), ctx.location.directory)
      }),
    )
    // Every tool result, completed or failed, is what the ledger counts.
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.sync(() => {
        const text = event.status === "completed" ? resultText(event.result) : event.error.message
        recordToolResult(state.get(event.sessionID), { tool: event.tool, messageID: event.messageID, text }, tokenizer)
      }),
    )

    yield* ctx.session.hook("context", (event) =>
      Effect.gen(function* () {
        const models = yield* ctx.model.list().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("context plugin: model list unavailable", cause).pipe(Effect.as(undefined)),
          ),
        )
        const model = models?.data.find(
          (item) => item.providerID === event.model.providerID && item.id === event.model.id,
        )
        // Without a window there is nothing to plan against; leave the request untouched.
        if (!model || model.limit.context <= model.limit.output) return

        const session = state.get(event.sessionID)
        const originalRequest = firstUserText(event.messages)
        const planText = yield* readPlan(resolve(config.root, ".context/PLAN.md"), originalRequest)
        session.plan = parsePlan(planText)
        if (extractor) {
          ensureRepoMap(session, {
            root: config.root,
            tokenizer,
            budget: config.mapBudgetTokens,
            cachePath: resolve(config.root, ".context/repo-map.json"),
            extractor,
            excludes: [".context"],
          })
        }

        const requestTokens = countRequest(tokenizer, {
          system: event.system.map((part) => part.text).join("\n"),
          tools: Object.entries(event.tools).map(([name, tool]) => ({
            name,
            description: tool.description,
            parameters: tool.input as unknown as Record<string, unknown>,
          })),
          messages: event.messages.map((message) => ({ role: message.role, content: messageText(message) })),
        })

        applyContextPolicy({
          state: session,
          config,
          messages: event.messages,
          system: event.system,
          tokenizer,
          windowTokens: model.limit.context,
          maxOutputTokens: model.limit.output,
          repoMap: repoMapText(session),
          planText,
          originalRequest,
          requestTokens,
        })
      }),
    )

    yield* ctx.event
      .subscribe({ types: ["session.compaction.ended"] })
      .pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            state.get(event.data.sessionID).reorientPending = true
          }),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )

    yield* Effect.logInfo(`context plugin: ${config.root} (${state.size()} sessions)`)
  }),
})
