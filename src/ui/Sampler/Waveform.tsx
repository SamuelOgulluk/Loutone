import { useCallback, useEffect, useRef, useState } from 'react'
import { samplerPlayer, voicePosition } from '@/sampler/player'
import { slicesOf, useSamplerStore } from '@/store/useSamplerStore'

const RULER = 20
const HANDLE = 7

function niceStep(span: number, width: number) {
  const target = (span / Math.max(1, width)) * 90
  const pow = Math.pow(10, Math.floor(Math.log10(target)))
  for (const m of [1, 2, 5, 10]) if (pow * m >= target) return pow * m
  return pow * 10
}

const fmt = (t: number, step: number) => {
  const m = Math.floor(t / 60)
  const s = t - m * 60
  const d = step < 0.1 ? 2 : step < 1 ? 1 : 0
  return `${m}:${s.toFixed(d).padStart(d ? 3 + d - 1 : 2, '0')}`
}

type Drag =
  | { kind: 'sel'; anchor: number; moved: boolean }
  | { kind: 'marker'; id: string }
  | { kind: 'pan'; x: number; start: number; end: number }

/** Grande forme d'onde : sélection au glisser, repères déplaçables, double-clic = repère, molette = zoom. */
export function Waveform() {
  const baseRef = useRef<HTMLCanvasElement>(null)
  const playRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 240 })
  const drag = useRef<Drag | null>(null)

  const buffer = useSamplerStore((s) => s.buffer)
  const rev = useSamplerStore((s) => s.rev)
  const view = useSamplerStore((s) => s.view)
  const sel = useSamplerStore((s) => s.sel)
  const markers = useSamplerStore((s) => s.markers)
  const activeSlice = useSamplerStore((s) => s.activeSlice)
  const setSel = useSamplerStore((s) => s.setSel)
  const setView = useSamplerStore((s) => s.setView)
  const addMarker = useSamplerStore((s) => s.addMarker)
  const moveMarker = useSamplerStore((s) => s.moveMarker)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: Math.max(200, el.clientWidth), h: Math.max(160, el.clientHeight) }))
    ro.observe(el)
    setSize({ w: Math.max(200, el.clientWidth), h: Math.max(160, el.clientHeight) })
    return () => ro.disconnect()
  }, [])

  const dur = buffer?.duration ?? 1
  const span = Math.max(0.001, view.end - view.start)
  const xOf = useCallback((t: number) => ((t - view.start) / span) * size.w, [view.start, span, size.w])
  const tOf = useCallback((x: number) => view.start + (x / size.w) * span, [view.start, span, size.w])

  /* ── dessin de fond : onde, sélection, repères ── */
  useEffect(() => {
    const cv = baseRef.current
    if (!cv) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.round(size.w * dpr)
    cv.height = Math.round(size.h * dpr)
    const g = cv.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const css = getComputedStyle(document.documentElement)
    const col = (n: string) => css.getPropertyValue(n).trim() || '#888'
    g.fillStyle = col('--bg-0')
    g.fillRect(0, 0, size.w, size.h)
    if (!buffer) return

    const mid = RULER + (size.h - RULER) / 2
    const amp = (size.h - RULER) / 2 - 6

    // règle
    g.fillStyle = col('--bg-2')
    g.fillRect(0, 0, size.w, RULER)
    const step = niceStep(span, size.w)
    g.font = '10px ui-monospace, monospace'
    g.textBaseline = 'middle'
    for (let t = Math.ceil(view.start / step) * step; t < view.end; t += step) {
      const x = Math.round(xOf(t)) + 0.5
      g.strokeStyle = col('--line')
      g.beginPath()
      g.moveTo(x, RULER - 5)
      g.lineTo(x, size.h)
      g.stroke()
      g.fillStyle = col('--muted')
      g.fillText(fmt(t, step), x + 3, RULER / 2)
    }

    // tranches : fond alterné + numéro
    const slices = slicesOf(markers, dur)
    slices.forEach((s, i) => {
      const x0 = xOf(s.start)
      const x1 = xOf(s.end)
      if (x1 < 0 || x0 > size.w) return
      if (s.id === activeSlice) {
        g.fillStyle = 'rgba(224,136,58,0.22)'
        g.fillRect(x0, RULER, x1 - x0, size.h - RULER)
      } else if (i % 2 === 1) {
        g.fillStyle = 'rgba(255,255,255,0.035)'
        g.fillRect(x0, RULER, x1 - x0, size.h - RULER)
      }
    })

    // sélection
    if (sel) {
      const a = xOf(Math.min(sel.a, sel.b))
      const b = xOf(Math.max(sel.a, sel.b))
      g.fillStyle = 'rgba(138,163,148,0.28)'
      g.fillRect(a, RULER, Math.max(1, b - a), size.h - RULER)
      g.fillStyle = col('--accent-2')
      g.fillRect(a, RULER, 1, size.h - RULER)
      g.fillRect(b - 1, RULER, 1, size.h - RULER)
    }

    // onde : min/max par pixel
    const chs = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
    const sr = buffer.sampleRate
    const s0 = view.start * sr
    const perPx = (span * sr) / size.w
    const stride = Math.max(1, Math.floor(perPx / 256))
    g.fillStyle = col('--text')
    g.globalAlpha = 0.9
    for (let px = 0; px < size.w; px++) {
      const a = Math.floor(s0 + px * perPx)
      const z = Math.min(buffer.length, Math.floor(s0 + (px + 1) * perPx) + 1)
      if (a >= buffer.length) break
      let lo = 0
      let hi = 0
      for (let i = Math.max(0, a); i < z; i += stride) {
        for (const c of chs) {
          const v = c[i]
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
      }
      const y0 = mid - Math.min(1, hi) * amp
      const y1 = mid - Math.max(-1, lo) * amp
      g.fillRect(px, y0, 1, Math.max(1, y1 - y0))
    }
    g.globalAlpha = 1
    g.fillStyle = col('--line')
    g.fillRect(0, mid, size.w, 1)

    // repères
    markers.forEach((m) => {
      const x = Math.round(xOf(m.t)) + 0.5
      if (x < -HANDLE || x > size.w + HANDLE) return
      g.strokeStyle = col('--accent')
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(x, RULER)
      g.lineTo(x, size.h)
      g.stroke()
      g.fillStyle = col('--accent')
      g.beginPath()
      g.moveTo(x - HANDLE, RULER)
      g.lineTo(x + HANDLE, RULER)
      g.lineTo(x, RULER + HANDLE + 2)
      g.closePath()
      g.fill()
    })
    g.font = '600 10px ui-sans-serif, system-ui'
    slices.forEach((s, i) => {
      const x = xOf(s.start)
      if (xOf(s.end) - x < 16 || x > size.w || xOf(s.end) < 0) return
      g.fillStyle = col('--accent')
      g.fillText(String(i + 1), Math.max(2, x) + 4, RULER + 18)
    })
  }, [buffer, rev, view, size, sel, markers, activeSlice, dur, span, xOf])

  /* ── tête de lecture ── */
  useEffect(() => {
    const cv = playRef.current
    if (!cv) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.round(size.w * dpr)
    cv.height = Math.round(size.h * dpr)
    let raf = 0
    const g = cv.getContext('2d')!
    const draw = () => {
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, size.w, size.h)
      const now = samplerPlayer.now()
      const voices = [samplerPlayer.regionVoice(), ...useSamplerStore.getState().markers.map((m) => samplerPlayer.padVoice(m.id)), samplerPlayer.padVoice('head')]
      for (const v of voices) {
        if (!v) continue
        const p = voicePosition(v, now)
        if (p == null || v.startedAt > now) continue
        const x = xOf(p)
        g.fillStyle = '#fff'
        g.fillRect(Math.round(x), RULER, 1.5, size.h - RULER)
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [size, xOf])

  /* ── souris ── */
  const localX = (e: React.PointerEvent | React.WheelEvent) => {
    const r = baseRef.current!.getBoundingClientRect()
    return e.clientX - r.left
  }

  const markerAt = (x: number, y: number) => {
    if (y > RULER + HANDLE + 14 && y < size.h) {
      // hors de la poignée : on accepte quand même un repère très proche de la ligne
      return markers.find((m) => Math.abs(xOf(m.t) - x) <= 4) ?? null
    }
    return markers.find((m) => Math.abs(xOf(m.t) - x) <= HANDLE + 2) ?? null
  }

  const onDown = (e: React.PointerEvent) => {
    if (!buffer) return
    const x = localX(e)
    const y = e.clientY - baseRef.current!.getBoundingClientRect().top
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      drag.current = { kind: 'pan', x, start: view.start, end: view.end }
      return
    }
    const m = markerAt(x, y)
    if (m) {
      drag.current = { kind: 'marker', id: m.id }
      return
    }
    drag.current = { kind: 'sel', anchor: tOf(x), moved: false }
  }

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !buffer) return
    const x = localX(e)
    if (d.kind === 'marker') moveMarker(d.id, tOf(x))
    else if (d.kind === 'sel') {
      const t = Math.max(0, Math.min(dur, tOf(x)))
      if (!d.moved && Math.abs(xOf(d.anchor) - x) < 4) return
      d.moved = true
      setSel({ a: Math.max(0, Math.min(dur, d.anchor)), b: t })
    } else if (d.kind === 'pan') {
      const dt = ((x - d.x) / size.w) * (d.end - d.start)
      const len = d.end - d.start
      const start = Math.max(0, Math.min(dur - len, d.start - dt))
      setView({ start, end: start + len })
    }
  }

  const onUp = () => {
    const d = drag.current
    drag.current = null
    if (d?.kind === 'sel' && !d.moved) setSel(null)
  }

  const onDouble = (e: React.MouseEvent) => {
    if (!buffer) return
    const r = baseRef.current!.getBoundingClientRect()
    addMarker(tOf(e.clientX - r.left))
    setSel(null)
  }

  const onWheel = (e: React.WheelEvent) => {
    if (!buffer) return
    e.preventDefault()
    const x = localX(e)
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const dt = ((e.deltaX || e.deltaY) / size.w) * span
      const start = Math.max(0, Math.min(dur - span, view.start + dt))
      setView({ start, end: start + span })
      return
    }
    const factor = Math.exp(e.deltaY * 0.0015)
    const t = tOf(x)
    let len = Math.max(0.01, Math.min(dur, span * factor))
    let start = t - ((t - view.start) / span) * len
    start = Math.max(0, Math.min(dur - len, start))
    len = Math.min(len, dur - start)
    setView({ start, end: start + len })
  }

  // la molette doit pouvoir empêcher le défilement de la page
  useEffect(() => {
    const el = playRef.current
    if (!el) return
    const stop = (e: WheelEvent) => e.preventDefault()
    el.addEventListener('wheel', stop, { passive: false })
    return () => el.removeEventListener('wheel', stop)
  }, [])

  return (
    <div className="sp-wave" ref={wrapRef}>
      <canvas ref={baseRef} style={{ width: size.w, height: size.h }} />
      <canvas
        ref={playRef}
        style={{ width: size.w, height: size.h }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onDoubleClick={onDouble}
        onWheel={onWheel}
        aria-label="Forme d'onde"
      />
    </div>
  )
}
