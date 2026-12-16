import { textLayout } from './textLayout.ts'
import type { Point, Annotation, CalibrationState, Measurement } from './types.ts'
import { HANDLE_SIZE } from './types.ts'
import { calloutArrow, getHandles, getAnnotationBounds } from './geometry.ts'
import { getStroke } from 'perfect-freehand'

// ── Cloud drawing helper ─────────────────────────────

export function drawCloudEdge(
  ctx: CanvasRenderingContext2D,
  ax: number, ay: number, bx: number, by: number,
  arcSize: number,
) {
  const edgeLen = Math.hypot(bx - ax, by - ay)
  const numBumps = Math.max(2, Math.round(edgeLen / arcSize))
  const dx = (bx - ax) / numBumps
  const dy = (by - ay) / numBumps
  const len = Math.hypot(dx, dy)
  if (len === 0) return
  const nx = (dy / len) * arcSize * 0.4
  const ny = (-dx / len) * arcSize * 0.4

  for (let i = 0; i < numBumps; i++) {
    const sx = ax + dx * i
    const sy = ay + dy * i
    const ex = ax + dx * (i + 1)
    const ey = ay + dy * (i + 1)
    const mx = (sx + ex) / 2 + nx
    const my = (sy + ey) / 2 + ny
    ctx.quadraticCurveTo(mx, my, ex, ey)
  }
}

// ── Catmull-Rom path smoothing ───────────────────────

export function drawSmoothPath(ctx: CanvasRenderingContext2D, pts: Point[], scale: number) {
  if (pts.length === 0) return
  if (pts.length < 3) {
    ctx.beginPath()
    ctx.moveTo(pts[0].x * scale, pts[0].y * scale)
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x * scale, pts[i].y * scale)
    ctx.stroke()
    return
  }

  const tension = 0.3
  ctx.beginPath()
  ctx.moveTo(pts[0].x * scale, pts[0].y * scale)

  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]

    const cp1x = (p1.x + (p2.x - p0.x) * tension) * scale
    const cp1y = (p1.y + (p2.y - p0.y) * tension) * scale
    const cp2x = (p2.x - (p3.x - p1.x) * tension) * scale
    const cp2y = (p2.y - (p3.y - p1.y) * tension) * scale

    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x * scale, p2.y * scale)
  }
  ctx.stroke()
}

// ── Freehand stroke rendering (shared by live + committed) ──

// Cache only committed paths. The annotation is immutable and the cache
// retains at most one scale per stroke, even after repeated zoom changes.
const inkPaths = new WeakMap<Annotation, { scale: number; path: Path2D }>()

function freehandPath(points: Array<[number, number, number]>, size: number, simulatePressure: boolean, last: boolean) {
  const strokeOutline = getStroke(points, {
    size,
    thinning: 0.5,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure,
    last,
  })

  const path = new Path2D()
  if (!strokeOutline.length) return path
  path.moveTo(strokeOutline[0][0], strokeOutline[0][1])
  for (let i = 1; i < strokeOutline.length; i++) path.lineTo(strokeOutline[i][0], strokeOutline[i][1])
  path.closePath()
  return path
}

export function drawInk(ctx: CanvasRenderingContext2D, points: Point[], pressure: number[] | undefined,
  scale: number, strokeWidth: number, highlighter: boolean, committed?: Annotation) {
  if (points.length < 2) return
  const cached = committed && inkPaths.get(committed)
  let path = cached?.scale === scale ? cached.path : undefined
  if (!path) {
    if (highlighter) {
      path = new Path2D()
      path.moveTo(points[0].x * scale, points[0].y * scale)
      for (let i = 1; i < points.length; i++) path.lineTo(points[i].x * scale, points[i].y * scale)
    } else {
      const input = points.map((p, i): [number, number, number] => [p.x * scale, p.y * scale, pressure?.[i] ?? 0.5])
      path = freehandPath(input, strokeWidth * scale * 2, !pressure?.some(p => p !== 0.5 && p !== 0), !!committed)
    }
    if (committed) inkPaths.set(committed, { scale, path })
  }
  if (highlighter) {
    // A single stroke composites once, even at self-intersections.
    ctx.lineWidth = strokeWidth * scale
    ctx.lineCap = 'butt'
    ctx.lineJoin = 'bevel'
    ctx.setLineDash([])
    ctx.stroke(path)
  } else {
    ctx.fill(path)
  }
}

// ── Canvas drawing ─────────────────────────────────────

export function drawAnnotation(ctx: CanvasRenderingContext2D, ann: Annotation, scale: number) {
  const pts = ann.points
  ctx.save()
  ctx.globalAlpha = ann.opacity
  ctx.strokeStyle = ann.color
  ctx.fillStyle = ann.color
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = ann.strokeWidth * scale

  // Dash pattern
  if (ann.dashPattern === 'dashed') ctx.setLineDash([ann.strokeWidth * scale * 3, ann.strokeWidth * scale * 2])
  else if (ann.dashPattern === 'dotted') ctx.setLineDash([ann.strokeWidth * scale, ann.strokeWidth * scale * 2])

  // Apply rotation transform for non-text/callout types (those types handle rotation internally)
  let appliedGeneralRotation = false
  if (ann.rotation && ann.type !== 'text' && ann.type !== 'callout') {
    const rBounds = getAnnotationBounds(ann)
    if (rBounds) {
      const cx = (rBounds.x + rBounds.w / 2) * scale
      const cy = (rBounds.y + rBounds.h / 2) * scale
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate((ann.rotation * Math.PI) / 180)
      ctx.translate(-cx, -cy)
      appliedGeneralRotation = true
    }
  }

  switch (ann.type) {
    case 'highlighter': {
      // Text-selection-based highlights (rects) — use multiply to blend with PDF text
      if (ann.rects && ann.rects.length > 0) {
        ctx.globalCompositeOperation = 'multiply'
        if (ann.strikethrough) {
          ctx.beginPath()
          ctx.strokeStyle = ann.color
          ctx.lineWidth = Math.max(1, 2 * scale)
          for (const r of ann.rects) {
            const midY = (r.y + r.h / 2) * scale
            ctx.moveTo(r.x * scale, midY)
            ctx.lineTo((r.x + r.w) * scale, midY)
          }
          ctx.stroke()
        } else {
          for (const r of ann.rects) {
            ctx.fillRect(r.x * scale, r.y * scale, r.w * scale, r.h * scale)
          }
        }
        break
      }
      drawInk(ctx, pts, undefined, scale, ann.strokeWidth, true, ann)
      break
    }
    case 'pencil': {
      if (pts.length < 2) break
      if (ann.smooth === false) {
        ctx.beginPath()
        ctx.moveTo(pts[0].x * scale, pts[0].y * scale)
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x * scale, pts[i].y * scale)
        ctx.stroke()
      } else if (ann.pressure && ann.pressure.length === pts.length) {
        drawInk(ctx, pts, ann.pressure, scale, ann.strokeWidth, false, ann)
      } else {
        drawSmoothPath(ctx, pts, scale)
      }
      break
    }
    case 'line': {
      if (pts.length < 2) break
      ctx.beginPath()
      ctx.moveTo(pts[0].x * scale, pts[0].y * scale)
      ctx.lineTo(pts[1].x * scale, pts[1].y * scale)
      ctx.stroke()
      break
    }
    case 'arrow': {
      if (pts.length < 2) break
      const asx = pts[0].x * scale, asy = pts[0].y * scale
      const aex = pts[1].x * scale, aey = pts[1].y * scale
      const aAngle = Math.atan2(aey - asy, aex - asx)
      const ahl = Math.min(28, Math.max(14, ann.strokeWidth * scale * 2.5))
      const aHalfAngle = Math.PI / 7
      let lineStartX = asx, lineStartY = asy
      const lineEndX = aex - ahl * Math.cos(aAngle)
      const lineEndY = aey - ahl * Math.sin(aAngle)
      if (ann.arrowStart) {
        lineStartX = asx + ahl * Math.cos(aAngle)
        lineStartY = asy + ahl * Math.sin(aAngle)
        const sAngle = aAngle + Math.PI
        ctx.beginPath()
        ctx.moveTo(asx, asy)
        ctx.lineTo(asx - ahl * Math.cos(sAngle - aHalfAngle), asy - ahl * Math.sin(sAngle - aHalfAngle))
        ctx.lineTo(asx - ahl * Math.cos(sAngle + aHalfAngle), asy - ahl * Math.sin(sAngle + aHalfAngle))
        ctx.closePath(); ctx.fill()
      }
      ctx.beginPath(); ctx.moveTo(lineStartX, lineStartY); ctx.lineTo(lineEndX, lineEndY); ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(aex, aey)
      ctx.lineTo(aex - ahl * Math.cos(aAngle - aHalfAngle), aey - ahl * Math.sin(aAngle - aHalfAngle))
      ctx.lineTo(aex - ahl * Math.cos(aAngle + aHalfAngle), aey - ahl * Math.sin(aAngle + aHalfAngle))
      ctx.closePath(); ctx.fill()
      break
    }
    case 'rectangle': {
      if (pts.length < 2) break
      const rx = Math.min(pts[0].x, pts[1].x) * scale
      const ry = Math.min(pts[0].y, pts[1].y) * scale
      const rw = Math.abs(pts[1].x - pts[0].x) * scale
      const rh = Math.abs(pts[1].y - pts[0].y) * scale
      const cr = (ann.cornerRadius || 0) * scale
      if (cr > 0) {
        ctx.beginPath()
        ctx.roundRect(rx, ry, rw, rh, cr)
        if (ann.fillColor) { ctx.fillStyle = ann.fillColor; ctx.fill() }
        ctx.stroke()
      } else {
        if (ann.fillColor) { ctx.fillStyle = ann.fillColor; ctx.fillRect(rx, ry, rw, rh) }
        ctx.strokeRect(rx, ry, rw, rh)
      }
      break
    }
    case 'cloud': {
      if (pts.length < 3) break
      const arcSize = 20 * scale
      ctx.beginPath()
      ctx.moveTo(pts[0].x * scale, pts[0].y * scale)
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]
        const b = pts[(i + 1) % pts.length]
        drawCloudEdge(ctx, a.x * scale, a.y * scale, b.x * scale, b.y * scale, arcSize)
      }
      ctx.closePath()
      if (ann.fillColor) { ctx.fillStyle = ann.fillColor; ctx.fill() }
      ctx.stroke()
      break
    }
    case 'polygon': {
      if (pts.length < 3) break
      ctx.beginPath()
      ctx.moveTo(pts[0].x * scale, pts[0].y * scale)
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x * scale, pts[i].y * scale)
      }
      ctx.closePath()
      if (ann.fillColor) { ctx.fillStyle = ann.fillColor; ctx.fill() }
      ctx.stroke()
      break
    }
    case 'imageStamp': {
      // Image stamps are rendered via cached HTMLImageElement in the main component
      // The drawAnnotation function draws a placeholder border if the image isn't loaded yet
      if (pts.length < 2) break
      const isx = Math.min(pts[0].x, pts[1].x) * scale
      const isy = Math.min(pts[0].y, pts[1].y) * scale
      const isw = Math.abs(pts[1].x - pts[0].x) * scale
      const ish = Math.abs(pts[1].y - pts[0].y) * scale
      if (isw > 0 && ish > 0) {
        ctx.strokeStyle = ann.color
        ctx.lineWidth = 1 * scale
        ctx.setLineDash([4 * scale, 4 * scale])
        ctx.strokeRect(isx, isy, isw, ish)
        ctx.setLineDash([])
      }
      break
    }
    case 'circle': {
      if (pts.length < 2) break
      const ecx = ((pts[0].x + pts[1].x) / 2) * scale
      const ecy = ((pts[0].y + pts[1].y) / 2) * scale
      const erx = (Math.abs(pts[1].x - pts[0].x) / 2) * scale
      const ery = (Math.abs(pts[1].y - pts[0].y) / 2) * scale
      if (erx > 0 && ery > 0) {
        ctx.beginPath(); ctx.ellipse(ecx, ecy, erx, ery, 0, 0, Math.PI * 2)
        if (ann.fillColor) { ctx.fillStyle = ann.fillColor; ctx.fill() }
        ctx.stroke()
      }
      break
    }
    case 'text':
    case 'callout': {
      if (!pts.length) break
      const callout = ann.type === 'callout'
      const { x, y } = pts[0]
      const w = ann.width || 0, h = ann.height || 0
      const border = ann.borderColor ?? ann.color
      ctx.scale(scale, scale)
      if (ann.rotation) {
        ctx.translate(x + w / 2, y + h / 2)
        ctx.rotate(ann.rotation * Math.PI / 180)
        ctx.translate(-x - w / 2, -y - h / 2)
      }
      if (callout || ann.backgroundColor) {
        ctx.globalAlpha = callout ? 1 : 0.3
        ctx.fillStyle = ann.backgroundColor ?? '#ffffff'
        ctx.fillRect(x, y, w, h)
      }
      if (callout) {
        ctx.strokeStyle = ctx.fillStyle = border
        ctx.lineWidth = 1.5
        ctx.strokeRect(x, y, w, h)
        for (const point of ann.arrows ?? []) {
          const { tip, origin, end, wings } = calloutArrow(ann, point)
          ctx.beginPath()
          ctx.moveTo(origin.x, origin.y)
          ctx.lineTo(end.x, end.y)
          ctx.stroke()
          ctx.beginPath()
          ctx.moveTo(tip.x, tip.y)
          for (const wing of wings) ctx.lineTo(tip.x + wing.x, tip.y + wing.y)
          ctx.closePath()
          ctx.fill()
        }
      }
      if (!ann.text) break
      const { css, size, runs, decorations } = textLayout(ann)
      ctx.font = css
      ctx.textBaseline = 'alphabetic'
      ctx.strokeStyle = ctx.fillStyle = ann.color
      ctx.lineWidth = Math.max(0.5, size * 0.055)
      ctx.globalAlpha = ann.opacity
      if (w && h) {
        ctx.beginPath()
        ctx.rect(x, y, w, h)
        ctx.clip()
      }
      for (const line of runs) {
        for (const span of line.spans) ctx.fillText(span.text, x + span.x, y + line.y)
        for (const dy of decorations) {
          ctx.beginPath()
          ctx.moveTo(x + line.x, y + line.y + dy)
          ctx.lineTo(x + line.x + line.width, y + line.y + dy)
          ctx.stroke()
        }
      }
      break
    }
    case 'stamp': {
      if (!pts.length || !ann.width || !ann.height) break
      const sx = pts[0].x * scale, sy = pts[0].y * scale
      const sw = ann.width * scale, sh = ann.height * scale
      ctx.save()
      if (ann.backgroundColor) {
        ctx.fillStyle = ann.backgroundColor
        ctx.globalAlpha = ann.opacity
        ctx.fillRect(sx, sy, sw, sh)
      }
      ctx.globalAlpha = ann.opacity
      ctx.strokeStyle = ann.color
      ctx.lineWidth = 2 * scale
      ctx.setLineDash([])
      ctx.strokeRect(sx, sy, sw, sh)
      // Inner border
      ctx.strokeRect(sx + 3 * scale, sy + 3 * scale, sw - 6 * scale, sh - 6 * scale)
      // Text label — DATE stamp shows the current locale date
      const stampLabel = ann.stampType === 'DATE'
        ? (ann.text || new Date().toLocaleDateString())
        : ann.stampType || 'STAMP'
      const targetFs = Math.min(sh * 0.42, 18 * scale)
      ctx.font = `bold ${targetFs}px Arial, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = ann.color
      ctx.save()
      ctx.translate(sx + sw / 2, sy + sh / 2)
      ctx.rotate(-0.08)
      ctx.fillText(stampLabel, 0, 0)
      ctx.restore()
      ctx.restore()
      break
    }
  }
  if (appliedGeneralRotation) ctx.restore()
  ctx.restore()
}

// ── Selection UI drawing ────────────────────────────────

export function drawSelectionUI(ctx: CanvasRenderingContext2D, ann: Annotation, scale: number, showHandles = true) {
  const bounds = getAnnotationBounds(ann)
  if (!bounds) return

  const sx = bounds.x * scale, sy = bounds.y * scale
  const sw = bounds.w * scale, sh = bounds.h * scale

  ctx.save()
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.6)'
  ctx.lineWidth = 1.5
  ctx.setLineDash([4, 3])
  ctx.strokeRect(sx, sy, sw, sh)
  ctx.setLineDash([])

  if (showHandles) {
    // Polished resize handles: 8x8 white squares with teal border
    const hs = 4 // half-size = 4px → 8px total
    if (ann.type === 'text' || ann.type === 'callout') {
      const handles = getHandles(sx, sy, sw, sh)
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.8)'
      ctx.lineWidth = 1.5
      for (const h of handles) {
        ctx.fillRect(h.x - hs, h.y - hs, hs * 2, hs * 2)
        ctx.strokeRect(h.x - hs, h.y - hs, hs * 2, hs * 2)
      }
    } else if (ann.type === 'line' || ann.type === 'arrow') {
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.8)'
      ctx.lineWidth = 1.5
      for (const p of ann.points.slice(0, 2)) {
        ctx.beginPath()
        ctx.arc(p.x * scale, p.y * scale, hs + 1, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
    }

    // Rotation handle — circle above top-center connected by a thin line
    const rotTopCenterX = sx + sw / 2
    const ROT_LINE_LEN = 24    // fixed canvas pixels
    const ROT_HANDLE_R = 5     // fixed canvas pixels
    const rotHandleY = sy - ROT_LINE_LEN

    // Connecting line
    ctx.beginPath()
    ctx.moveTo(rotTopCenterX, sy)
    ctx.lineTo(rotTopCenterX, rotHandleY)
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.6)'
    ctx.lineWidth = 1
    ctx.setLineDash([])
    ctx.stroke()

    // Circle handle
    ctx.beginPath()
    ctx.arc(rotTopCenterX, rotHandleY, ROT_HANDLE_R, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(34, 211, 238, 0.8)'
    ctx.fill()
    ctx.strokeStyle = 'white'
    ctx.lineWidth = 1
    ctx.stroke()
  }
  ctx.restore()
}

// ── Measurement drawing ────────────────────────────────

export function drawMeasurement(
  ctx: CanvasRenderingContext2D,
  m: Measurement,
  scale: number,
  calibration: CalibrationState,
  isSelected: boolean,
) {
  const sx = m.startPt.x * scale
  const sy = m.startPt.y * scale
  const ex = m.endPt.x * scale
  const ey = m.endPt.y * scale
  const pxDist = Math.hypot(m.endPt.x - m.startPt.x, m.endPt.y - m.startPt.y)

  ctx.save()

  ctx.strokeStyle = isSelected ? '#06B6D4' : '#22D3EE'
  ctx.lineWidth = isSelected ? 2.5 : 1.5
  ctx.setLineDash([6, 4])
  ctx.beginPath()
  ctx.moveTo(sx, sy)
  ctx.lineTo(ex, ey)
  ctx.stroke()
  ctx.setLineDash([])

  ctx.fillStyle = isSelected ? '#06B6D4' : '#22D3EE'
  for (const [px, py] of [[sx, sy], [ex, ey]] as const) {
    ctx.beginPath()
    ctx.arc(px, py, isSelected ? 5 : 4, 0, Math.PI * 2)
    ctx.fill()
  }

  const mx = (sx + ex) / 2
  const my = (sy + ey) / 2
  const angle = Math.atan2(ey - sy, ex - sx)
  const textAngle = (angle > Math.PI / 2 || angle < -Math.PI / 2)
    ? angle + Math.PI
    : angle

  let label: string
  if (calibration.pixelsPerUnit !== null) {
    const realDist = pxDist / calibration.pixelsPerUnit
    label = `${realDist.toFixed(2)} ${calibration.unit}`
  } else {
    label = `${pxDist.toFixed(1)} px`
  }

  ctx.save()
  ctx.translate(mx, my)
  ctx.rotate(textAngle)

  ctx.font = `600 11px system-ui, sans-serif`
  const metrics = ctx.measureText(label)
  const padX = 6
  const padY = 3
  const tw = metrics.width + padX * 2
  const th = 16 + padY * 2

  const radius = th / 2
  ctx.fillStyle = isSelected ? 'rgba(6, 182, 212, 0.95)' : 'rgba(0, 40, 50, 0.85)'
  ctx.beginPath()
  ctx.roundRect(-tw / 2, -th / 2, tw, th, radius)
  ctx.fill()

  ctx.strokeStyle = isSelected ? '#06B6D4' : '#22D3EE'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(-tw / 2, -th / 2, tw, th, radius)
  ctx.stroke()

  ctx.fillStyle = isSelected ? '#ffffff' : '#22D3EE'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, 0, 0)

  ctx.restore()
  ctx.restore()
}
