#!/usr/bin/env node
/**
 * E2E da cor do texto / marcador no modo Editar (build de mock, Chromium):
 * seleciona uma palavra, aplica texto rosa + marcador amarelo, confere a
 * marcação gravada e que o palco do concerto a desenha.
 *   VITE_SUPABASE_URL=https://mockproj.supabase.co VITE_SUPABASE_ANON_KEY=mockanon npx vite build --outDir <dist>
 *   node scripts/test-lyrics-color-e2e.mjs <dist> [pasta-capturas]
 */
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { USER, SESSION, TABLES, restResponse, staticServer } from './visual-shots.mjs'

const DIST = path.resolve(process.argv[2] ?? 'dist')
const OUT = path.resolve(process.argv[3] ?? 'shots/lyrics-color')
const PORT = 4211
const BASE = `http://localhost:${PORT}`
let pass = 0, fail = 0
const ok = (c, l, info) => { if (c) { pass++; console.log(`  ok ${l}`) } else { fail++; console.log(`  FALHOU ${l}`, info ?? '') } }

await mkdir(OUT, { recursive: true })
const server = staticServer(DIST)
await new Promise(r => server.listen(PORT, r))
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })
const song = TABLES.songs.find(s => s.id === 'sg1')
const original = song.lyrics

async function ctxFor(theme, viewport, touch) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: touch, isMobile: false })
  await ctx.route('**/rest/v1/**', restResponse)
  await ctx.route('**/auth/v1/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r.request().url().includes('/user') ? USER : SESSION) }))
  await ctx.route(/lrclib|genius|nominatim/, r => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await ctx.addInitScript(`localStorage.setItem('sb-mockproj-auth-token', ${JSON.stringify(JSON.stringify(SESSION))}); localStorage.setItem('gigio-theme', '${theme}');`)
  return ctx
}

async function selectWord(page, word) {
  await page.evaluate(w => {
    const ta = document.querySelector('textarea[aria-label="Letra"]')
    const i = ta.value.indexOf(w)
    ta.focus(); ta.setSelectionRange(i, i + w.length)
    ta.dispatchEvent(new Event('select', { bubbles: true }))
  }, word)
  await page.waitForTimeout(100)
}

const VIEWS = [['ipad', { width: 1180, height: 820 }], ['phone', { width: 390, height: 844 }]]
let saved = null
for (const theme of ['light', 'dark']) {
  for (const [vname, viewport] of VIEWS) {
    song.edited_lyrics = null
    const ctx = await ctxFor(theme, viewport, vname === 'phone')
    const page = await ctx.newPage()
    const patches = []
    page.on('request', r => { if (r.method() === 'PATCH' && r.url().includes('/rest/v1/songs')) patches.push(JSON.parse(r.postData() || '{}')) })
    await page.goto(`${BASE}/songs/sg1`, { waitUntil: 'networkidle' })
    await page.click('button[aria-label="Editar letra"]')
    await page.waitForSelector('textarea[aria-label="Letra"]')
    await selectWord(page, 'cedo')
    const tap = vname === 'phone' ? 'tap' : 'click'
    await page.locator('button[aria-label="Cor do texto rosa"]')[tap]()
    await page.locator('button[aria-label="Marcador amarelo"]')[tap]()
    await page.waitForTimeout(150)
    // seleção mantém-se depois dos toques
    const selKept = await page.evaluate(() => { const ta = document.querySelector('textarea[aria-label="Letra"]'); return ta.value.slice(ta.selectionStart, ta.selectionEnd) })
    ok(selKept === 'cedo', `${theme}/${vname}: a seleção fica depois de tocar na fita`, selKept)
    await selectWord(page, 'Leva-me contigo, leva-me daqui')
    await page.locator('button[aria-label="Cor do texto azul"]')[tap]()
    await page.waitForTimeout(150)
    await selectWord(page, 'até ao fim da linha')
    await page.locator('button[aria-label="Marcador verde"]')[tap]()
    await page.waitForTimeout(150)
    // escrever dentro da palavra colorida continua a cor
    await page.evaluate(() => { const ta = document.querySelector('textarea[aria-label="Letra"]'); const i = ta.value.indexOf('cedo') + 4; ta.setSelectionRange(i, i) })
    await page.keyboard.type('zinho')
    await page.evaluate(() => { const ta = document.querySelector('textarea[aria-label="Letra"]'); ta.setSelectionRange(0, 0); ta.blur() })
    await page.waitForTimeout(2600)
    const last = patches[patches.length - 1]
    const raw = last?.edited_lyrics ?? ''
    ok(raw.includes('Acordo {h:yellow}{c:pink}cedozinho{/c}{/h} com'), `${theme}/${vname}: marcação gravada (rosa + amarelo)`, raw.split('\n')[1])
    ok(raw.includes('{c:blue}Leva-me contigo, leva-me daqui{/c}') && raw.includes('{h:green}até ao fim da linha{/h}'), `${theme}/${vname}: azul + verde gravados`)
    ok(raw.split('\n').length === original.split('\n').length, `${theme}/${vname}: mesmas linhas`)
    const ta = await page.$eval('textarea[aria-label="Letra"]', t => t.value)
    ok(!ta.includes('{'), `${theme}/${vname}: o editor mostra texto limpo`)
    const mirror = await page.evaluate(() => [...document.querySelectorAll('[class*="mirror"] span')].map(s => [s.textContent, s.style.color, s.style.backgroundColor]))
    ok(mirror.some(([t, c, b]) => t === 'cedozinho' && c && b), `${theme}/${vname}: o espelho desenha a cor`, mirror)
    await page.screenshot({ path: path.join(OUT, `editar-${vname}-${theme}.png`) })
    saved = raw

    // Ensaio: LyricsView colorido, texto da linha = limpo
    await page.click('button[aria-label="Modo ensaio"], button:has-text("Ensaio")').catch(() => {})
    await page.waitForTimeout(400)
    const ln = await page.evaluate(() => { const el = document.querySelector('[class*="previewInner"] [data-ln="1"]'); return el ? [el.textContent, el.querySelectorAll('span').length] : null })
    ok(ln && ln[0] === 'Acordo cedozinho com o rio a passar' && ln[1] >= 1, `${theme}/${vname}: Ensaio desenha a cor, texto limpo`, ln)
    await page.screenshot({ path: path.join(OUT, `ensaio-${vname}-${theme}.png`) })

    // Palco
    song.edited_lyrics = saved
    await page.goto(`${BASE}/setlist/s1/concert`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(800)
    const stage = await page.evaluate(() => [...document.querySelectorAll('[class*="lyricLine"] span[class*="fmtSeg"]')].map(s => [s.textContent, s.style.color, s.style.backgroundColor]))
    ok(stage.some(([t, c, b]) => t === 'cedozinho' && c && b), `${theme}/${vname}: palco desenha rosa + amarelo`, stage)
    const txt = await page.evaluate(() => document.body.innerText)
    ok(!/\{[ch]:|\{\/[ch]\}/.test(txt), `${theme}/${vname}: nenhuma marcação visível no palco`)
    await page.screenshot({ path: path.join(OUT, `palco-${vname}-${theme}.png`) })
    await ctx.close()
  }
}
song.edited_lyrics = null
await browser.close()
server.close()
console.log(`\n${pass} passaram, ${fail} falharam`)
process.exit(fail ? 1 : 0)
