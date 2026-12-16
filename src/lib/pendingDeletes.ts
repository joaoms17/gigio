/* Músicas "apagadas" à espera do fim do aviso com "Anular": somem já das
   listas (Repertório, concerto, projeto) e só se apagam no servidor quando o
   aviso sai sem ter sido anulado. */
import { useSyncExternalStore } from 'react'

let hidden = new Set<string>()
const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())

export function hideSongs(ids: readonly string[]) {
  hidden = new Set([...hidden, ...ids]); emit()
}
export function unhideSongs(ids: readonly string[]) {
  const next = new Set(hidden)
  ids.forEach(id => next.delete(id))
  hidden = next; emit()
}
export function useHiddenSongs(): ReadonlySet<string> {
  return useSyncExternalStore(
    f => { subs.add(f); return () => { subs.delete(f) } },
    () => hidden,
    () => hidden,
  )
}
/** Para quem carrega listas fora do React (filtrar ao carregar) */
export function isSongHidden(id: string | null | undefined): boolean {
  return !!id && hidden.has(id)
}
