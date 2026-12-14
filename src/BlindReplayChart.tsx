import { useEffect, useRef, useState } from 'react'
import { CandlestickSeries, ColorType, createChart, createSeriesMarkers } from 'lightweight-charts'
import type { IChartApi, ISeriesApi, ISeriesMarkersPluginApi, Time, UTCTimestamp } from 'lightweight-charts'
import type { BlindReplayCandle, BlindReplayFill } from './domain/blindReplayDrill'

function utcTime(value: string) {
  return (Date.parse(`${value}Z`) / 1000) as UTCTimestamp
}

export default function BlindReplayChart({ candles, pair, fills }: { candles: BlindReplayCandle[]; pair: string; fills: BlindReplayFill[] }) {
  const shellRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null)
  const [fullScreen, setFullScreen] = useState(false)
  const [fallbackFullScreen, setFallbackFullScreen] = useState(false)

  useEffect(() => {
    if (!hostRef.current) return
    const light = document.documentElement.dataset.theme === 'light'
    const chart = createChart(hostRef.current, { autoSize: true, layout: { background: { type: ColorType.Solid, color: light ? '#f9fcf7' : '#131a15' }, textColor: light ? '#405d48' : '#c0cec3', attributionLogo: true }, grid: { vertLines: { color: light ? '#e5ede3' : '#243128' }, horzLines: { color: light ? '#e5ede3' : '#243128' } }, timeScale: { timeVisible: true, secondsVisible: false, barSpacing: 9, minBarSpacing: 2, rightOffset: 5 }, rightPriceScale: { borderColor: light ? '#d0ded0' : '#344239', scaleMargins: { top: .14, bottom: .16 } }, crosshair: { vertLine: { color: '#718c78' }, horzLine: { color: '#718c78' } } })
    const series = chart.addSeries(CandlestickSeries, { upColor: light ? '#2b8652' : '#8dd8a4', downColor: light ? '#bd5950' : '#e8998e', wickUpColor: light ? '#2b8652' : '#8dd8a4', wickDownColor: light ? '#bd5950' : '#e8998e', borderVisible: false, priceFormat: { type: 'price', precision: pair === 'XAU/USD' ? 3 : 5, minMove: pair === 'XAU/USD' ? .001 : .00001 } })
    const markers = createSeriesMarkers(series, [])
    chartRef.current = chart
    seriesRef.current = series
    markersRef.current = markers
    const applyTheme = () => {
      const isLight = document.documentElement.dataset.theme === 'light'
      chart.applyOptions({ layout: { background: { type: ColorType.Solid, color: isLight ? '#f9fcf7' : '#131a15' }, textColor: isLight ? '#405d48' : '#c0cec3' }, grid: { vertLines: { color: isLight ? '#e5ede3' : '#243128' }, horzLines: { color: isLight ? '#e5ede3' : '#243128' } }, rightPriceScale: { borderColor: isLight ? '#d0ded0' : '#344239' } })
      series.applyOptions({ upColor: isLight ? '#2b8652' : '#8dd8a4', downColor: isLight ? '#bd5950' : '#e8998e', wickUpColor: isLight ? '#2b8652' : '#8dd8a4', wickDownColor: isLight ? '#bd5950' : '#e8998e' })
    }
    const observer = new MutationObserver(applyTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const onFullScreen = () => { setFullScreen(document.fullscreenElement === shellRef.current); if (document.fullscreenElement !== shellRef.current) setFallbackFullScreen(false) }
    document.addEventListener('fullscreenchange', onFullScreen)
    chart.timeScale().fitContent()
    return () => { observer.disconnect(); document.removeEventListener('fullscreenchange', onFullScreen); markers.detach(); chart.remove(); chartRef.current = null; seriesRef.current = null; markersRef.current = null }
  }, [pair])

  useEffect(() => {
    if (!seriesRef.current) return
    seriesRef.current.setData(candles.map((bar) => ({ ...bar, time: utcTime(bar.time) })))
    markersRef.current?.setMarkers(fills.map((fill) => ({ time: utcTime(`${fill.date}T${fill.time}:00`), position: fill.action === 'entry' ? fill.side === 'Long' ? 'belowBar' as const : 'aboveBar' as const : fill.side === 'Long' ? 'aboveBar' as const : 'belowBar' as const, shape: fill.action === 'entry' ? fill.side === 'Long' ? 'arrowUp' as const : 'arrowDown' as const : 'circle' as const, color: fill.action === 'entry' ? fill.side === 'Long' ? '#8dd8a4' : '#e8998e' : '#e7c987', text: `${fill.action === 'entry' ? 'Entry' : 'Exit'} ${fill.side} ${fill.lots}` })))
    chartRef.current?.timeScale().scrollToRealTime()
  }, [candles, fills])

  function zoom(factor: number) {
    const scale = chartRef.current?.timeScale()
    const range = scale?.getVisibleLogicalRange()
    if (!scale || !range) return
    const width = Math.max(12, (range.to - range.from) * factor)
    scale.setVisibleLogicalRange({ from: Math.max(0, range.to - width), to: range.to })
  }

  async function toggleFullScreen() {
    if (document.fullscreenElement === shellRef.current) { await document.exitFullscreen(); return }
    if (!shellRef.current?.requestFullscreen) { setFallbackFullScreen((value) => !value); return }
    try { await shellRef.current.requestFullscreen() }
    catch { setFallbackFullScreen((value) => !value) }
  }

  return <div ref={shellRef} className={`blind-replay-chart-shell${fullScreen || fallbackFullScreen ? ' is-expanded' : ''}${fallbackFullScreen ? ' fullscreen-fallback' : ''}`}>
    <div className="blind-replay-chart-toolbar" aria-label="Chart controls">
      <button className="button button-quiet" type="button" onClick={() => zoom(1.4)} aria-label="Zoom out">−</button>
      <button className="button button-quiet" type="button" onClick={() => zoom(.72)} aria-label="Zoom in">+</button>
      <button className="button button-quiet" type="button" onClick={() => chartRef.current?.timeScale().fitContent()}>Fit candles</button>
      <button className="button button-quiet" type="button" onClick={() => void toggleFullScreen()}>{fullScreen || fallbackFullScreen ? 'Exit full screen' : 'Full screen'}</button>
    </div>
    <div className="blind-replay-chart-area"><div ref={hostRef} className="blind-replay-light-chart" aria-label={`Blind replay ${pair} candlestick chart`}/></div>
    <p className="chart-attribution">Charting by <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView</a> · Lightweight Charts™</p>
  </div>
}
