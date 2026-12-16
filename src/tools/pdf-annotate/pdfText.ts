import { pushGraphicsState, popGraphicsState, translate, scale } from 'pdf-lib'
import type { PDFDocument, PDFFont, PDFPage, RGB } from 'pdf-lib'

const characterSets = new WeakMap<PDFFont, Set<number>>()

/** Check before both measurement and painting. pdf-lib encodes in both paths. */
export function canEncodeLine(font: PDFFont, text: string): boolean {
  let codes = characterSets.get(font)
  if (!codes) {
    codes = new Set(font.getCharacterSet())
    characterSets.set(font, codes)
  }
  for (const char of text) {
    if (!codes.has(char.codePointAt(0)!)) return false
  }
  return true
}

/** Preserve searchable PDF text where possible. For unsupported lines use
 * the browser's font fallback and shaping, without fetching or embedding fonts. */
export function pdfText(doc: PDFDocument, page: PDFPage, font: PDFFont, size: number,
  style: { fontFamily?: string; bold?: boolean; italic?: boolean } = {}) {
  const family = style.fontFamily || 'Arial'
  const css = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${size}px "${family}", sans-serif`
  let ctx: CanvasRenderingContext2D | null = null
  function context() {
    if (!ctx) {
      ctx = document.createElement('canvas').getContext('2d')
      if (!ctx) throw new Error('Unable to draw PDF text')
      ctx.font = css
    }
    return ctx
  }
  function width(text: string) {
    return canEncodeLine(font, text) ? font.widthOfTextAtSize(text, size) : context().measureText(text).width
  }
  async function draw(text: string, x: number, y: number, color: RGB, opacity: number, targetWidth?: number) {
    if (!text) return
    if (canEncodeLine(font, text)) {
      // Fit the PDF font to the exact run measured for the browser preview.
      const width = font.widthOfTextAtSize(text, size)
      if (targetWidth && width) {
        page.pushOperators(pushGraphicsState(), translate(x, y), scale(targetWidth / width, 1))
        page.drawText(text, { x: 0, y: 0, size, font, color, opacity })
        page.pushOperators(popGraphicsState())
      } else {
        page.drawText(text, { x, y, size, font, color, opacity })
      }
      return
    }
    const c = context()
    const metrics = c.measureText(text)
    const left = Math.ceil(Math.max(0, metrics.actualBoundingBoxLeft)) + 1
    const top = Math.ceil(Math.max(size, metrics.actualBoundingBoxAscent)) + 1
    const w = left + Math.max(metrics.width, metrics.actualBoundingBoxRight) + 1
    const h = top + Math.max(size * 0.3, metrics.actualBoundingBoxDescent) + 1
    const resolution = Math.min(4, 8192 / w, 8192 / h, Math.sqrt(4_000_000 / (w * h)))
    const canvas = c.canvas
    canvas.width = Math.ceil(w * resolution)
    canvas.height = Math.ceil(h * resolution)
    c.scale(resolution, resolution)
    c.font = css
    c.fillStyle = `rgb(${color.red * 255}, ${color.green * 255}, ${color.blue * 255})`
    c.fillText(text, left, top)
    const image = await doc.embedPng(canvas.toDataURL('image/png'))
    page.drawImage(image, {
      x: x - left, y: y + top - canvas.height / resolution,
      width: canvas.width / resolution, height: canvas.height / resolution, opacity,
    })
  }
  return { width, draw }
}
