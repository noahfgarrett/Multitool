import { expect, test, type Page } from '@playwright/test'
import { degrees, PDFDocument } from 'pdf-lib'
import { navigateToTool } from '../../helpers/navigation'
import { exportPDF, getAnnotationCount, resetWithConfirm, uploadPDFAndWait } from '../../helpers/pdf-annotate'

async function open(page: Page) {
  await page.goto('/')
  await navigateToTool(page, 'pdf-annotate')
  await uploadPDFAndWait(page)
}

test('click near the right edge, format without losing the caret, commit and undo once', async ({ page }) => {
  await open(page)
  await page.getByTitle('Text (T)', { exact: true }).click()
  const canvas = page.locator('.active-canvas').first()
  await canvas.click({ position: { x: 599, y: 180 } })
  const edit = page.getByRole('textbox', { name: 'Text box' })
  await expect(edit).toBeFocused()
  await edit.fill('CHECK 12')
  await edit.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 6))
  await page.getByTitle('Bold (Ctrl+B)').click()
  await page.getByLabel('Font size', { exact: true }).selectOption('24')
  await expect(edit).toBeFocused()
  await page.keyboard.type('A')
  await expect(edit).toHaveValue('CHECK A12')
  await expect(edit).toHaveCSS('font-weight', '700')
  const before = (await edit.boundingBox())!
  await page.keyboard.insertText('Long unbroken reference ID 1234567890123456789012345678901234567890')
  const after = (await edit.boundingBox())!
  const bounds = (await canvas.boundingBox())!
  expect(after.height).toBeGreaterThan(before.height)
  expect(after.x + after.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1)
  await page.keyboard.press('Control+Enter')
  await expect(edit).toBeHidden()
  await page.keyboard.press('Control+z')
  await expect.poll(() => getAnnotationCount(page)).toBe(0)
  await page.keyboard.press('Control+y')
  await expect.poll(() => getAnnotationCount(page)).toBe(1)
})

test('callout arrows can be dragged independently during an edit and removed', async ({ page }) => {
  await open(page)
  await page.getByTitle('Callout (O)', { exact: true }).click()
  await page.locator('.active-canvas').first().click({ position: { x: 215, y: 225 } })
  const editor = page.getByRole('textbox', { name: 'Callout text' })
  await editor.fill('North elevation')
  const add = page.getByRole('button', { name: 'Add arrow' })
  await add.click()
  await add.click()
  const handle = page.getByRole('button', { name: 'Move arrow 1' })
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 38, box.y + box.height / 2 + 25, { steps: 6 })
  await page.mouse.up()
  expect((await handle.boundingBox())!.x - box.x).toBeCloseTo(38, 0)
  await expect(handle).toHaveAttribute('aria-pressed', 'true')
  const bar = page.getByRole('toolbar', { name: 'Callout formatting' })
  for (const width of [1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(() => bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect(bar.getByRole('button', { name: 'Done' })).toBeInViewport()
  }
  await page.getByRole('button', { name: 'Remove arrow' }).click()
  await expect(page.locator('.mt-arrow-handle')).toHaveCount(1)
  await expect(editor).toHaveValue('North elevation')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(editor).toBeHidden()
})

test('rotated review preserves styled callout, editable text and crop origin on final export', async ({ page }, info) => {
  await page.goto('/')
  await navigateToTool(page, 'pdf-annotate')
  const doc = await PDFDocument.create()
  const sheet = doc.addPage([720, 680])
  sheet.setCropBox(40, 30, 600, 560)
  sheet.setRotation(degrees(90))
  sheet.drawText('Original drawing with an offset crop box', { x: 70, y: 80, size: 12 })
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'offset.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()),
  })
  const canvas = page.locator('.active-canvas').first()
  await expect(canvas).toBeVisible()
  expect((await canvas.boundingBox())!.width).toBeCloseTo(560, 0)
  await page.getByTitle('Callout (O)', { exact: true }).click()
  await canvas.click({ position: { x: 185, y: 150 } })
  const edit = page.getByRole('textbox', { name: 'Callout text' })
  await edit.fill('Confirm clearance\nØ 10 → 25 mm ✓')
  for (const [channel, color] of [['Text', '#2563EB'], ['Fill', '#FEF3C7'], ['Border', '#EF4444']]) {
    await page.getByRole('button', { name: channel + ' color', exact: true }).click()
    await page.getByRole('button', { name: channel + ' ' + color, exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(edit).toBeFocused()
  }
  await page.getByRole('button', { name: 'Add arrow' }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByTitle('Rotate CW', { exact: true }).click()
  await expect(page.locator('.ann-canvas')).toHaveAttribute('width', '600')
  const review = await exportPDF(page)
  await review.saveAs(info.outputPath('review.pdf'))
  await resetWithConfirm(page)
  await page.locator('input[type=file]').first().setInputFiles(await review.path())
  await expect(page.getByText(/Restored 1 annotations/)).toBeVisible()
  await expect(canvas).toBeVisible()
  expect((await canvas.boundingBox())!.width).toBeCloseTo(600, 0)
  await page.getByRole('button', { name: 'Export PDF' }).click()
  await page.getByRole('button', { name: /Final Submittal/ }).click()
  await page.getByRole('button', { name: 'Export Final' }).click()
  const saved = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export Final' }).last().click()
  const final = await saved
  await final.saveAs(info.outputPath('final.pdf'))
  await resetWithConfirm(page)
  await page.locator('input[type=file]').first().setInputFiles(await final.path())
  await expect(canvas).toBeVisible()
  await expect(page.locator('.pdf-canvas')).toHaveAttribute('width', '600')
  const pixels = await page.locator('.pdf-canvas').evaluate((el: HTMLCanvasElement) => {
    const ctx = el.getContext('2d')!
    const color = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3)
    const count = (x: number, y: number, w: number, h: number, red: boolean) => {
      const data = ctx.getImageData(x, y, w, h).data
      let result = 0
      for (let i = 0; i < data.length; i += 4) {
        if (red ? data[i] - data[i+1] > 70 : data[i+2] - data[i] > 70) result++
      }
      return result
    }
    return { fill: color(425, 365), red: count(404, 187, 48, 196, true),
      arrow: count(330, 80, 80, 108, true), blue: count(400, 185, 50, 200, false) }
  })
  expect(pixels.fill).toEqual([254, 243, 199])
  expect(pixels.red).toBeGreaterThan(80)
  expect(pixels.blue).toBeGreaterThan(100)
  expect(pixels.arrow).toBeGreaterThan(45)
  expect(await getAnnotationCount(page)).toBe(0)
})

test.describe('phone editing', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test('both tools fit, and a tapped callout has a readable editor and live arrows', async ({ page }) => {
    await page.goto('/')
    await page.getByText('PDF Annotate', { exact: true }).last().click()
    await uploadPDFAndWait(page)
    const bar = page.locator('[data-mobile-peek-bar]')
    await expect(bar.getByLabel('Text', { exact: true })).toBeInViewport()
    await bar.getByLabel('Callout', { exact: true }).tap()
    await page.locator('.active-canvas').first().tap({ position: { x: 80, y: 95 } })
    const edit = page.getByRole('textbox', { name: 'Callout text' })
    await expect(edit).toHaveCSS('font-size', '16px')
    await edit.fill('Revise dimension')
    await page.getByRole('button', { name: 'Add arrow' }).tap()
    await expect(page.getByRole('button', { name: 'Move arrow 1' })).toBeInViewport()
    await page.getByRole('button', { name: 'More formatting' }).tap()
    await page.getByRole('button', { name: 'Bold (Ctrl+B)' }).tap()
    await page.getByRole('button', { name: 'Done', exact: true }).tap()
    await expect(edit).toBeHidden()
    expect(await getAnnotationCount(page)).toBe(1)
  })
})
