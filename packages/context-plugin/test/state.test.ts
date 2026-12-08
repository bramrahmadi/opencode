import { expect, test } from "bun:test"
import { StateStore, turnOf } from "../src/state"

test("turn numbers are stable per message and increment for new ones", () => {
  const state = new StateStore().get("s1")
  expect(turnOf(state, "m1")).toBe(1)
  expect(turnOf(state, "m1")).toBe(1)
  expect(turnOf(state, "m2")).toBe(2)
})

test("state is per session and deleted on demand", () => {
  const store = new StateStore()
  expect(store.get("a")).not.toBe(store.get("b"))
  store.delete("a")
  expect(store.size()).toBe(1)
})
