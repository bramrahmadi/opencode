import { expect, test } from "bun:test"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { SymbolExtractor } from "@company/context/src/discovery/symbols"
import { runFindReferences, runFindSymbol, runOutline, symbolToolInfos } from "../src/symbol-tools"

const ex = await SymbolExtractor.create()

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ctx-sym-"))
  await mkdir(join(root, "src"))
  await writeFile(join(root, "src", "a.ts"), "function helper() {}\nclass C {}\n")
  // findSymbol searches git-tracked files only.
  Bun.spawnSync(["git", "init", "-q"], { cwd: root })
  Bun.spawnSync(["git", "add", "."], { cwd: root })
  return root
}

test("outlines a file", async () => {
  const root = await fixture()
  expect(await runOutline(root, "src/a.ts", ex)).toBe("function helper (line 1)\nclass C (line 2)")
})

test("finds a symbol definition by name", async () => {
  const root = await fixture()
  expect((await runFindSymbol(root, "helper", ex)).map((h) => `${h.path}:${h.line}`)).toEqual(["src/a.ts:1"])
})

test("finds references by name", async () => {
  const root = await fixture()
  expect((await runFindReferences(root, "helper")).map((r) => `${r.path}:${r.line}`)).toEqual(["src/a.ts:1"])
})

test("registers the three symbol tools as direct tools", () => {
  const tools = symbolToolInfos({ root: "/", extractor: ex })
  expect(tools.map((tool) => tool.name)).toEqual(["outline", "find_symbol", "find_references"])
  expect(tools.every((tool) => tool.options?.codemode === false)).toBe(true)
})
