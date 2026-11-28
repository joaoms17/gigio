import { CONFIRM_NEW_SONGS, MAX_NEW_SONGS } from './useSetlistImport'

type Confirm = (o: { title: string; message: string; confirmLabel?: string; danger?: boolean }) => Promise<boolean>

/**
 * Muitas músicas NOVAS de uma vez quase sempre é uma letra lida como lista
 * (uma "música" por linha). Acima de CONFIRM_NEW_SONGS pede confirmação; acima
 * de MAX_NEW_SONGS o próprio commit recusa.
 */
export async function confirmManyNewSongs(confirm: Confirm, newSongs: number): Promise<boolean> {
  if (newSongs <= CONFIRM_NEW_SONGS) return true
  if (newSongs > MAX_NEW_SONGS) return true // o commit recusa com a explicação
  return confirm({
    title: `Criar ${newSongs} músicas novas?`,
    message: `Vão entrar ${newSongs} músicas novas no repertório. Se o ficheiro tinha letras, isto está a ler cada linha como uma música — volta atrás e escolhe "Cada página é uma música".`,
    confirmLabel: `Criar ${newSongs}`,
    danger: true,
  })
}
