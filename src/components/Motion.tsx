/* Componentes de micro-interação (ver src/lib/motion.ts e docs/UX-RULES.md) */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { reducedMotion } from '../lib/motion'

/* ── Números que contam ─────────────────────────────────────────── */

/** Mostra `value`; quando muda, conta do valor anterior até ao novo (~450ms) */
export function CountUp({ value, format, className }: { value: number; format?: (n: number) => string; className?: string }) {
  const [shown, setShown] = useState(value)
  const fromRef = useRef(value)
  const rafRef = useRef(0)
  useEffect(() => {
    const from = fromRef.current
    if (from === value || reducedMotion()) { fromRef.current = value; setShown(value); return }
    cancelAnimationFrame(rafRef.current)
    const start = performance.now()
    const dur = Math.min(500, 240 + Math.abs(value - from) * 10)
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / dur)
      const e = 1 - Math.pow(1 - k, 3)
      const n = Math.round(from + (value - from) * e)
      fromRef.current = n
      setShown(n)
      if (k < 1) rafRef.current = requestAnimationFrame(step)
    }
    rafRef.current = requestAnimationFrame(step)
    return () => cancelAnimationFrame(rafRef.current)
  }, [value])
  return <span className={`count-up ${className ?? ''}`}>{format ? format(shown) : shown}</span>
}

/* ── Ícone que se transforma no seguinte ───────────────────────── */

/**
 * Troca de ícone com crossfade + blur (nunca instantânea). `swapKey` muda
 * quando o ícone muda; o anterior sai a desfocar enquanto o novo entra.
 */
export function IconSwap({ swapKey, children, className }: { swapKey: string; children: ReactNode; className?: string }) {
  // O ícone anterior fica numa camada a sair enquanto o novo entra
  const last = useRef<{ key: string; node: ReactNode }>({ key: swapKey, node: children })
  const [outgoing, setOutgoing] = useState<{ id: number; node: ReactNode }[]>([])
  const [inKey, setInKey] = useState<string | null>(null)
  useEffect(() => {
    const prev = last.current
    if (prev.key === swapKey || reducedMotion()) return
    const id = performance.now()
    setOutgoing(o => [...o, { id, node: prev.node }])
    setInKey(swapKey)
    setTimeout(() => setOutgoing(o => o.filter(x => x.id !== id)), 320)
  }, [swapKey])
  useEffect(() => { last.current = { key: swapKey, node: children } })
  return (
    <span className={`icon-swap ${className ?? ''}`}>
      {outgoing.map(o => (
        <span key={`out-${o.id}`} className="icon-swap__layer icon-swap__out" aria-hidden="true">{o.node}</span>
      ))}
      <span key={swapKey} className={`icon-swap__layer ${inKey === swapKey ? 'icon-swap__in' : ''}`}>{children}</span>
    </span>
  )
}

