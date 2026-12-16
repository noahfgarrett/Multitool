import { expect, test, type Page } from '@playwright/test'
import { degrees, PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib'
import { navigateToTool } from '../../helpers/navigation'
import { dragOnCanvas, exportPDF, resetWithConfirm, selectTool } from '../../helpers/pdf-annotate'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await navigateToTool(page, 'pdf-annotate')
})

async function openPdf(page: Page, doc: PDFDocument) {
  await page.locator('input[type="file"]').setInputFiles({
    name: 'sample.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()),
  })
  await expect(page.locator('.ann-canvas').first()).toBeVisible()
}

test('screen and tiled previews show native FreeText but hide offset print-only content', async ({ page }) => {
  const doc = await PDFDocument.create()
  const sheet = doc.addPage([612, 792])
  const ctx = doc.context
  const printLayer = ctx.register(ctx.obj({
    Type: 'OCG', Name: PDFString.of('Print copy'),
    Usage: { View: { ViewState: 'OFF' }, Print: { PrintState: 'ON' } },
  }))
  doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({
    OCGs: [printLayer], D: { BaseState: 'ON', Order: [printLayer] },
  }))
  sheet.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ PrintCopy: printLayer }))
  // A black line with a second red line only four points away in print.
  sheet.node.addContentStream(ctx.register(ctx.flateStream(
    '0 g 120 610 60 2 re f /OC /PrintCopy BDC 1 0 0 rg 120 606 60 2 re f EMC',
  )))
  const appearance = ctx.register(ctx.flateStream('0 0 1 rg 0 0 60 20 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 20],
  }))
  sheet.node.addAnnot(ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [120, 630, 180, 650], F: 4,
    Contents: PDFString.of('Native callout'), AP: { N: appearance },
  })))
  await openPdf(page, doc)
  for (const selector of ['.pdf-canvas', '.pdf-tile']) {
    if (selector === '.pdf-tile') {
      await page.locator('button[title="Zoom presets"]').click()
      await page.getByRole('button', { name: '300%', exact: true }).click()
    }
    await expect.poll(() => page.locator(selector).first().evaluate((canvas: HTMLCanvasElement) => {
      if (!canvas.width) return []
      const ctx = canvas.getContext('2d')!
      const scale = canvas.width / parseFloat(canvas.style.width)
      return [152, 181, 185].map(y => [...ctx.getImageData(140 * scale, y * scale, 1, 1).data].slice(0, 3))
    })).toEqual([[0, 0, 255], [0, 0, 0], [255, 255, 255]])
  }
})

test('Unicode callouts survive review, editing and final export without a second appearance', async ({ page }) => {
  const doc = await PDFDocument.create()
  doc.addPage([612, 792]).drawRectangle({ x: 50, y: 700, width: 10, height: 10, color: rgb(0, 0, 1) })
  await openPdf(page, doc)
  await selectTool(page, 'Callout (O)')
  await dragOnCanvas(page, { x: 100, y: 100 }, { x: 410, y: 200 })
  const label = 'Ø 10 → 25 mm ✓ 中文 🔧'
  await page.locator('textarea:visible').fill(label)
  await page.keyboard.press('Escape')
  const download = await exportPDF(page)
  await resetWithConfirm(page)
  await page.locator('input[type="file"]').setInputFiles(await download.path())
  await expect(page.getByText(/Restored 1 annotations/)).toBeVisible()
  await expect(page.locator('.ann-canvas')).toBeVisible()
  // The original blue marker must remain. The callout belongs solely to the overlay.
  const colors = await page.locator('.pdf-canvas').evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d')!
    const scale = canvas.width / 612
    return [ctx.getImageData(55 * scale, 87 * scale, 1, 1).data[0],
      ctx.getImageData(95 * scale, 95 * scale, 320 * scale, 110 * scale).data.every(v => v === 255)]
  })
  expect(colors).toEqual([0, true])
  // The first click must not move a shallow line out from under the second.
  const surface = page.locator('.active-canvas')
  const top = (await surface.boundingBox())!.y
  await surface.dblclick({ position: { x: 145, y: 109 } })
  await expect(page.locator('textarea:visible')).toHaveValue(label)
  expect((await surface.boundingBox())!.y).toBeCloseTo(top, 0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Export PDF' }).click()
  await page.getByRole('button', { name: /Final Submittal/ }).click()
  await page.getByRole('button', { name: 'Export Final' }).click()
  const saved = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export Final' }).last().click()
  await resetWithConfirm(page)
  await page.locator('input[type="file"]').setInputFiles(await (await saved).path())
  await expect(page.locator('.ann-canvas')).toBeVisible()
  expect(await page.locator('.pdf-canvas').evaluate((canvas: HTMLCanvasElement) => {
    const s = canvas.width / 612
    return canvas.getContext('2d')!.getImageData(105 * s, 104 * s, 250 * s, 45 * s).data.some(v => v < 100)
  })).toBe(true)
})

test('print includes tiled and unvisited pages without changing the viewport', async ({ page }) => {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 8; i++) {
    const sheet = doc.addPage(i === 0 ? [950, 1800] : [400, 600])
    sheet.drawText(`Page ${i + 1} has text and drawings`, { x: 20, y: 30 })
  }
  await openPdf(page, doc)
  await expect(page.locator('.pdf-tile').first()).toBeVisible()
  await expect(page.locator('[data-page="8"] .pdf-canvas')).toHaveAttribute('width', '0')
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const frame = document.querySelector('iframe')
      if (!frame?.contentWindow) return
      observer.disconnect()
      frame.contentWindow.print = () => {
        const images = [...frame.contentDocument!.images]
        document.body.dataset.printed = String(images.filter(img => img.complete && img.naturalWidth > 0).length)
      }
    })
    observer.observe(document.body, { childList: true })
  })
  await page.getByRole('button', { name: 'Print', exact: true }).click()
  await expect(page.locator('body')).toHaveAttribute('data-printed', '8')
  await expect(page.locator('[data-page="8"] .pdf-canvas')).toHaveAttribute('width', '0')
})

for (const angle of [0, 90, 180, 270]) {
  test(`final export aligns shapes, stamps and measurements at ${angle}° and omits review notes`, async ({ page }) => {
    const doc = await PDFDocument.create()
    const sheet = doc.addPage([720, 680])
    sheet.setCropBox(40, 30, 600, 560)
    sheet.setRotation(degrees(angle))
    await openPdf(page, doc)
    const base = { color: '#FF0000', strokeWidth: 2, opacity: 1 }
    const progress = {
      version: 1,
      annotations: { 1: [
        { ...base, id: 'box', type: 'rectangle', points: [{ x: 50, y: 100 }, { x: 205, y: 150 }],
          fillColor: '#FF0000', cornerRadius: 10 },
        { ...base, id: 'stamp', type: 'stamp', points: [{ x: 260, y: 100 }], width: 160, height: 50,
          stampType: 'APPROVED', backgroundColor: '#00FF00' },
        { ...base, id: 'hidden', type: 'rectangle', points: [{ x: 50, y: 180 }, { x: 200, y: 210 }],
          fillColor: '#FF0000', layerId: 'hide' },
      ] },
      layers: [{ id: 'hide', name: 'Hidden', visible: false, locked: false }],
      countGroups: { 1: [{ id: 'group', color: '#0000FF', label: 'Doors', page: 1, points: [{ x: 90, y: 265 }] }] },
      polyMeasurements: { 1: [{ id: 'floor', mode: 'area', page: 1,
        points: [{ x: 200, y: 300 }, { x: 420, y: 300 }, { x: 410, y: 476 }] }] },
      stickyNotes: { 1: [{ id: 'private', page: 1, color: '#FF0000', minimized: true, point: { x: 400, y: 250 }, text: 'Draft' }] },
    }
    await page.locator('input[accept=".json"]').setInputFiles({
      name: 'progress.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(progress)),
    })
    await expect(page.getByText('Progress loaded')).toBeVisible()
    const review = await exportPDF(page)
    await resetWithConfirm(page)
    await page.locator('input[type=file]').first().setInputFiles(await review.path())
    await expect(page.getByText(/Restored 3 annotations/)).toBeVisible()
    await page.getByRole('button', { name: 'Export PDF' }).click()
    await page.getByRole('button', { name: /Final Submittal/ }).click()
    await page.getByRole('button', { name: 'Export Final' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export Final' }).last().click()
    const final = await download
    await resetWithConfirm(page)
    await page.locator('input[type=file]').first().setInputFiles(await final.path())
    await expect(page.locator('.ann-canvas')).toBeVisible()
    const samples = await page.locator('.pdf-canvas').evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext('2d')!
      return [[60, 122], [195, 122], [120, 195], [275, 110], [405, 140], [83, 265], [260, 300], [400, 250]]
        .map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3))
    })
    expect(samples.slice(0, 6)).toEqual([
      [255, 0, 0], [255, 0, 0], [255, 255, 255], [0, 255, 0], [0, 255, 0], [0, 0, 255],
    ])
    expect(samples[6][2] - samples[6][0]).toBeGreaterThan(50)
    expect(samples[7]).toEqual([255, 255, 255])
  })
}
