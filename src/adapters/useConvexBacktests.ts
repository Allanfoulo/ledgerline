import { useMutation, useQuery } from 'convex/react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { TradeInput, Pair } from '../domain/trade'
import type { BacktestArchive, BacktestArchiveDraft } from '../domain/backtestArchive'

export type BacktestSession = { id: string; date: string; pair: Pair; startTime: string; endTime: string; trades: TradeInput[]; hasChartArchive: boolean }
export type BacktestDraft = Omit<BacktestSession, 'id' | 'hasChartArchive'> & { sessionKey: string; archive?: BacktestArchiveDraft }
export function useConvexBacktests(authenticated: boolean, accountId: string) {
  const sessions = useQuery(api.backtests.list, authenticated && accountId ? { accountId: accountId as Id<'tradingAccounts'> } : 'skip') as BacktestSession[] | undefined
  const save = useMutation(api.backtests.save)
  return { backtests: sessions ?? [], saveBacktest: async (draft: BacktestDraft) => { await save({ accountId: accountId as Id<'tradingAccounts'>, ...draft, archive: draft.archive ? { ...draft.archive, planVersionId: draft.archive.planVersionId as Id<'executionPlanVersions'> | undefined } : undefined }) } }
}

export function useConvexBacktestArchive(authenticated: boolean, sessionId: string | null) {
  return useQuery(api.backtests.archive, authenticated && sessionId ? { sessionId: sessionId as Id<'backtestSessions'> } : 'skip') as BacktestArchive | null | undefined
}
