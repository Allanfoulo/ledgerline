import { useMutation, useQuery } from 'convex/react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { BlindReplayCandle, BlindReplayFill, BlindReplayPosition, BlindReplayThesis } from '../domain/blindReplayDrill'
import type { TradeInput } from '../domain/trade'
import type { TradePrintReviewContent } from '../domain/printReview'

export type BlindReplaySummary = {
  id: string
  status: 'awaiting_thesis' | 'active' | 'completed'
  revision: number
  reviewVersion: number
  planVersion?: number
  strategyVersion?: number
  createdAt: number
  completedAt?: number
  simulatedNetPnl?: number
}

export type BlindReplayDrillState = {
  id: string
  accountId: string
  pair: string
  status: 'awaiting_thesis' | 'active' | 'completed'
  revision: number
  cutoffTime: string
  currentTime: string
  timeGapMinutes: number
  hasNext: boolean
  canFinish: boolean
  candles: BlindReplayCandle[]
  thesis?: BlindReplayThesis
  positions: BlindReplayPosition[]
  fills: BlindReplayFill[]
  closedTrades: TradeInput[]
  reviewVersion: number
  planVersion?: number
  strategyVersion?: number
  simulatedNetPnl: number
  reflection?: string
  originalReview?: TradePrintReviewContent
  originalOutcome?: { side: string; pair: string; entryDate: string; exitDate: string; entry: number; exit: number; netPnl: number }
}

// Convex codegen needs the configured deployment, which is unavailable in offline worktrees.
// Keep the generated API file untouched; the public module resolves from the server source at runtime.
const drillApi = (api as any).blindReplayDrills
const requestId = () => crypto.randomUUID()

export function useConvexBlindReplayDrills(authenticated: boolean, printId: string | null, drillId: string | null) {
  const summaries = useQuery(drillApi.listForPrint, authenticated && printId ? { printId: printId as Id<'tradePrints'> } : 'skip') as BlindReplaySummary[] | undefined
  const drill = useQuery(drillApi.get, authenticated && drillId ? { drillId: drillId as Id<'blindReplayDrills'> } : 'skip') as BlindReplayDrillState | undefined
  const startMutation = useMutation(drillApi.start)
  const thesisMutation = useMutation(drillApi.commitThesis)
  const stepMutation = useMutation(drillApi.step)
  const enterMutation = useMutation(drillApi.enter)
  const exitMutation = useMutation(drillApi.exit)
  const finishMutation = useMutation(drillApi.finish)

  return {
    summaries,
    drill,
    start: (input: { printId: string; reviewVersionId: string; expectedReviewRevision: number; commandId?: string }) => startMutation({ printId: input.printId as Id<'tradePrints'>, reviewVersionId: input.reviewVersionId as Id<'printReviewVersions'>, expectedReviewRevision: input.expectedReviewRevision, commandId: input.commandId ?? requestId() }),
    commitThesis: (input: { drillId: string; expectedRevision: number; thesis: BlindReplayThesis; commandId?: string }) => thesisMutation({ drillId: input.drillId as Id<'blindReplayDrills'>, expectedRevision: input.expectedRevision, thesis: input.thesis, commandId: input.commandId ?? requestId() }),
    step: (input: { drillId: string; expectedRevision: number; commandId?: string }) => stepMutation({ drillId: input.drillId as Id<'blindReplayDrills'>, expectedRevision: input.expectedRevision, commandId: input.commandId ?? requestId() }),
    enter: (input: { drillId: string; expectedRevision: number; side: 'Long' | 'Short'; lots: number; commandId?: string }) => enterMutation({ drillId: input.drillId as Id<'blindReplayDrills'>, expectedRevision: input.expectedRevision, side: input.side, lots: input.lots, commandId: input.commandId ?? requestId() }),
    exit: (input: { drillId: string; expectedRevision: number; positionId: string; lots: number; commission: number; commandId?: string }) => exitMutation({ drillId: input.drillId as Id<'blindReplayDrills'>, expectedRevision: input.expectedRevision, positionId: input.positionId, lots: input.lots, commission: input.commission, commandId: input.commandId ?? requestId() }),
    finish: (input: { drillId: string; expectedRevision: number; reflection: string; commandId?: string }) => finishMutation({ drillId: input.drillId as Id<'blindReplayDrills'>, expectedRevision: input.expectedRevision, reflection: input.reflection, commandId: input.commandId ?? requestId() }),
  }
}
