#!/usr/bin/env node
/**
 * E2E "voltar para onde estava" e músicas só com sync (build de mock, Chromium):
 *  R1  iPad deitado: lista do concerto rola por dentro → abrir a 10.ª → voltar
 *      → a lista está no mesmo sítio e a linha pisca
 *  R2  Telemóvel: a página rola → o mesmo
 *  R3  Concerto → música → Sincronizar → voltar → voltar: chega ao concerto
 *      (não ao Repertório)
 *  R4  Música só com sync (sem letra): ao abrir, a letra passa a ser a da
 *      sync e fica gravada
 *  R5  Repertório: abrir uma música lá em baixo → voltar → mesmo sítio
 *   VITE_SUPABASE_URL=https://mockproj.supabase.co VITE_SUPABASE_ANON_KEY=mockanon npx vite build --outDir <dist>
 *   node scripts/test-return-e2e.mjs <dist> [pasta-capturas]
 */
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { USER, SESSION, TABLES, restResponse, staticServer } from './visual-shots.mjs'

const DIST = path.resolve(process.argv[2] ?? 'dist')
const OUT = path.resolve(process.argv[3] ?? 'shots/return')
const PORT = 4213
const BASE = `http://localhost:${PORT}`
let pass = 0, fail = 0
const ok = (c, l, info) => { if (c) { pass++; console.log(`  ok ${l}`) } else { fail++; console.log(`  FALHOU ${l}`, info === undefined ? '' : JSON.stringify(info)) } }

await mkdir(OUT, { recursive: true })
const server = staticServer(DIST)
await new Promise(r => server.listen(PORT, r))
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })

async function ctxFor(viewport, touch = false) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: false })
  const patches = []
  await ctx.route('**/rest/v1/**', r => {
    if (r.request().method() === 'PATCH') patches.push({ url: r.request().url(), body: JSON.parse(r.request().postData() || '{}') })
    return restResponse(r)
  })
  await ctx.route('**/auth/v1/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r.request().url().includes('/user') ? USER : SESSION) }))
  await ctx.route(/lrclib|genius|nominatim/, r => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await ctx.addInitScript(`localStorage.setItem('sb-mockproj-auth-token', ${JSON.stringify(JSON.stringify(SESSION))});`)
  return { ctx, patches }
}

const rowsBox = page => page.evaluate(() => {
  const rows = document.querySelector('[data-row-id]')?.parentElement
  return rows ? { top: rows.scrollTop, scrolls: rows.scrollHeight > rows.clientHeight + 1, win: window.scrollY } : null
})
const visible = (page, sel) => page.evaluate(s => {
  const el = document.querySelector(s)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return r.top >= 0 && r.bottom <= window.innerHeight
}, sel)

for (const [name, viewport, touch] of [['ipad-deitado', { width: 1180, height: 820 }, false], ['telemovel', { width: 390, height: 844 }, true]]) {
  const tag = name === 'ipad-deitado' ? 'R1' : 'R2'
  const { ctx } = await ctxFor(viewport, touch)
  const page = await ctx.newPage()
  await page.goto(`${BASE}/setlist/s1`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-row-id="ss10"]')
  // Ir até à 10.ª (a lista rola por dentro no iPad; a página no telemóvel)
  await page.locator('[data-row-id="ss10"]').scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  const before = await rowsBox(page)
  ok(before && (before.top > 0 || before.win > 0), `${tag} ${name}: a lista desceu até à 10.ª`, before)
  await page.locator('[data-row-id="ss10"] [class*="_songTitle_"], [data-row-id="ss10"]').first().click()
  await page.waitForURL(/\/songs\/sg10\?setlist=s1/)
  await page.click('button[aria-label="Voltar"]')
  await page.waitForURL(/\/setlist\/s1$/)
  await page.waitForSelector('[data-row-id="ss10"]')
  await page.waitForTimeout(250)
  const after = await rowsBox(page)
  ok(after && Math.abs(after.top - before.top) <= 4 && Math.abs(after.win - before.win) <= 4, `${tag} ${name}: volta ao mesmo sítio`, { before, after })
  ok(await visible(page, '[data-row-id="ss10"]'), `${tag} ${name}: a 10.ª está à vista`)
  const flashed = await page.evaluate(() => document.querySelector('[data-row-id="ss10"]')?.hasAttribute('data-return-flash'))
  ok(flashed, `${tag} ${name}: a linha de onde se saiu pisca`)
  await page.screenshot({ path: path.join(OUT, `${tag}-${name}.png`) })
  // Recarregar a página (sem vir de uma música): começa no topo
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  const fresh = await rowsBox(page)
  const reflash = await page.evaluate(() => !!document.querySelector('[data-return-flash]'))
  // (no recarregar, o próprio browser pode repor o scroll da página; a lista interna e o "estás aqui" não voltam)
  ok(fresh && fresh.top === 0 && !reflash, `${tag} ${name}: abrir de novo (sem vir de uma música) não repõe nada`, { fresh, reflash })
  await ctx.close()
}

// R3: Concerto → música → Sincronizar → voltar → voltar
{
  const { ctx } = await ctxFor({ width: 1180, height: 820 })
  const page = await ctx.newPage()
  await page.goto(`${BASE}/setlist/s1`, { waitUntil: 'networkidle' })
  await page.locator('[data-row-id="ss2"]').click()
  await page.waitForURL(/\/songs\/sg2\?setlist=s1/)
  await page.click('button[aria-label^="Sincronizar"]')
  await page.waitForURL(/\/songs\/sg2\/sync\?setlist=s1/)
  ok(true, 'R3: Sincronizar mantém ?setlist')
  await page.click('button[aria-label="Voltar à música"]')
  await page.waitForURL(/\/songs\/sg2\?setlist=s1/)
  ok(true, 'R3: voltar da sync leva à música com ?setlist')
  await page.click('button[aria-label="Voltar"]')
  await page.waitForURL(/\/setlist\/s1$/, { timeout: 5000 }).catch(() => {})
  ok(/\/setlist\/s1$/.test(new URL(page.url()).pathname), 'R3: voltar da música leva ao concerto (não ao Repertório)', page.url())
  await ctx.close()
}

// R4: música só com sync
{
  const song = TABLES.songs.find(s => s.id === 'sg2')
  const keep = { lyrics: song.lyrics, edited_lyrics: song.edited_lyrics, original_lyrics: song.original_lyrics }
  song.lyrics = ''; song.edited_lyrics = null; song.original_lyrics = ''
  const { ctx, patches } = await ctxFor({ width: 1180, height: 820 })
  const page = await ctx.newPage()
  await page.goto(`${BASE}/songs/sg2`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(600)
  const firstSync = TABLES.lyric_syncs.find(l => l.song_id === 'sg2').lines[0].text
  const shown = await page.evaluate(() => [...document.querySelectorAll('[data-ln]')].map(e => e.textContent.trim()).filter(Boolean))
  ok(shown[0] === firstSync, 'R4: a página da música mostra a letra da sync', shown.slice(0, 2))
  const p = patches.find(x => x.url.includes('/songs') && typeof x.body.lyrics === 'string')
  ok(p && p.body.lyrics.startsWith(firstSync) && p.body.original_lyrics === p.body.lyrics && p.body.edited_lyrics === p.body.lyrics,
    'R4: a letra fica gravada (lyrics, original e editada)', p?.body && Object.keys(p.body))
  ok(p && !('is_user_edited' in p.body), 'R4: não conta como edição do utilizador')
  await page.click('button[aria-label="Editar letra"]')
  const ta = await page.$eval('textarea[aria-label="Letra"]', t => t.value).catch(() => '')
  ok(ta.startsWith(firstSync), 'R4: o Texto (editar) tem a letra', ta.slice(0, 40))
  await page.screenshot({ path: path.join(OUT, 'R4-so-sync.png') })
  Object.assign(song, keep)
  await ctx.close()
}

// R5: Repertório
{
  const { ctx } = await ctxFor({ width: 1180, height: 820 })
  const page = await ctx.newPage()
  await page.goto(`${BASE}/library`, { waitUntil: 'networkidle' })
  const rows = page.locator('[data-flip-key]')
  const n = await rows.count()
  const target = rows.nth(n - 1)
  const id = await target.getAttribute('data-flip-key')
  await target.scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  const box = () => page.evaluate(() => { const r = document.querySelector('[data-flip-key]')?.parentElement; return { top: r?.scrollTop ?? 0, win: window.scrollY } })
  const before = await box()
  await target.click()
  await page.waitForURL(new RegExp(`/songs/${id}$`))
  await page.click('button[aria-label="Voltar"]')
  await page.waitForURL(/\/library$/)
  await page.waitForSelector(`[data-flip-key="${id}"]`)
  await page.waitForTimeout(250)
  const after = await box()
  ok(Math.abs(after.top - before.top) <= 4 && Math.abs(after.win - before.win) <= 4 && (before.top > 0 || before.win > 0), 'R5: Repertório volta ao mesmo sítio', { before, after })
  ok(await visible(page, `[data-flip-key="${id}"]`), 'R5: a música de onde se saiu está à vista')
  await ctx.close()
}

await browser.close()
server.close()
console.log(`\n${pass} passaram, ${fail} falharam`)
process.exit(fail ? 1 : 0)
