/* ═══════════════════════════════════════════════════════════════
   Linhas da revisão: criação a partir do parser ou de músicas do
   repertório, estado visível, contagens. PURO.
═══════════════════════════════════════════════════════════════ */
import type { SetlistTextEntry } from './parse'
import type { LyricsSong } from './lyricsPages'
import { AUTO_PICK_SCORE, CONFIDENT_SCORE, libraryMatchForResult, type RankedResult, type SongQuery } from './match'
import { normalizeTitle } from './text'
import type { ImportCounts, ImportRow, LibrarySong, RowChoice, RowStatus, SetlistSongExtra } from './types'

let seq = 0
/** Id único de linha (estável durante a sessão). */
export function newRowId(): string {
  seq += 1
  return `r${Date.now().toString(36)}${seq.toString(36)}`
}

const idleSearch = () => ({ state: 'idle' as const, query: '', results: [] })

/** Entradas do parser → linhas (medleys viram linhas consecutivas com o mesmo `medleyId`). */
export function entriesToRows(entries: readonly SetlistTextEntry[]): ImportRow[] {
  const rows: ImportRow[] = []
  for (const e of entries) {
    const medleyId = e.songs.length > 1 ? newRowId() : undefined
    for (const s of e.songs) {
      const row: ImportRow = {
        id: newRowId(),
        raw: e.raw,
        title: s.title,
        artist: s.artist ?? '',
        choice: null,
        search: idleSearch(),
        order: e.order,
      }
      if (s.swapped) row.swapped = s.swapped
      if (s.text && normalizeTitle(s.text) !== normalizeTitle(s.title)) row.text = s.text
      if (s.key) row.key = s.key
      if (s.durationSec) row.durationSec = s.durationSec
      if (e.section) row.section = e.section
      if (e.moment) row.note = e.moment
      if (e.repeat) row.repeat = true
      if (medleyId) row.medleyId = medleyId
      rows.push(row)
    }
  }
  return rows
}

/** Músicas lidas de um PDF de letras → linhas (com a letra; não procuram online). */
export function lyricsToRows(songs: readonly LyricsSong[]): ImportRow[] {
  return songs.map((s, i) => ({
    id: newRowId(),
    raw: s.title,
    title: s.title,
    artist: s.artist,
    choice: null,
    search: idleSearch(),
    order: i,
    lyrics: s.lyrics,
    pages: s.pages,
  }))
}

/** Junta a linha `id` (letra) à anterior: a letra continua; a linha sai. */
export function mergeIntoPrevious(rows: readonly ImportRow[], id: string): ImportRow[] {
  const i = rows.findIndex(r => r.id === id)
  if (i <= 0) return rows.slice()
  const prev = rows[i - 1]
  const row = rows[i]
  // A 1.ª linha da página juntada era lida como título: volta a ser verso
  const head = [row.title, row.artist].filter(Boolean).join(' – ')
  const parts = [prev.lyrics ?? '', [head, row.lyrics ?? ''].filter(Boolean).join('\n')].filter(s => s.trim())
  const merged: ImportRow = {
    ...prev,
    lyrics: parts.join('\n\n'),
    pages: [...(prev.pages ?? []), ...(row.pages ?? [])].filter((p, k, a) => a.indexOf(p) === k),
    songId: undefined,
  }
  return [...rows.slice(0, i - 1), merged, ...rows.slice(i + 1)]
}

/** Músicas escolhidas do repertório / copiadas de um concerto → linhas já resolvidas. */
export function songsToRows(items: readonly { song: LibrarySong; extra?: SetlistSongExtra; sourceExtra?: SetlistSongExtra }[]): ImportRow[] {
  return items.map(({ song, extra, sourceExtra }) => {
    const row: ImportRow = {
      id: newRowId(),
      raw: song.title,
      title: song.title,
      artist: song.artist ?? '',
      choice: { kind: 'library', song, auto: false },
      search: idleSearch(),
    }
    if (extra) row.extra = extra
    if (sourceExtra ?? extra) row.sourceExtra = sourceExtra ?? extra
    return row
  })
}

/** O que procurar para esta linha. */
export function rowQuery(row: ImportRow): SongQuery {
  const q: SongQuery = { title: row.title }
  if (row.artist) q.artist = row.artist
  if (row.swapped) q.swapped = row.swapped
  if (row.text) q.text = row.text
  return q
}

/** Escolha automática a partir dos resultados ordenados (ou null se nenhum convence). */
export function autoOnlineChoice(results: readonly RankedResult[]): RowChoice | null {
  const best = results[0]
  if (!best || best.score < AUTO_PICK_SCORE) return null
  return { kind: 'online', result: best.result, score: best.score, auto: true }
}

/**
 * Uma escolha AUTOMÁTICA online que aponta para uma música que já está no repertório passa a
 * ser essa música do repertório (a da banda, com a letra/tom dela — não uma cópia nova).
 * "A confirmar" quando a correspondência é aproximada ou o resultado online era incerto.
 * Escolhas manuais ficam como estão.
 */
export function preferLibrary(choice: RowChoice | null, library: readonly LibrarySong[]): RowChoice | null {
  if (choice?.kind !== 'online' || !choice.auto) return choice
  const m = libraryMatchForResult(choice.result, library)
  if (!m) return choice
  return m.loose || choice.score < CONFIDENT_SCORE
    ? { kind: 'library', song: m.song, auto: true, loose: true }
    : { kind: 'library', song: m.song, auto: true }
}

/** Escolha automática a partir dos resultados, preferindo o repertório (ver `preferLibrary`). */
export function autoChoiceFor(results: readonly RankedResult[], library: readonly LibrarySong[]): RowChoice | null {
  return preferLibrary(autoOnlineChoice(results), library)
}

/**
 * Chave da música NOVA que a linha pede: a mesma música duas vezes na lista (reprise no
 * encore) é criada uma só vez. Online = o mesmo resultado; sem letra = o mesmo título+artista.
 * null = linha do repertório (não cria nada).
 */
export function newSongKey(row: ImportRow): string | null {
  const c = row.choice
  if (c?.kind === 'library') return null
  // Letra lida do documento: cada linha é a sua música (duas páginas com o mesmo título podem ter letras diferentes)
  if (row.lyrics?.trim() && c?.kind !== 'online') return `row:${row.id}`
  if (c?.kind === 'online') return `online:${c.result.source}:${c.result.external_id}`
  const title = normalizeTitle(row.title)
  return title ? `empty:${title}::${normalizeTitle(row.artist)}` : `row:${row.id}`
}

/**
 * `songId` de uma gravação anterior que ainda vale: só no MESMO projeto (mudar o PARA depois
 * de uma falha não arrasta para o concerto músicas criadas noutra banda).
 */
export function reusableSongId(row: ImportRow, projectId: string | null): string | null {
  return row.songId && row.songProject === (projectId ?? null) ? row.songId : null
}

/**
 * Estado visível: BIBLIOTECA / NOVA · LETRA / A PROCURAR / NOVA · SEM LETRA / SEM LIGAÇÃO.
 * Enquanto o repertório carrega, uma linha ainda sem escolha está "a procurar" (não
 * "sem letra": pode estar no repertório).
 */
export function rowStatus(row: ImportRow, libraryLoading = false): RowStatus {
  const c = row.choice
  if (c?.kind === 'library') return 'library'
  if (c?.kind === 'online') return 'online'
  // Letra do PDF: nova com letra (não depende da pesquisa)
  if (row.lyrics?.trim()) return libraryLoading && !c ? 'searching' : 'online'
  if (c?.kind === 'empty') return 'empty'
  if (libraryLoading) return 'searching'
  switch (row.search.state) {
    case 'queued':
    case 'searching':
      return 'searching'
    case 'offline':
      return 'offline'
    default:
      return 'empty'
  }
}

/** Rótulos (pt-PT) dos estados, como aparecem nos chips da revisão. */
export const ROW_STATUS_LABEL: Record<RowStatus, string> = {
  library: 'Biblioteca',
  online: 'Nova, com letra',
  searching: 'A procurar…',
  empty: 'Nova, sem letra',
  offline: 'Sem ligação',
}

/** Escolha automática a confirmar: online com confiança baixa, ou repertório aproximado. */
export function isUncertain(row: ImportRow): boolean {
  const c = row.choice
  if (c?.kind === 'online') return c.auto && c.score < CONFIDENT_SCORE
  if (c?.kind === 'library') return c.auto && !!c.loose
  return false
}

export function countRows(rows: readonly ImportRow[], libraryLoading = false): ImportCounts {
  const c: ImportCounts = { total: rows.length, library: 0, online: 0, empty: 0, searching: 0, offline: 0, uncertain: 0, repeat: 0 }
  for (const r of rows) {
    c[rowStatus(r, libraryLoading)]++
    if (isUncertain(r)) c.uncertain++
    if (r.repeat) c.repeat++
  }
  return c
}

/**
 * Campos de `setlist_songs` para a linha: os do concerto copiado; senão, o tom lido na
 * lista quando difere do tom da música do repertório (músicas novas levam o tom na própria
 * música) e o momento do evento ("Entrada da noiva") como nota.
 */
export function setlistFieldsFor(row: ImportRow): SetlistSongExtra {
  if (row.extra) {
    const out = { ...row.extra }
    if (row.note && !out.notes) out.notes = row.note
    return out
  }
  const out: SetlistSongExtra = {}
  if (row.key && row.choice?.kind === 'library') {
    const own = row.choice.song.performance_key ?? row.choice.song.original_key ?? ''
    if (normalizeTitle(own) !== normalizeTitle(row.key)) out.performance_key = row.key
  }
  if (row.note) out.notes = row.note
  return out
}

/** Linhas consecutivas com o mesmo medleyId: devolve a posição no grupo (ou null). */
export function medleyPosition(rows: readonly ImportRow[], index: number): { index: number; size: number } | null {
  const id = rows[index]?.medleyId
  if (!id) return null
  let start = index
  while (start > 0 && rows[start - 1].medleyId === id) start--
  let end = index
  while (end < rows.length - 1 && rows[end + 1].medleyId === id) end++
  if (end === start) return null
  return { index: index - start, size: end - start + 1 }
}

/** Onde inserir uma linha com `order` (linha ignorada reposta): antes da 1.ª com order maior. */
export function insertIndexFor(rows: readonly ImportRow[], order: number): number {
  const i = rows.findIndex(r => r.order !== undefined && r.order > order)
  return i < 0 ? rows.length : i
}

/** Marca de novo as repetidas (depois de editar/remover/repor). */
export function markRepeats(rows: readonly ImportRow[]): ImportRow[] {
  const seen = new Set<string>()
  return rows.map(r => {
    const k = r.choice?.kind === 'library' ? `id:${r.choice.song.id}` : `t:${normalizeTitle(r.title)}`
    const repeat = seen.has(k)
    seen.add(k)
    return !!r.repeat === repeat ? r : { ...r, repeat: repeat || undefined }
  })
}
