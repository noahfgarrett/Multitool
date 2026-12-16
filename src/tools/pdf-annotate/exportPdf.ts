import { drawMeasurementGroups } from './measurementDrawing.ts'
import { drawStickyNoteExpanded, drawStickyNotePin } from './stickyNoteDrawing.ts'
import { textLayout } from './textLayout.ts'
import { PDFDocument, type PDFPage, rgb, degrees, StandardFonts, pushGraphicsState, popGraphicsState, translate, rotateDegrees, rectangle, clip, endPath } from 'pdf-lib'
import { getPDFBytes } from '@/utils/pdf.ts'
import { downloadBlob } from '@/utils/download.ts'
import type { PDFFile } from '@/types'
import type { Toast } from '@/types/common.ts'
import { pdfText } from './pdfText.ts'
import { clearReviewData, writeReviewData } from './metadataEmbed.ts'
import type { AnnotationLayer, EmbeddedAnnotationData, Point, PageAnnotations, Measurement, CalibrationState, CountGroup, PolyMeasurement } from './types.ts'
import { resolvePdfFont, saveWithPicker, toPdfCoords, parseHexColor } from './types.ts'
import { getAnnotationBounds, calloutArrow } from './geometry.ts'
import type { CropRegion } from './usePdfAnnotateState.ts'

// ── Export parameters ──────────────────────────────────

export interface ExportPdfParams {
  pdfFile: PDFFile
  annotations: PageAnnotations
  layers?: AnnotationLayer[]
  pageRotations: Record<number, number>
  measurements: Record<number, Measurement[]>
  polyMeasurements: Record<number, PolyMeasurement[]>
  countGroups: Record<number, CountGroup[]>
  calibration: CalibrationState
  cropRegions: Record<number, CropRegion>
  setIsExporting: (v: boolean) => void
  setExportError: (v: string | null) => void
  addToast: (toast: Omit<Toast, 'id'>) => void
}

// ── Build params (subset without UI callbacks) ──────────

export type BuildAnnotatedPdfParams = Omit<ExportPdfParams, 'setIsExporting' | 'setExportError' | 'addToast'> & {
  review?: Pick<EmbeddedAnnotationData, 'commentThreads' | 'stickyNotes'>
}

// Set up the entire overlay in displayed page units with a top-left origin.
// Transform the axes as well as the coordinates so rectangles, text and images
// keep the same proportions and orientation on quarter-turned sheets.
function beginOverlay(page: PDFPage) {
  const { x, y, width, height } = page.getCropBox()
  const rotation = page.getRotation().angle
  const origin = toPdfCoords({ x: 0, y: 0 }, width, height, rotation)
  page.pushOperators(pushGraphicsState(), translate(x + origin.x, y + origin.y), rotateDegrees(rotation))
}

const toPC = (p: Point) => ({ x: p.x, y: -p.y })

// Reuse the canvas drawing code for dimension badges, counts and review pins.
// Limit the transparent image to their occupied region, even on large plans.
// The original drawing, ordinary text and shape annotations stay vector-based.
async function drawExtraMarkups(doc: PDFDocument, page: PDFPage, number: number, params: BuildAnnotatedPdfParams) {
  const polys = params.polyMeasurements[number] ?? []
  const groups = params.countGroups[number] ?? []
  const notes = params.review?.stickyNotes[number] ?? []
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  function include({ x, y }: Point, dx: number, dy: number) {
    left = Math.min(left, x - dx)
    right = Math.max(right, x + dx)
    top = Math.min(top, y - dy)
    bottom = Math.max(bottom, y + dy)
  }
  for (const poly of polys) for (const pt of poly.points) include(pt, 160, 90)
  groups.forEach((group, i) => {
    for (const pt of group.points) include(pt, 24, 24)
    if (group.points.length) {
      include({ x: 10, y: 10 + i * 40 }, 3, 3)
      include({ x: 140 + group.label.length * 16, y: 42 + i * 40 }, 3, 3)
    }
  })
  for (const note of notes) include(note.point, 125, 100)
  const crop = page.getCropBox()
  const sideways = page.getRotation().angle % 180 !== 0
  left = Math.max(0, Math.floor(left))
  top = Math.max(0, Math.floor(top))
  const w = Math.min(Math.ceil(right), sideways ? crop.height : crop.width) - left
  const h = Math.min(Math.ceil(bottom), sideways ? crop.width : crop.height) - top
  if (w <= 0 || h <= 0) return
  const scale = Math.min(3, 8192 / w, 8192 / h, Math.sqrt(4_000_000 / (w * h)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(w * scale)
  canvas.height = Math.ceil(h * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(`Unable to render markups on page ${number}`)
  ctx.scale(scale, scale)
  ctx.translate(-left, -top)
  drawMeasurementGroups(ctx, 1, params.calibration, polys, groups)
  for (const note of notes) {
    if (!note.minimized) drawStickyNoteExpanded(ctx, note, 1)
    drawStickyNotePin(ctx, note, 1, false, params.review?.commentThreads.find(t => t.annotationId === note.id))
  }
  const image = await doc.embedPng(canvas.toDataURL('image/png'))
  const width = canvas.width / scale, height = canvas.height / scale
  canvas.width = canvas.height = 0
  beginOverlay(page)
  page.drawImage(image, { x: left, y: -top - height, width, height })
  page.pushOperators(popGraphicsState())
}

// ── Build annotated PDF bytes ────────────────────────────

export async function buildAnnotatedPdfBytes(params: BuildAnnotatedPdfParams): Promise<Uint8Array> {
  const { pdfFile, annotations, pageRotations, measurements, calibration, cropRegions } = params

  const bytes = await getPDFBytes(pdfFile)
  const doc = await PDFDocument.load(bytes)
  clearReviewData(doc)
  const lastSourceObject = doc.context.largestObjectNumber
  const pages = doc.getPages()
  const fontCache = new Map<StandardFonts, Awaited<ReturnType<typeof doc.embedFont>>>()
  const getFont = async (ff: string, annBold = false, annItalic = false) => {
    const std = resolvePdfFont(ff, annBold, annItalic)
    if (!fontCache.has(std)) fontCache.set(std, await doc.embedFont(std))
    return fontCache.get(std)!
  }

  const hidden = new Set(params.layers?.filter(layer => !layer.visible).map(layer => layer.id))
  for (const [pageStr, rot] of Object.entries(pageRotations)) {
    const page = pages[Number(pageStr) - 1]
    if (page) page.setRotation(degrees(rot))
  }

  for (const [pageStr, pageAnns] of Object.entries(annotations)) {
    const page = pages[Number(pageStr) - 1]
    if (!page || !pageAnns.length) continue
    beginOverlay(page)
    for (const ann of pageAnns) {
      if (ann.layerId && hidden.has(ann.layerId)) continue
      const { r, g, b: bv } = parseHexColor(ann.color)
      const c = rgb(r, g, bv)

      const bounds = ann.rotation && ann.type !== 'text' && ann.type !== 'callout' && ann.type !== 'imageStamp'
        ? getAnnotationBounds(ann) : null
      if (bounds) {
        const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2
        page.pushOperators(pushGraphicsState(), translate(cx, -cy), rotateDegrees(-ann.rotation!), translate(-cx, cy))
      }
      switch (ann.type) {
        case 'highlighter':
          // Text-selection highlights (rects)
          if (ann.rects && ann.rects.length > 0) {
            if (ann.strikethrough) {
              for (const rect of ann.rects) {
                const midY = rect.y + rect.h / 2
                const lineStart = toPC({ x: rect.x, y: midY })
                const lineEnd = toPC({ x: rect.x + rect.w, y: midY })
                page.drawLine({
                  start: lineStart, end: lineEnd,
                  thickness: Math.max(0.5, 1.5), color: c, opacity: ann.opacity,
                })
              }
            } else {
              for (const rect of ann.rects) {
                const tl = toPC({ x: rect.x, y: rect.y + rect.h })
                page.drawRectangle({
                  x: tl.x, y: tl.y,
                  width: rect.w, height: rect.h,
                  color: c, opacity: ann.opacity,
                })
              }
            }
          } else {
            // Freehand highlighter — export as line segments (matches canvas rendering)
            for (let i = 0; i < ann.points.length - 1; i++) {
              const s = toPC(ann.points[i])
              const e = toPC(ann.points[i + 1])
              page.drawLine({
                start: s, end: e,
                thickness: ann.strokeWidth, color: c, opacity: ann.opacity,
              })
            }
          }
          break
        case 'pencil':
          if (ann.points.length >= 3 && ann.smooth !== false) {
            // Export as SVG cubic Bézier (Catmull-Rom) for smooth curves
            const pts = ann.points
            const first = toPC(pts[0])
            const tension = 0.3
            let svgD = `M 0 0`
            for (let i = 0; i < pts.length - 1; i++) {
              const p0 = pts[Math.max(0, i - 1)]
              const p1 = pts[i]
              const p2 = pts[i + 1]
              const p3 = pts[Math.min(pts.length - 1, i + 2)]
              const cp1 = toPC({ x: p1.x + (p2.x - p0.x) * tension, y: p1.y + (p2.y - p0.y) * tension })
              const cp2 = toPC({ x: p2.x - (p3.x - p1.x) * tension, y: p2.y - (p3.y - p1.y) * tension })
              const ep = toPC(p2)
              svgD += ` C ${cp1.x - first.x} ${-(cp1.y - first.y)} ${cp2.x - first.x} ${-(cp2.y - first.y)} ${ep.x - first.x} ${-(ep.y - first.y)}`
            }
            page.drawSvgPath(svgD, {
              x: first.x, y: first.y,
              borderWidth: ann.strokeWidth, borderColor: c, borderOpacity: ann.opacity,
            })
          } else {
            // Straight segments (eraser fragments or < 3 points)
            for (let i = 0; i < ann.points.length - 1; i++) {
              const s = toPC(ann.points[i])
              const e = toPC(ann.points[i + 1])
              page.drawLine({
                start: s, end: e,
                thickness: ann.strokeWidth, color: c, opacity: ann.opacity,
              })
            }
          }
          break
        case 'line': {
          if (ann.points.length < 2) break
          const lineOpts: Record<string, unknown> = {
            start: toPC(ann.points[0]), end: toPC(ann.points[1]),
            thickness: ann.strokeWidth, color: c, opacity: ann.opacity,
          }
          if (ann.dashPattern === 'dashed') lineOpts.dashArray = [ann.strokeWidth * 3, ann.strokeWidth * 2]
          else if (ann.dashPattern === 'dotted') lineOpts.dashArray = [ann.strokeWidth, ann.strokeWidth * 2]
          page.drawLine(lineOpts as unknown as Parameters<typeof page.drawLine>[0])
          break
        }
        case 'arrow': {
          if (ann.points.length < 2) break
          const s = toPC(ann.points[0])
          const e = toPC(ann.points[1])
          const pdfAngle = Math.atan2(e.y - s.y, e.x - s.x)
          const hl = Math.min(20, Math.max(10, ann.strokeWidth * 2.5))
          const halfAngle = Math.PI / 7
          const baseX = e.x - hl * Math.cos(pdfAngle)
          const baseY = e.y - hl * Math.sin(pdfAngle)
          const lineStart = ann.arrowStart
            ? { x: s.x + hl * Math.cos(pdfAngle), y: s.y + hl * Math.sin(pdfAngle) }
            : s
          const arrowLineOpts: Record<string, unknown> = { start: lineStart, end: { x: baseX, y: baseY }, thickness: ann.strokeWidth, color: c, opacity: ann.opacity }
          if (ann.dashPattern === 'dashed') arrowLineOpts.dashArray = [ann.strokeWidth * 3, ann.strokeWidth * 2]
          else if (ann.dashPattern === 'dotted') arrowLineOpts.dashArray = [ann.strokeWidth, ann.strokeWidth * 2]
          page.drawLine(arrowLineOpts as unknown as Parameters<typeof page.drawLine>[0])
          // End arrowhead
          const lxOff = -hl * Math.cos(pdfAngle - halfAngle)
          const lyOff = hl * Math.sin(pdfAngle - halfAngle)
          const rxOff = -hl * Math.cos(pdfAngle + halfAngle)
          const ryOff = hl * Math.sin(pdfAngle + halfAngle)
          page.drawSvgPath(`M 0 0 L ${lxOff} ${lyOff} L ${rxOff} ${ryOff} Z`, {
            x: e.x, y: e.y, color: c, opacity: ann.opacity, borderWidth: 0,
          })
          // Start arrowhead (double-headed)
          if (ann.arrowStart) {
            const revAngle = pdfAngle + Math.PI
            const slxOff = -hl * Math.cos(revAngle - halfAngle)
            const slyOff = hl * Math.sin(revAngle - halfAngle)
            const srxOff = -hl * Math.cos(revAngle + halfAngle)
            const sryOff = hl * Math.sin(revAngle + halfAngle)
            page.drawSvgPath(`M 0 0 L ${slxOff} ${slyOff} L ${srxOff} ${sryOff} Z`, {
              x: s.x, y: s.y, color: c, opacity: ann.opacity, borderWidth: 0,
            })
          }
          break
        }
        case 'rectangle': {
          if (ann.points.length < 2) break
          const rw = Math.abs(ann.points[1].x - ann.points[0].x)
          const rh = Math.abs(ann.points[1].y - ann.points[0].y)
          const cr = ann.cornerRadius || 0
          const dashArr = ann.dashPattern === 'dashed' ? [ann.strokeWidth * 3, ann.strokeWidth * 2]
            : ann.dashPattern === 'dotted' ? [ann.strokeWidth, ann.strokeWidth * 2] : undefined

          let rectFillRgb: ReturnType<typeof rgb> | undefined
          if (ann.fillColor) {
            const { r: fr, g: fg, b: fb } = parseHexColor(ann.fillColor)
            rectFillRgb = rgb(fr, fg, fb)
          }

          if (cr > 0) {
            const tl = toPC({ x: Math.min(ann.points[0].x, ann.points[1].x), y: Math.min(ann.points[0].y, ann.points[1].y) })
            const clamped = Math.min(cr, rw / 2, rh / 2)
            const svgRRect = `M ${clamped} 0 L ${rw - clamped} 0 Q ${rw} 0 ${rw} ${clamped} L ${rw} ${rh - clamped} Q ${rw} ${rh} ${rw - clamped} ${rh} L ${clamped} ${rh} Q 0 ${rh} 0 ${rh - clamped} L 0 ${clamped} Q 0 0 ${clamped} 0 Z`
            const pathOpts: Record<string, unknown> = {
              x: tl.x, y: tl.y,
              borderWidth: ann.strokeWidth, borderColor: c, borderOpacity: ann.opacity,
            }
            if (rectFillRgb) { pathOpts.color = rectFillRgb; pathOpts.opacity = ann.opacity }
            if (dashArr) pathOpts.borderDashArray = dashArr
            page.drawSvgPath(svgRRect, pathOpts as Parameters<typeof page.drawSvgPath>[1])
          } else {
            const tl = toPC({ x: Math.min(ann.points[0].x, ann.points[1].x), y: Math.max(ann.points[0].y, ann.points[1].y) })
            const rectOpts: Record<string, unknown> = {
              x: tl.x, y: tl.y, width: rw, height: rh,
              borderWidth: ann.strokeWidth, borderColor: c, borderOpacity: ann.opacity,
            }
            if (rectFillRgb) { rectOpts.color = rectFillRgb; rectOpts.opacity = ann.opacity }
            if (dashArr) rectOpts.borderDashArray = dashArr
            page.drawRectangle(rectOpts as Parameters<typeof page.drawRectangle>[0])
          }
          break
        }
        case 'cloud': {
          if (ann.points.length < 3) break
          if (ann.fillColor) {
            const { r: fr, g: fg, b: fb } = parseHexColor(ann.fillColor)
            const first = toPC(ann.points[0])
            let svgD = `M ${0} ${0}`
            for (let pi = 1; pi < ann.points.length; pi++) {
              const pt = toPC(ann.points[pi])
              svgD += ` L ${pt.x - first.x} ${-(pt.y - first.y)}`
            }
            svgD += ' Z'
            page.drawSvgPath(svgD, { x: first.x, y: first.y, color: rgb(fr, fg, fb), opacity: ann.opacity, borderWidth: 0 })
          }
          {
            const firstPt = toPC(ann.points[0])
            let svgPath = `M ${0} ${0}`
            for (let ei = 0; ei < ann.points.length; ei++) {
              const edgeStart = ann.points[ei]
              const edgeEnd = ann.points[(ei + 1) % ann.points.length]
              const edgeLen = Math.hypot(edgeEnd.x - edgeStart.x, edgeEnd.y - edgeStart.y)
              const arcSz = 20
              const numBumps = Math.max(2, Math.round(edgeLen / arcSz))
              const ddx = (edgeEnd.x - edgeStart.x) / numBumps
              const ddy = (edgeEnd.y - edgeStart.y) / numBumps
              const len = Math.hypot(ddx, ddy)
              if (len === 0) continue
              const nx = (ddy / len) * arcSz * 0.4
              const ny = (-ddx / len) * arcSz * 0.4
              for (let i = 0; i < numBumps; i++) {
                const ex = edgeStart.x + ddx * (i + 1), ey = edgeStart.y + ddy * (i + 1)
                const sx = edgeStart.x + ddx * i, sy = edgeStart.y + ddy * i
                const mx = (sx + ex) / 2 + nx, my = (sy + ey) / 2 + ny
                const cp = toPC({ x: mx, y: my })
                const ep = toPC({ x: ex, y: ey })
                svgPath += ` Q ${cp.x - firstPt.x} ${-(cp.y - firstPt.y)} ${ep.x - firstPt.x} ${-(ep.y - firstPt.y)}`
              }
            }
            svgPath += ' Z'
            const cloudDash = ann.dashPattern === 'dashed' ? [ann.strokeWidth * 3, ann.strokeWidth * 2]
              : ann.dashPattern === 'dotted' ? [ann.strokeWidth, ann.strokeWidth * 2] : undefined
            const pathOpts: Record<string, unknown> = {
              x: firstPt.x, y: firstPt.y,
              borderWidth: ann.strokeWidth, borderColor: c, borderOpacity: ann.opacity,
            }
            if (cloudDash) pathOpts.borderDashArray = cloudDash
            page.drawSvgPath(svgPath, pathOpts as Parameters<typeof page.drawSvgPath>[1])
          }
          break
        }
        case 'polygon': {
          if (ann.points.length < 3) break
          const firstPoly = toPC(ann.points[0])
          let polyPath = 'M 0 0'
          for (let pi = 1; pi < ann.points.length; pi++) {
            const pt = toPC(ann.points[pi])
            polyPath += ` L ${pt.x - firstPoly.x} ${-(pt.y - firstPoly.y)}`
          }
          polyPath += ' Z'
          if (ann.fillColor) {
            const { r: fr, g: fg, b: fb } = parseHexColor(ann.fillColor)
            page.drawSvgPath(polyPath, { x: firstPoly.x, y: firstPoly.y, color: rgb(fr, fg, fb), opacity: ann.opacity, borderWidth: 0 })
          }
          const polyDash = ann.dashPattern === 'dashed' ? [ann.strokeWidth * 3, ann.strokeWidth * 2]
            : ann.dashPattern === 'dotted' ? [ann.strokeWidth, ann.strokeWidth * 2] : undefined
          const polyOpts: Record<string, unknown> = {
            x: firstPoly.x, y: firstPoly.y,
            borderWidth: ann.strokeWidth, borderColor: c, borderOpacity: ann.opacity,
          }
          if (polyDash) polyOpts.borderDashArray = polyDash
          page.drawSvgPath(polyPath, polyOpts as Parameters<typeof page.drawSvgPath>[1])
          break
        }
        case 'circle': {
          if (ann.points.length < 2) break
          const [c1, c2] = ann.points
          const center = toPC({ x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 })
          const ellipseOpts: Record<string, unknown> = {
            x: center.x, y: center.y,
            xScale: Math.abs(c2.x - c1.x) / 2,
            yScale: Math.abs(c2.y - c1.y) / 2,
            borderWidth: ann.strokeWidth, borderColor: c, borderOpacity: ann.opacity,
          }
          if (ann.fillColor) {
            const { r: fr, g: fg, b: fb } = parseHexColor(ann.fillColor)
            ellipseOpts.color = rgb(fr, fg, fb)
            ellipseOpts.opacity = ann.opacity
          }
          if (ann.dashPattern === 'dashed') ellipseOpts.borderDashArray = [ann.strokeWidth * 3, ann.strokeWidth * 2]
          else if (ann.dashPattern === 'dotted') ellipseOpts.borderDashArray = [ann.strokeWidth, ann.strokeWidth * 2]
          page.drawEllipse(ellipseOpts as Parameters<typeof page.drawEllipse>[0])
          break
        }
        case 'text':
        case 'callout': {
          if (!ann.points.length || (!ann.text && ann.type === 'text')) break
          const callout = ann.type === 'callout'
          const w = ann.width ?? 0, h = ann.height ?? 0
          const box = ann.points[0]
          const center = toPC({ x: box.x + w / 2, y: box.y + h / 2 })
          // Local origin is the box's top left. In PDF space Y points up.
          page.pushOperators(pushGraphicsState(), translate(center.x, center.y),
            rotateDegrees(-(ann.rotation ?? 0)), translate(-w / 2, h / 2))
          const fill = parseHexColor(ann.backgroundColor ?? '#ffffff')
          const border = parseHexColor(ann.borderColor ?? ann.color)
          const borderColor = rgb(border.r, border.g, border.b)
          if (callout || ann.backgroundColor) {
            page.drawRectangle({
              x: 0, y: -h, width: w, height: h,
              color: rgb(fill.r, fill.g, fill.b), opacity: callout ? 1 : 0.3,
              ...(callout ? { borderWidth: 1.5, borderColor, borderOpacity: 1 } : {}),
            })
          }
          if (callout) {
            for (const point of ann.arrows ?? []) {
              const { tip, origin, end, wings } = calloutArrow(ann, point)
              page.drawLine({
                start: { x: origin.x - box.x, y: box.y - origin.y },
                end: { x: end.x - box.x, y: box.y - end.y },
                thickness: 1.5, color: borderColor,
              })
              const head = wings.map(p => `L ${p.x} ${p.y}`).join(' ')
              page.drawSvgPath(`M 0 0 ${head} Z`,
                { x: tip.x - box.x, y: box.y - tip.y, color: borderColor, borderWidth: 0 })
            }
          }
          if (ann.text) {
            if (w && h) page.pushOperators(rectangle(0, -h, w, h), clip(), endPath())
            const font = await getFont(ann.fontFamily || 'Arial', ann.bold, ann.italic)
            const { runs, size, decorations } = textLayout(ann)
            const text = pdfText(doc, page, font, size, ann)
            for (const line of runs) {
              for (const span of line.spans) {
                await text.draw(span.text, span.x, -line.y, c, ann.opacity, span.width)
              }
              for (const dy of decorations) {
                const y = -line.y - dy
                page.drawLine({ start: { x: line.x, y }, end: { x: line.x + line.width, y },
                  thickness: Math.max(0.5, size * 0.055), color: c, opacity: ann.opacity })
              }
            }
          }
          page.pushOperators(popGraphicsState())
          break
        }
        case 'stamp': {
          if (!ann.points.length || !ann.width || !ann.height) break
          const stampX = ann.points[0].x, stampY = -ann.points[0].y - ann.height
          const stampW = ann.width, stampH = ann.height
          if (ann.backgroundColor) {
            const { r: bgr, g: bgg, b: bgb } = parseHexColor(ann.backgroundColor)
            page.drawRectangle({
              x: stampX, y: stampY, width: stampW, height: stampH,
              color: rgb(bgr, bgg, bgb), opacity: ann.opacity,
            })
          }
          for (const inset of [0, 3]) {
            page.drawRectangle({
              x: stampX + inset, y: stampY + inset, width: stampW - inset * 2, height: stampH - inset * 2,
              borderColor: c, borderWidth: 2, borderOpacity: ann.opacity,
            })
          }
          const stampFont = await getFont('Arial', true)
          const stampLabel = ann.stampType === 'DATE'
            ? (ann.text || new Date().toLocaleDateString())
            : ann.stampType || 'STAMP'
          const stampFs = Math.min(ann.height * 0.42, 18)
          const text = pdfText(doc, page, stampFont, stampFs, { bold: true })
          page.pushOperators(pushGraphicsState(), translate(stampX + stampW / 2, stampY + stampH / 2),
            rotateDegrees(0.08 * 180 / Math.PI))
          await text.draw(stampLabel, -text.width(stampLabel) / 2, -stampFs * 0.35, c, ann.opacity)
          page.pushOperators(popGraphicsState())
          break
        }
        case 'imageStamp': {
          if (!ann.imageDataUrl || ann.points.length < 2) break
          const p0 = toPC(ann.points[0])
          const p1 = toPC(ann.points[1])
          const imgX = Math.min(p0.x, p1.x)
          const imgY = Math.min(p0.y, p1.y)
          const imgW = Math.abs(p1.x - p0.x)
          const imgH = Math.abs(p1.y - p0.y)
          if (imgW <= 0 || imgH <= 0) break

          try {
            const base64 = ann.imageDataUrl.split(',')[1]
            const imgBytes = Uint8Array.from(atob(base64), c2 => c2.charCodeAt(0))
            let embeddedImg
            if (ann.imageDataUrl.includes('image/png')) {
              embeddedImg = await doc.embedPng(imgBytes)
            } else {
              try {
                embeddedImg = await doc.embedJpg(imgBytes)
              } catch {
                embeddedImg = await doc.embedPng(imgBytes)
              }
            }
            page.drawImage(embeddedImg, {
              x: imgX, y: imgY,
              width: imgW, height: imgH,
              opacity: ann.opacity,
            })
          } catch {
            page.drawRectangle({
              x: imgX, y: imgY, width: imgW, height: imgH,
              borderColor: c, borderWidth: 1.5, opacity: ann.opacity,
            })
          }
          break
        }
      }
      if (bounds) page.pushOperators(popGraphicsState())
    }
    page.pushOperators(popGraphicsState())
  }

  // Export measurements
  for (const [pageStr, pageMeas] of Object.entries(measurements)) {
    const pageNum = parseInt(pageStr)
    if (pageNum < 1 || pageNum > pages.length || !pageMeas.length) continue
    const page = pages[pageNum - 1]
    beginOverlay(page)
    const text = pdfText(doc, page, await getFont('Arial', true), 11, { bold: true })
    for (const m of pageMeas) {
      const s = toPC(m.startPt)
      const e = toPC(m.endPt)
      const pxDist = Math.hypot(m.endPt.x - m.startPt.x, m.endPt.y - m.startPt.y)

      page.drawLine({
        start: s, end: e,
        thickness: 1.5, color: rgb(0.133, 0.827, 0.933), opacity: 0.9,
        dashArray: [6, 4],
      })

      for (const pt of [s, e]) {
        page.drawCircle({
          x: pt.x, y: pt.y, size: 3,
          color: rgb(0.133, 0.827, 0.933), opacity: 0.9,
        })
      }

      let label: string
      if (calibration.pixelsPerUnit !== null) {
        const realDist = pxDist / calibration.pixelsPerUnit
        label = `${realDist.toFixed(2)} ${calibration.unit}`
      } else {
        label = `${pxDist.toFixed(1)} px`
      }
      const mid = toPC({ x: (m.startPt.x + m.endPt.x) / 2, y: (m.startPt.y + m.endPt.y) / 2 })
      const tw = text.width(label)
      const angle = Math.atan2(e.y - s.y, e.x - s.x) * 180 / Math.PI
      page.pushOperators(pushGraphicsState(), translate((s.x + e.x) / 2, (s.y + e.y) / 2),
        rotateDegrees(Math.abs(angle) > 90 ? angle + 180 : angle))
      page.drawRectangle({
        x: -tw / 2 - 6, y: -11, width: tw + 12, height: 22,
        color: rgb(0, 0.16, 0.2), opacity: 0.85,
        borderColor: rgb(0.133, 0.827, 0.933), borderWidth: 1,
      })
      await text.draw(label, -tw / 2, -4, rgb(0.133, 0.827, 0.933), 1)
      page.pushOperators(popGraphicsState())
    }
    page.pushOperators(popGraphicsState())
  }

  // Only review copies carry the sticky-note discussion.
  const extraPages = new Set([
    ...Object.keys(params.polyMeasurements), ...Object.keys(params.countGroups),
    ...Object.keys(params.review?.stickyNotes ?? {}),
  ])
  for (const key of extraPages) {
    const number = Number(key)
    const page = pages[number - 1]
    if (page) await drawExtraMarkups(doc, page, number, params)
  }

  const originalMediaBoxes: NonNullable<EmbeddedAnnotationData['originalMediaBoxes']> = {}
  // Apply crop regions
  for (const [pageStr, cropRgn] of Object.entries(cropRegions)) {
    const cropPageNum = parseInt(pageStr)
    if (cropPageNum < 1 || cropPageNum > pages.length) continue
    const cropPage = pages[cropPageNum - 1]
    const { x, y, width: cpw, height: cph } = cropPage.getCropBox()
    const cropRot = cropPage.getRotation().angle
    const blPdf = toPdfCoords({ x: cropRgn.x, y: cropRgn.y + cropRgn.h }, cpw, cph, cropRot)
    const trPdf = toPdfCoords({ x: cropRgn.x + cropRgn.w, y: cropRgn.y }, cpw, cph, cropRot)
    const minX = Math.min(blPdf.x, trPdf.x)
    const minY = Math.min(blPdf.y, trPdf.y)
    const cropW = Math.abs(trPdf.x - blPdf.x)
    const cropH = Math.abs(trPdf.y - blPdf.y)
    if (cropW > 0 && cropH > 0) {
      originalMediaBoxes[cropPageNum] = cropPage.getMediaBox()
      cropPage.setMediaBox(x + minX, y + minY, cropW, cropH)
    }
  }

  if (params.review) {
    await writeReviewData(doc, {
      version: 1, annotations, measurements, calibration, pageRotations, cropRegions,
      originalMediaBoxes, layers: params.layers, ...params.review,
      polyMeasurements: params.polyMeasurements, countGroups: params.countGroups,
    }, lastSourceObject)
  }
  return doc.save()
}

// ── Export function (build + save to disk) ────────────────

export async function exportAnnotatedPdf(params: ExportPdfParams): Promise<void> {
  const {
    setIsExporting, setExportError, addToast,
    ...buildParams
  } = params

  setIsExporting(true)
  setExportError(null)
  try {
    const pdfBytes = await buildAnnotatedPdfBytes(buildParams)
    const blob = new Blob([pdfBytes], { type: 'application/pdf' })
    const fileName = `${buildParams.pdfFile.name.replace(/\.pdf$/i, '')}-annotated.pdf`

    const pickerResult = await saveWithPicker(blob, fileName, {
      description: 'PDF Document', accept: { 'application/pdf': ['.pdf'] },
    })
    if (pickerResult === 'cancelled') return
    if (pickerResult === 'fallback') downloadBlob(blob, fileName)
    addToast({ type: 'success', message: 'PDF exported' })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown error'
    setExportError(`Export failed: ${msg}`)
  } finally {
    setIsExporting(false)
  }
}
