import { expect, test } from "bun:test"
import { invalidateAfterEdit, MUTATION_TOOLS, pathOfMutation } from "../src/mutations"
import { StateStore } from "../src/state"

const range = { from: 1, to: 10 }
const record = (path: string) => ({ path, range, turn: 1, mtimeMs: 1, contentHash: "h", outline: "" })
const lookup = (path: string) => ({ path, range, mtimeMs: 1, contentHash: "h" })

test("each mutation tool's path field is recognized", () => {
  expect(pathOfMutation("edit", { path: "a.ts" })).toBe("a.ts")
  expect(pathOfMutation("write", { path: "b.ts" })).toBe("b.ts")
  expect(pathOfMutation("patch", { patchText: "*** Begin Patch\n*** Update File: c.ts\n@@\n-a\n+b\n*** End Patch" })).toBe(
    "c.ts",
  )
  expect(pathOfMutation("read", { path: "d.ts" })).toBeUndefined()
  expect(pathOfMutation("edit", {})).toBeUndefined()
})

test("the mutation tools are exactly edit, write and patch", () => {
  expect([...MUTATION_TOOLS]).toEqual(["edit", "write", "patch"])
})

test("a mutation marks the path's cached reads stale at its turn", () => {
  const state = new StateStore().get("s1")
  state.cache.record(record("a.ts"))
  expect(invalidateAfterEdit(state, "edit", { path: "a.ts" }, 4)).toBe("a.ts")
  expect(state.cache.lookup(lookup("a.ts"))).toEqual({
    kind: "stale",
    stub: "a.ts: stale since turn 4 (file changed); re-read required",
  })
})

test("a multi-file patch marks every file stale, including move targets", () => {
  const state = new StateStore().get("s1")
  for (const path of ["a.ts", "b.ts", "c.ts"]) state.cache.record(record(path))
  const patchText = [
    "*** Begin Patch",
    "*** Update File: a.ts",
    "*** Move to: b.ts",
    "@@",
    "-one",
    "+two",
    "*** Add File: c.ts",
    "+*** Update File: not-a-header.ts",
    "*** End Patch",
  ].join("\n")
  expect(invalidateAfterEdit(state, "patch", { patchText }, 3)).toBe("a.ts")
  for (const path of ["a.ts", "b.ts", "c.ts"]) {
    expect(state.cache.lookup(lookup(path)).kind).toBe("stale")
  }
})

test("relative paths resolve against the location root when one is given", () => {
  const state = new StateStore().get("s1")
  state.cache.record(record("/repo/a.ts"))
  expect(invalidateAfterEdit(state, "write", { path: "a.ts" }, 2, "/repo")).toBe("a.ts")
  expect(state.cache.lookup(lookup("/repo/a.ts")).kind).toBe("stale")
})

test("non-mutation tools leave the cache alone", () => {
  const state = new StateStore().get("s1")
  state.cache.record(record("a.ts"))
  expect(invalidateAfterEdit(state, "read", { path: "a.ts" }, 2)).toBeUndefined()
  expect(state.cache.lookup(lookup("a.ts")).kind).toBe("hit")
})
