import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import styles from './Toast.module.css'

type ToastType = 'success' | 'error'

interface ToastAction { label: string; onClick: () => void }

interface ToastOpts {
  type?: ToastType
  /** Botão no aviso (ex.: "Anular" depois de apagar) */
  action?: ToastAction
  /** Corre quando o aviso sai sem o botão ter sido tocado */
  onExpire?: () => void
}

interface ToastItem extends ToastOpts {
  id: number
  message: string
}

type ToastFn = (message: string, opts?: ToastOpts) => void

const ToastContext = createContext<ToastFn>(() => {})

export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const nextId = useRef(1)
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())

  const expires = useRef<Map<number, () => void>>(new Map())

  /** Tira o aviso; `acted` = o botão foi tocado (não corre o onExpire) */
  const dismiss = useCallback((id: number, acted = false) => {
    const timer = timers.current.get(id)
    if (timer) { clearTimeout(timer); timers.current.delete(id) }
    const onExpire = expires.current.get(id)
    expires.current.delete(id)
    if (!acted) onExpire?.()
    setToasts(prev => prev.filter(t => t.id !== id))
  }, [])

  const toast = useCallback<ToastFn>((message, opts) => {
    const id = nextId.current++
    setToasts(prev => [...prev, { id, message, ...opts }])
    if (opts?.onExpire) expires.current.set(id, opts.onExpire)
    // Erros e avisos com "Anular" ficam mais tempo no ecrã
    const ttl = opts?.type === 'error' ? 6000 : opts?.action ? 6000 : 4000
    timers.current.set(id, setTimeout(() => dismiss(id), ttl))
  }, [dismiss])

  // Clear pending timers if the provider ever unmounts
  useEffect(() => {
    const map = timers.current
    const ex = expires.current
    // Ao sair, o que estava à espera de "Anular" fica feito
    return () => { map.forEach(t => clearTimeout(t)); map.clear(); ex.forEach(f => f()); ex.clear() }
  }, [])

  return (
    <ToastContext.Provider value={toast}>
      {children}
      {toasts.length > 0 && (
        <div className={styles.stack}>
          {toasts.map(t => (
            <div
              key={t.id}
              className={`${styles.toast} ${t.type === 'error' ? styles.error : ''} ${t.type === 'success' ? styles.success : ''}`}
              role={t.type === 'error' ? 'alert' : 'status'}
              onClick={() => dismiss(t.id)}
            >
              {t.type && (
                <span className={`${styles.tag} ${t.type === 'success' ? 'pulse-confirm' : ''}`} aria-hidden="true">
                  {t.type === 'error' ? 'Erro' : 'OK'}
                </span>
              )}
              <span className={styles.message}>{t.message}</span>
              {t.action && (
                <button
                  type="button"
                  className={styles.action}
                  onClick={e => { e.stopPropagation(); t.action!.onClick(); dismiss(t.id, true) }}
                >
                  {t.action.label}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  )
}
