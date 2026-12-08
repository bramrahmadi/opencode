import type { ReadResult } from "@company/context/src/reads/service"
import { ReadService } from "@company/context/src/reads/service"
import type { Tokenizer } from "@company/context/src/tokens/tokenizer"
import { Schema } from "effect"
import type { SessionState } from "./state"

export interface ReadAfterInput {
  path: string
  offset?: number
  limit?: number
  force?: boolean
  content: string
  mtimeMs: number
  outline?: string
}

/** The part of the tool editor readTransform uses, so tests can pass a plain object. */
export interface ReadToolEditor {
  get(id: string): { input: unknown } | undefined
  update(id: string, update: (tool: { input: unknown }) => void): void
}

export function shouldHandleRead(event: {
  tool: string
  status: "completed" | "error"
  contentType: "text" | "directory" | "media" | "other"
}): boolean {
  return event.tool === "read" && event.status === "completed" && event.contentType === "text"
}

export function applyReadPolicy(input: ReadAfterInput, state: SessionState, tokenizer: Tokenizer): ReadResult {
  return new ReadService(state.cache).read({
    path: input.path,
    content: input.content,
    mtimeMs: input.mtimeMs,
    turn: state.turns.size + 1,
    from: input.offset,
    to: input.offset !== undefined && input.limit !== undefined ? input.offset + input.limit - 1 : undefined,
    force: input.force,
    outline: input.outline,
  })
}

const isStruct = (schema: unknown): schema is Schema.Struct<Schema.Struct.Fields> =>
  Schema.isSchema(schema) && "fields" in schema

export function readTransform(editor: ReadToolEditor): void {
  const read = editor.get("read")
  if (!read || !isStruct(read.input)) return
  const fields = read.input.fields
  editor.update("read", (tool) => {
    tool.input = Schema.Struct({
      ...fields,
      force: Schema.optionalKey(Schema.Boolean).annotate({
        description: "Read the file again even if it was already read this session",
      }),
    })
  })
}
