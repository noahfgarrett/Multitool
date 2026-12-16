import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { canEncodeLine } from './pdfText.ts'
import { pathHitsCircle } from './geometry.ts'

test('the text fallback agrees with standard font measurement', async () => {
  const doc = await PDFDocument.create()
  for (const family of [StandardFonts.Helvetica, StandardFonts.CourierBold, StandardFonts.TimesRoman]) {
    const font = await doc.embedFont(family)
    for (const line of ['Résumé • € — 30°', '中文', '💡', '100 → 200', '100\tmm', 'a\u200bb']) {
      let supported = true
      try { font.widthOfTextAtSize(line, 10) } catch { supported = false }
      assert.equal(canEncodeLine(font, line), supported, line)
    }
  }
})

test('cached bounds reject distant ink but preserve exact segment and endpoint hits', () => {
  const points = Array.from({ length: 500 }, (_, n) => ({ x: n * 10, y: n * 10 }))
  assert.equal(pathHitsCircle(points, { x: -10, y: 0 }, 2), false)
  assert.equal(pathHitsCircle(points, { x: -1, y: 0 }, 2), true)
  assert.equal(pathHitsCircle(points, { x: 55, y: 55 }, 1), true)
  assert.equal(pathHitsCircle(points, { x: 55, y: 65 }, 1), false)
  assert.equal(pathHitsCircle(points.map(p => ({ ...p, x: p.x + 50 })), { x: 55, y: 55 }, 1), false)
})
