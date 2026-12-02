#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   Testes da formatação da letra (cor do texto / marcador)
   src/lib/lyricsFormat.ts — node scripts/test-lyrics-format.mjs [-v]
═══════════════════════════════════════════════════════════════ */
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const esbuild = require(join(root, 'node_modules/esbuild'))
const out = mkdtempSync(join(tmpdir(), 'lyrics-format-'))
process.on('exit', () => rmSync(out, { recursive: true, force: true }))
const build = (name) => {
  const { code } = esbuild.transformSync(readFileSync(join(root, `src/lib/${name}.ts`), 'utf8'), { loader: 'ts', format: 'esm', target: 'es2022' })
  writeFileSync(join(out, `${name}.mjs`), code.replace(/(["'])\.\/lyricsFormat\1/g, "'./lyricsFormat.mjs'"))
}
build('lyricsFormat'); build('lyricsTiming')
const F = await import(pathToFileURL(join(out, 'lyricsFormat.mjs')).href)
const T = await import(pathToFileURL(join(out, 'lyricsTiming.mjs')).href)
const { parseLyricsFormat: parse, serializeLyricsFormat: ser, stripLyricsFormat: strip, normalizeLyricsFormat: norm,
  applyFormat, clearFormat, editFormattedText: edit, formatLines, formatAt, hasLyricsFormat, applyUnderline, underlinedAt } = F

let pass = 0, fail = 0
const failures = []
const verbose = process.argv.includes('-v')
function eq(a, e, label) {
  const A = JSON.stringify(a), E = JSON.stringify(e)
  if (A === E) { pass++; if (verbose) console.log(`✓ ${label}`); return }
  fail++; failures.push(`✗ ${label}\n    esperado: ${E}\n    obtido:   ${A}`)
}
function test(name, fn) { try { fn() } catch (e) { fail++; failures.push(`✗ ${name} — exceção: ${e?.stack ?? e}`) } }

const PLAIN = '[Verso 1]\nAcordo cedo e o café arrefeceu\nA rua inteira a dormir\n\n[Refrão]\nLevo o casaco azul'

test('sem marcação', () => {
  eq(strip(PLAIN), PLAIN, 'letra antiga fica igual')
  eq(hasLyricsFormat(PLAIN), false, 'sem marcação detetada')
  eq(ser(parse(PLAIN)), PLAIN, 'ida e volta sem mudanças')
  eq(strip(null), '', 'null → vazio')
  eq(strip('chaves {x} e {c:roxo}nada{/c}'), 'chaves {x} e {c:roxo}nada', 'etiquetas desconhecidas ficam; fecho solto cai')
})

test('parse / strip', () => {
  const raw = 'Acordo {c:pink}cedo{/c} e o {h:yellow}café{/h}'
  eq(strip(raw), 'Acordo cedo e o café', 'strip')
  const d = parse(raw)
  eq(d.color.slice(7, 11), ['pink', 'pink', 'pink', 'pink'], 'cor nos caracteres')
  eq(d.hl[17], 'yellow', 'marcador nos caracteres')
  eq(ser(d), raw, 'ida e volta')
  eq(strip('{c:red}linha um\nlinha dois'), 'linha um\nlinha dois', 'abertura sem fecho')
  eq(parse('{c:red}linha um\nlinha dois').color[12], null, 'abertura sem fecho acaba na linha')
  eq(norm('{c:red}a{c:blue}b{/c}c{/c}'), '{c:red}a{/c}{c:blue}b{/c}{c:red}c{/c}', 'aninhado normalizado')
  eq(norm('{c:red}{/c}x{h:green}{/h}'), 'x', 'etiquetas vazias saem')
  eq(norm('{c:red}a\nb{/c}'), '{c:red}a{/c}\nb', 'nunca atravessa linhas')
})

test('aplicar / limpar', () => {
  let d = parse('Acordo cedo e o café\nA rua inteira')
  d = applyFormat(d, 7, 11, 'c', 'pink')
  d = applyFormat(d, 9, 20, 'h', 'yellow')
  eq(ser(d), 'Acordo {c:pink}ce{h:yellow}do{/c} e o café{/h}\nA rua inteira', 'sobreposição')
  eq(strip(ser(d)), 'Acordo cedo e o café\nA rua inteira', 'strip após aplicar')
  eq(formatAt(d, 7, 11, 'c'), 'pink', 'formatAt uniforme')
  eq(formatAt(d, 5, 11, 'c'), null, 'formatAt misto')
  const multi = applyFormat(parse('um\ndois'), 0, 7, 'c', 'blue')
  eq(ser(multi), '{c:blue}um{/c}\n{c:blue}dois{/c}', 'seleção em várias linhas: uma etiqueta por linha')
  eq(ser(clearFormat(d, 0, 30)), 'Acordo cedo e o café\nA rua inteira', 'limpar tudo')
  eq(ser(clearFormat(d, 9, 11)), 'Acordo {c:pink}ce{/c}do{h:yellow} e o café{/h}\nA rua inteira', 'limpar parte')
})

test('editar texto', () => {
  let d = parse('Acordo {c:pink}cedo{/c} já')
  d = edit(d, 'Acordo cedinho já')
  eq(ser(d), 'Acordo {c:pink}cedinho{/c} já', 'escrever dentro mantém a cor')
  d = edit(d, 'Acordo cedinho!! já')
  eq(ser(d), 'Acordo {c:pink}cedinho!!{/c} já', 'escrever no fim continua a cor')
  d = edit(d, 'Novo: Acordo cedinho!! já')
  eq(ser(d), 'Novo: Acordo {c:pink}cedinho!!{/c} já', 'escrever antes não herda')
  d = edit(d, 'Novo: Acordo ced\ninho!! já')
  eq(ser(d), 'Novo: Acordo {c:pink}ced{/c}\n{c:pink}inho!!{/c} já', 'Enter parte a cor nas duas linhas')
  d = edit(d, 'Novo: Acordo cedinho!! já')
  eq(ser(d), 'Novo: Acordo {c:pink}cedinho!!{/c} já', 'apagar a quebra junta')
  d = edit(d, 'Novo: Acordo já')
  eq(ser(d), 'Novo: Acordo já', 'apagar a palavra colorida')
})

test('linhas para desenhar', () => {
  const raw = '[Refrão]\nLevo o {c:blue}casaco{/c}\n\n{h:green}fim{/h}'
  const L = formatLines(raw)
  eq(L.length, strip(raw).split('\n').length, 'mesmo nº de linhas que o texto limpo')
  eq(L.map(segs => segs.map(s => s.text).join('')), strip(raw).split('\n'), 'texto por linha = linhas limpas')
  eq(L[1][1], { text: 'casaco', color: 'blue', hl: null }, 'pedaço colorido')
})

test('palco: a sync compara com o texto limpo', () => {
  const raw = '{c:pink}Acordo cedo{/c}\nA rua {h:yellow}inteira{/h}'
  const lines = T.parseStageLines(raw)
  eq(lines.filter(l => l.kind === 'lyric').map(l => l.text), ['Acordo cedo', 'A rua inteira'], 'linhas de palco limpas')
  const sync = [{ text: 'Acordo cedo', time_ms: 1000 }, { text: 'A rua inteira', time_ms: 2000 }]
  eq(T.resolveStageTiming(lines, sync).mode, 'match', 'sync casa')
})

test('sublinhado', () => {
  const raw = 'Levo o {u}casaco{/u} e {c:red}{u}fim{/u}{/c}'
  eq(strip(raw), 'Levo o casaco e fim', 'texto limpo sem {u}')
  eq(ser(parse(ser(parse(raw)))), 'Levo o {u}casaco{/u} e {u}{c:red}fim{/c}{/u}', 'ida e volta (forma canónica)')
  let d = parse('Acordo cedo\nA rua')
  d = applyUnderline(d, 7, 16, true)
  eq(ser(d), 'Acordo {u}cedo{/u}\n{u}A ru{/u}a', 'sublinhado não atravessa a linha')
  eq(underlinedAt(d, 7, 11), true, 'seleção sublinhada')
  d = applyFormat(d, 0, 6, 'c', 'blue')
  eq(ser(d), '{c:blue}Acordo{/c} {u}cedo{/u}\n{u}A ru{/u}a', 'pintar texto já escrito')
  d = edit(d, 'Acordo cedinho\nA rua')
  eq(ser(d), '{c:blue}Acordo{/c} {u}cedinho{/u}\n{u}A ru{/u}a', 'escrever dentro continua o sublinhado')
  eq(ser(clearFormat(d, 0, d.text.length)), 'Acordo cedinho\nA rua', 'limpar tira tudo')
  eq(formatLines('{u}a{/u}')[0][0], { text: 'a', color: null, hl: null, u: true }, 'pedaço sublinhado')
})

for (const f of failures) console.log(f)
console.log(`\n${pass} ok · ${fail} falharam`)
process.exit(fail ? 1 : 0)
