import type { SearchResult, LyricLine } from '../types'

const BASE = 'https://lrclib.net/api'

const fromSearch = new Map<string, { synced: string | null; plain: string }>()

export async function searchLrclib(query: string, artist?: string): Promise<SearchResult[]> {
  // Busca estruturada (mais precisa) quando há artista; senão busca livre.
  const url = artist?.trim()
    ? `${BASE}/search?track_name=${encodeURIComponent(query)}&artist_name=${encodeURIComponent(artist)}`
    : `${BASE}/search?q=${encodeURIComponent(query)}`
  const res = await fetch(url)
  if (!res.ok) return []
  const data = await res.json()
  // A pesquisa já traz a letra e a sincronização: guardam-se para o
  // getLrclibLyrics não depender de um 2.º pedido (que às vezes vinha
  // sem sync, ou da cache antiga do service worker)
  for (const item of data.slice(0, 12)) {
    if (item?.id != null) fromSearch.set(String(item.id), { synced: item.syncedLyrics ?? null, plain: item.plainLyrics ?? '' })
  }
  return data.slice(0, 12).map((item: any) => ({
    title: item.trackName,
    artist: item.artistName,
    source: 'lrclib' as const,
    has_sync: !!item.syncedLyrics,
    duration_sec: item.duration,
    external_id: String(item.id),
  }))
}

export async function getLrclibLyrics(id: string): Promise<{ lyrics: string; lines: LyricLine[] | null }> {
  const cached = fromSearch.get(id)
  let synced = cached?.synced ?? null
  let plain = cached?.plain ?? ''
  if (!synced || !parseLrc(synced).length) {
    const res = await fetch(`${BASE}/get/${id}`)
    if (!res.ok) {
      if (!cached) throw new Error('Not found')
    } else {
      const data = await res.json()
      synced = data.syncedLyrics ?? synced
      plain = data.plainLyrics ?? plain
    }
  }
  const lines = synced ? parseLrc(synced) : []
  return { lyrics: plain, lines: lines.length ? lines : null }
}

/**
 * LRC → linhas. Aceita [mm:ss], [mm:ss.xx], [mm:ss:xx], vários tempos na
 * mesma linha ([00:12.00][01:30.50]texto) e quebras \r\n.
 */
export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = []
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)]
    if (!stamps.length) continue
    const text = raw.replace(/\[[^\]]*\]/g, '').trim()
    for (const m of stamps) {
      const frac = m[3] ? parseInt(m[3], 10) / Math.pow(10, m[3].length) : 0
      const time_ms = Math.round((parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + frac) * 1000)
      lines.push({ time_ms, text })
    }
  }
  return lines.sort((a, b) => a.time_ms - b.time_ms)
}
