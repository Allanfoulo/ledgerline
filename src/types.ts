import type { Side } from './domain/trade'
export type { Side } from './domain/trade'

export type Execution = {
  date?: string
  time: string
  action: 'Buy' | 'Sell'
  price: number
  lots: number
}

export type Trade = {
  brokerSymbol?: string
  manualPosition?: boolean
  source?: 'sample' | 'real'
  historicalAligned?: boolean
  printStatus?: 'pending_chart' | 'pending_capture' | 'captured' | 'needs_data' | 'failed' | 'user_uploaded'
  executionSource?: 'recorded' | 'derived'
  id: string
  date: string
  exitDate?: string
  pair: 'EUR/USD' | 'GBP/USD' | 'AUD/USD' | 'XAU/USD'
  side: Side
  lots: number
  entry: number
  exit: number
  entryTime: string
  exitTime: string
  commission: number
  swap: number
  setup: string
  tags: string[]
  note: string
  executions: Execution[]
}

export type TradeWithPnl = Trade & {
  pips: number
  grossPnl: number
  netPnl: number
}
