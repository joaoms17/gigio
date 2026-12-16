/* ═══════════════════════════════════════════════════════════════
   Micro-interações partilhadas (docs/UX-RULES.md)
   - useSlidingIndicator: o indicador das tabs desliza para a nova tab
     (posição + largura animadas juntas, com transições CSS: interrompíveis)
   - CountUp: números que contam até ao novo valor (tabular-nums)
   - IconSwap: um ícone transforma-se no seguinte (crossfade com blur)
   - pulseOnce: pequeno pulso de confirmação
   - useFlipList: cada linha anima até à nova posição ao ordenar/filtrar
   - useRubberBand: efeito elástico ao passar do limite (roda do rato;
     no iPad/iPhone o próprio Safari já o faz ao toque)
   Tudo respeita "reduzir movimento" do sistema.
═══════════════════════════════════════════════════════════════ */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export const reducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

/* ── Indicador que desliza ─────────────────────────────────────── */

const ACTIVE_SEL = '[aria-selected="true"], [aria-pressed="true"], [aria-current="page"], [data-active="true"]'

/**
 * Põe no contentor um indicador (pill ou linha) por baixo do item ativo e
 * fá-lo deslizar quando o ativo muda. O ativo é o filho com aria-selected /
 * aria-pressed / aria-current / data-active. `variant`: 'pill' (fundo) ou
 * 'line' (traço por baixo). O contentor fica position: relative.
 */
export function useSlidingIndicator<T extends HTMLElement>(
  variant: 'pill' | 'line' | 'soft' = 'pill',
  selector: string = ACTIVE_SEL,
) {
  const [el, setEl] = useState<T | null>(null)
  useEffect(() => {
    if (!el) return
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
    el.setAttribute('data-slide-host', variant)
    const ind = document.createElement('span')
    ind.setAttribute('data-slide-ind', '')
    ind.setAttribute('aria-hidden', 'true')
    ind.className = `slide-ind slide-ind--${variant}`
    el.insertBefore(ind, el.firstChild)
    let ready = false
    const update = () => {
      const active = [...el.querySelectorAll<HTMLElement>(selector)].find(a => a !== ind && el.contains(a))
      if (!active || active.offsetParent === null) { ind.style.opacity = '0'; return }
      const hr = el.getBoundingClientRect()
      const ar = active.getBoundingClientRect()
      const x = ar.left - hr.left + el.scrollLeft - el.clientLeft
      const y = ar.top - hr.top + el.scrollTop - el.clientTop
      ind.style.opacity = '1'
      ind.style.width = `${ar.width}px`
      ind.style.height = variant === 'line' ? '' : `${ar.height}px`
      ind.style.transform = variant === 'line'
        ? `translate3d(${x}px, ${y + ar.height - 2}px, 0)`
        : `translate3d(${x}px, ${y}px, 0)`
      if (!ready) {
        // 1.ª posição sem animação; daí em diante desliza
        requestAnimationFrame(() => { ready = true; ind.classList.add('slide-ind--ready') })
      }
    }
    update()
    const mo = new MutationObserver(update)
    mo.observe(el, { attributes: true, subtree: true, attributeFilter: ['aria-selected', 'aria-pressed', 'aria-current', 'data-active', 'class'] })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    window.addEventListener('resize', update)
    return () => {
      mo.disconnect(); ro?.disconnect()
      window.removeEventListener('resize', update)
      ind.remove()
      el.removeAttribute('data-slide-host')
    }
  }, [el, variant, selector])
  return setEl
}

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
    const dur = Math.min(700, 280 + Math.abs(value - from) * 12)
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

/* ── Pulso de confirmação ──────────────────────────────────────── */

export function pulseOnce(el: Element | null | undefined) {
  if (!el || reducedMotion()) return
  el.classList.remove('pulse-confirm')
  // força o reinício da animação
  void (el as HTMLElement).offsetWidth
  el.classList.add('pulse-confirm')
  el.addEventListener('animationend', () => el.classList.remove('pulse-confirm'), { once: true })
}

/* ── Linhas que deslizam para a nova posição (FLIP) ─────────────── */

/**
 * Filhos com `data-flip-key` animam da posição antiga para a nova sempre que
 * `deps` mudam (ordenar, filtrar, mover). Lê a posição ATUAL (com a animação
 * em curso), por isso um segundo toque a meio continua daí — interrompível.
 * Linhas novas entram a revelar-se; as que saem não ficam (a lista manda).
 */
export function useFlipList<T extends HTMLElement>(deps: readonly unknown[]) {
  const ref = useRef<T | null>(null)
  const rects = useRef(new Map<string, DOMRect>())
  const snapshot = useCallback(() => {
    const root = ref.current
    if (!root) return
    const m = new Map<string, DOMRect>()
    root.querySelectorAll<HTMLElement>('[data-flip-key]').forEach(n => m.set(n.dataset.flipKey!, n.getBoundingClientRect()))
    rects.current = m
  }, [])
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const prev = rects.current
    if (prev.size && !reducedMotion()) {
      root.querySelectorAll<HTMLElement>('[data-flip-key]').forEach(n => {
        const old = prev.get(n.dataset.flipKey!)
        const now = n.getBoundingClientRect()
        if (!old) return
        const dx = old.left - now.left
        const dy = old.top - now.top
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
        n.getAnimations?.().forEach(a => a.cancel())
        n.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
          { duration: 320, easing: EASE },
        )
      })
    }
    snapshot()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  // Guarda as posições antes de a próxima mudança chegar (scroll, resize)
  useEffect(() => {
    const on = () => snapshot()
    window.addEventListener('scroll', on, true)
    window.addEventListener('resize', on)
    return () => { window.removeEventListener('scroll', on, true); window.removeEventListener('resize', on) }
  }, [snapshot])
  return ref
}

/* ── Elástico ao passar do limite (roda do rato) ───────────────── */

/**
 * No fim (ou início) de um contentor com scroll, a roda do rato estica o
 * conteúdo um pouco com resistência e ele volta com mola ao largar. O toque
 * no iPad/iPhone já tem o elástico do sistema — aqui só a roda/trackpad.
 */
export function useRubberBand<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null)
  useEffect(() => {
    if (!el || reducedMotion()) return
    let offset = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    let settle: ReturnType<typeof setTimeout> | null = null
    // Os filhos diretos deslocam-se juntos (CSS: [data-rb] > *), só enquanto
    // há elástico — fora disso não fica transform nenhum nas linhas
    const apply = (spring: boolean) => {
      if (settle) { clearTimeout(settle); settle = null }
      el.setAttribute('data-rb', spring ? 'spring' : 'live')
      el.style.setProperty('--rb', `${offset}px`)
      if (spring && !offset) settle = setTimeout(() => el.removeAttribute('data-rb'), 440)
    }
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      const atTop = el.scrollTop <= 0
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      const pull = (e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)
      if (!pull) { if (offset) { offset = 0; apply(true) } return }
      // resistência: cada vez custa mais esticar (máx. ~56px)
      const next = offset - e.deltaY * 0.25 * (1 - Math.min(1, Math.abs(offset) / 56))
      offset = Math.max(-56, Math.min(56, next))
      apply(false)
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { offset = 0; apply(true) }, 90)
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      el.removeEventListener('wheel', onWheel)
      if (timer) clearTimeout(timer)
      if (settle) clearTimeout(settle)
      el.removeAttribute('data-rb'); el.style.removeProperty('--rb')
    }
  }, [el])
  return setEl
}

/* ── Passos: avançar entra pela direita, voltar pela esquerda ──── */

/** Classe de entrada do passo atual (vazia no 1.º render) */
export function useStepClass(index: number): string {
  const last = useRef(index)
  const cls = useRef('')
  if (last.current !== index) {
    // decidido no render: o passo novo já monta com a classe certa
    cls.current = index > last.current ? 'step-fwd' : 'step-back'
    last.current = index
  }
  return cls.current
}
