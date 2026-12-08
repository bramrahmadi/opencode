import type { RepoMapIndex } from "@company/context/src/discovery/index"
import { FileIndex } from "@company/context/src/memory/file-index"
import { emptyPlan, type PlanData } from "@company/context/src/memory/plan-file"
import { ReadCache } from "@company/context/src/reads/cache"
import { TokenLedger } from "@company/context/src/telemetry/ledger"

export class SessionState {
  readonly cache = new ReadCache()
  readonly index = new FileIndex()
  plan: PlanData = emptyPlan()
  readonly ledger = new TokenLedger()
  readonly turns = new Map<string, number>()
  repoMap?: RepoMapIndex
  repoMapStarted = false
  reorientPending = false
}

export class StateStore {
  private readonly states = new Map<string, SessionState>()

  get(sessionID: string): SessionState {
    const existing = this.states.get(sessionID)
    if (existing) return existing
    const state = new SessionState()
    this.states.set(sessionID, state)
    return state
  }

  delete(sessionID: string): void {
    this.states.delete(sessionID)
  }

  size(): number {
    return this.states.size
  }
}

export function turnOf(state: SessionState, messageID: string): number {
  const seen = state.turns.get(messageID)
  if (seen !== undefined) return seen
  const turn = state.turns.size + 1
  state.turns.set(messageID, turn)
  return turn
}
