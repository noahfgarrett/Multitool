import { test, expect } from '@playwright/test'
import { navigateToTool } from '../../helpers/navigation'
import { uploadPDFAndWait } from '../../helpers/pdf-annotate'

for (const width of [390, 1024]) {
  test.describe(`Pinch at ${width}px`, () => {
    test.use({ viewport: { width, height: 840 }, isMobile: true, hasTouch: true })
    test('keeps a point on page 12 under the midpoint through zoom and pan', async ({ page }) => {
      await page.goto('/')
      if (width < 768) await page.getByText('PDF Annotate', { exact: true }).last().click()
      else await navigateToTool(page, 'pdf-annotate')
      await uploadPDFAndWait(page, '15-pages.pdf')
      const sheet = page.locator('[data-page="12"]')
      await sheet.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(350)
      for (const [ratio, pan] of [[1.87, 25], [1, -30], [0.68, -20], [1.52, 18]]) {
        const result = await page.getByTestId('pdf-scroll').evaluate(async (el, { ratio, pan }) => {
          const sheet = el.querySelector<HTMLElement>('[data-page="12"]')!
          const bounds = el.getBoundingClientRect()
          const x = bounds.left + bounds.width * 0.5, y = bounds.top + bounds.height * 0.52
          const start = sheet.getBoundingClientRect()
          const fx = (x - start.left) / start.width, fy = (y - start.top) / start.height
          const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
          function fire(type: string, scale: number, dy: number) {
            const pts = type === 'touchend' ? [] : [-1, 1].map((sign, i) =>
              new Touch({ identifier: i + 1, target: el, clientX: x, clientY: y + dy + sign * 50 * scale }))
            el.dispatchEvent(new TouchEvent(type, { touches: pts, targetTouches: pts, changedTouches: pts, bubbles: true, cancelable: true }))
          }
          function anchor() {
            const rect = sheet.getBoundingClientRect()
            return { x: rect.left + rect.width * fx, y: rect.top + rect.height * fy }
          }
          fire('touchstart', 1, 0)
          let maxDrift = 0
          for (let i = 1; i <= 8; i++) {
            fire('touchmove', 1 + (ratio - 1) * i / 8, pan * i / 8)
            await frame()
            const point = anchor()
            maxDrift = Math.max(maxDrift, Math.hypot(point.x - x, point.y - y - pan * i / 8))
          }
          const live = anchor()
          fire('touchend', ratio, pan)
          await frame()
          await frame()
          const final = anchor()
          return { maxDrift, jump: Math.hypot(final.x - live.x, final.y - live.y),
            scale: sheet.getBoundingClientRect().width / start.width }
        }, { ratio, pan })
        expect(result.scale).toBeCloseTo(ratio, 2)
        expect(result.maxDrift).toBeLessThan(2)
        expect(result.jump).toBeLessThan(2)
      }
    })
  })
}
