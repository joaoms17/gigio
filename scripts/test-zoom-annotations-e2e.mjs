#!/usr/bin/env node
/**
 * E2E: desenhar com a página ampliada (zoom de 2 dedos) e mudar de modo
 * (build de mock, Chromium).
 *
 * No Safari do iPad, com a página ampliada, as caixas de um Range (as letras)
 * e as de um elemento (a folha) vêm em referenciais desencontrados. O
 * Chromium não tem isso, por isso aqui é imitado: com __zoomBug ligado, as
 * caixas de TODOS os Range vêm deslocadas (dx, dy). Desenha-se um traço
 * pequeno com o "zoom" ligado, desliga-se, vai-se ao Texto e volta-se à
 * Caneta (e ao palco e de volta): o traço tem de continuar onde foi desenhado.
 *   VITE_SUPABASE_URL=https://mockproj.supabase.co VITE_SUPABASE_ANON_KEY=mockanon npx vite build --outDir <dist>
 *   node scripts/test-zoom-annotations-e2e.mjs <dist> [pasta-capturas]
 */
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { USER, SESSION, restResponse, staticServer } from './visual-shots.mjs'

const DIST = path.resolve(process.argv[2] ?? 'dist')
const OUT = path.resolve(process.argv[3] ?? 'shots/zoom-ann')
const PORT = 4214
const BASE = `http://localhost:${PORT}`
let pass = 0, fail = 0
const ok = (c, l, info) => { if (c) { pass++; console.log(`  ok ${l}`) } else { fail++; console.log(`  FALHOU ${l}`, info === undefined ? '' : JSON.stringify(info)) } }

await mkdir(OUT, { recursive: true })
const server = staticServer(DIST)
await new Promise(r => server.listen(PORT, r))
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })

// Imitação do Safari ampliado: caixas dos Range deslocadas enquanto __zoomBug
const ZOOM_BUG = `(() => {
  const shift = r => { const b = window.__zoomBug; return b ? new DOMRect(r.x + b.dx, r.y + b.dy, r.width, r.height) : r }
  const bcr = Range.prototype.getBoundingClientRect
  const gcr = Range.prototype.getClientRects
  Range.prototype.getBoundingClientRect = function () { return shift(bcr.call(this)) }
  Range.prototype.getClientRects = function () {
    const list = [...gcr.call(this)].map(shift)
    list.item = i => list[i] ?? null
    return list
  }
})()`

async function penStroke(page, pts) {
  const cdp = await page.context().newCDPSession(page)
  const ev = (type, [x, y], extra) => cdp.send('Input.dispatchMouseEvent', { type, x, y, pointerType: 'pen', ...extra })
  await ev('mouseMoved', pts[0], { button: 'none', buttons: 0 })
  await ev('mousePressed', pts[0], { button: 'left', buttons: 1, clickCount: 1, force: 0.5 })
  for (const p of pts.slice(1)) await ev('mouseMoved', p, { button: 'left', buttons: 1, force: 0.5 })
  await ev('mouseReleased', pts[pts.length - 1], { button: 'left', buttons: 0, clickCount: 1 })
  await cdp.detach()
}

/** Caixa (no ecrã) do traço da caneta desenhado */
const inkBox = page => page.evaluate(() => {
  const p = [...document.querySelectorAll('[class*="previewInner"] svg path[stroke]')]
    .filter(e => e.getAttribute('stroke') && e.getAttribute('stroke') !== 'none')
    .pop()
  if (!p) return null
  const r = p.getBoundingClientRect()
  return { l: r.left, t: r.top, r: r.right, b: r.bottom }
})

for (const [label, bug, fromStart, via] of [
  ['sem zoom', null, false, 'texto'],
  ['com zoom (Range desencontrado)', { dx: 37, dy: 53 }, false, 'texto'],
  ['zoom já ligado ao abrir', { dx: -29, dy: 41 }, true, 'texto'],
  ['com zoom, ida ao palco', { dx: 37, dy: 53 }, false, 'palco'],
]) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } })
  await ctx.route('**/rest/v1/**', restResponse)
  await ctx.route('**/auth/v1/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r.request().url().includes('/user') ? USER : SESSION) }))
  await ctx.route(/lrclib|genius|nominatim/, r => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await ctx.addInitScript(`localStorage.setItem('sb-mockproj-auth-token', ${JSON.stringify(JSON.stringify(SESSION))});`)
  await ctx.addInitScript(ZOOM_BUG)
  if (fromStart) await ctx.addInitScript(`window.__zoomBug = ${JSON.stringify(bug)}`)
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(`${BASE}/songs/sg1`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[class*="previewInner"] [data-ln="2"]')
  await page.waitForTimeout(400)

  // Um desenho pequeno (um "x" de ~14px) por cima de uma palavra da 2.ª linha
  const w = await page.locator('[class*="previewInner"] [data-ln="2"]').boundingBox()
  const cx = Math.round(w.x + w.width * 0.4), cy = Math.round(w.y + w.height * 0.5)
  if (bug) await page.evaluate(b => { window.__zoomBug = b; window.dispatchEvent(new Event('resize')) }, bug)
  await page.waitForTimeout(200)
  const pts = []
  for (let i = 0; i <= 12; i++) pts.push([cx - 7 + i * (14 / 12), cy - 7 + i * (14 / 12)])
  for (let i = 0; i <= 12; i++) pts.push([cx + 7 - i * (14 / 12), cy - 7 + i * (14 / 12)])
  await penStroke(page, pts)
  await page.waitForTimeout(400)
  const drawn = await inkBox(page)
  ok(drawn && Math.abs((drawn.l + drawn.r) / 2 - cx) <= 4 && Math.abs((drawn.t + drawn.b) / 2 - cy) <= 4,
    `${label}: o traço aparece onde se desenhou`, { drawn, cx, cy })
  // "Tira o zoom", vai ao Texto e volta à Caneta
  if (bug) await page.evaluate(() => { window.__zoomBug = null })
  if (via === 'palco') {
    await page.goto(`${BASE}/setlist/s1/concert?song=sg1`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(800)
    await page.goto(`${BASE}/songs/sg1`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[class*="previewInner"] [data-ln="2"]')
  } else {
    await page.click('button[aria-label="Editar letra"]')
    await page.waitForTimeout(300)
    await page.click('button[aria-label="Caneta"]')
  }
  await page.waitForTimeout(700)
  const back = await inkBox(page)
  const dx = back ? (back.l + back.r) / 2 - cx : null
  const dy = back ? (back.t + back.b) / 2 - cy : null
  ok(back && Math.abs(dx) <= 4 && Math.abs(dy) <= 4, `${label}: depois de ${via === 'palco' ? 'ir ao palco e voltar' : 'Texto → Caneta'} continua no mesmo sítio`, { dx, dy })
  ok(back && Math.abs((back.r - back.l) - (drawn.r - drawn.l)) <= 3 && Math.abs((back.b - back.t) - (drawn.b - drawn.t)) <= 3,
    `${label}: com o mesmo tamanho (não se deforma)`, { drawn, back })
  await page.screenshot({ path: path.join(OUT, `${label.replace(/[^a-z]+/gi, '-')}.png`), clip: { x: w.x - 40, y: w.y - 60, width: w.width + 80, height: 160 } })
  ok(errors.length === 0, `${label}: sem erros na página`, errors)
  await ctx.close()
}

await browser.close()
server.close()
console.log(`\n${pass} passaram, ${fail} falharam`)
process.exit(fail ? 1 : 0)
