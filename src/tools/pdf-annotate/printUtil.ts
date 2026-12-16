import type { PDFFile } from '@/types'
import { getPDFDocument, getMaxRenderScale, renderPageToCanvas } from '@/utils/pdf.ts'

/**
 * Print from the document, independent of viewport tiles and evicted pages.
 * Reuse a single pair of canvases and avoid synchronous base64 encoding.
 */
export async function printAnnotatedPDF(
  file: PDFFile,
  rotations: Record<number, number>,
  paint: (page: number, overlay: HTMLCanvasElement, scale: number) => Promise<void>,
): Promise<void> {
  const doc = await getPDFDocument(file)
  const iframe = document.createElement('iframe')
  iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:0;height:0;border:0'
  document.body.appendChild(iframe)
  const urls: string[] = []
  const base = document.createElement('canvas')
  const overlay = document.createElement('canvas')
  try {
    const target = iframe.contentDocument
    if (!target) throw new Error('Could not access print document')
    const style = target.createElement('style')
    style.textContent = 'body { margin: 0 } img { display:block; max-width:100%; height:auto; break-after:page } img:last-child { break-after:auto }'
    target.head.appendChild(style)
    for (let page = 1; page <= file.pageCount; page++) {
      const rotation = rotations[page] || 0
      const proxy = await doc.getPage(page)
      const { width, height } = proxy.getViewport({ scale: 1, rotation })
      const scale = Math.min(2, getMaxRenderScale(width, height))
      await renderPageToCanvas(file, page, base, scale, rotation, true)
      overlay.width = base.width
      overlay.height = base.height
      await paint(page, overlay, scale)
      base.getContext('2d')!.drawImage(overlay, 0, 0)
      const blob = await new Promise<Blob | null>(resolve => base.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error(`Could not prepare page ${page} for printing`)
      const img = target.createElement('img')
      img.width = Math.round(width)
      img.src = URL.createObjectURL(blob)
      urls.push(img.src)
      target.body.appendChild(img)
      await img.decode()
    }
    iframe.contentWindow?.print()
  } finally {
    base.width = overlay.width = 0
    setTimeout(() => {
      iframe.remove()
      for (const url of urls) URL.revokeObjectURL(url)
    }, 1000)
  }
}
