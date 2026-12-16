import type { Annotation, Point } from './types.ts'
import { DEFAULT_TEXTBOX_H, DEFAULT_TEXTBOX_W } from './types.ts'
import { wrapText } from './geometry.ts'
import type { TextDragState } from './usePdfAnnotateState.ts'

export type PageSize = { width: number; height: number }

export function placeTextBox(start: Point, end: Point, page: PageSize) {
  const w = Math.abs(end.x - start.x), h = Math.abs(end.y - start.y)
  const width = Math.min(page.width, w > 20 ? Math.max(40, w) : DEFAULT_TEXTBOX_W)
  const height = Math.min(page.height, h > 20 ? h : DEFAULT_TEXTBOX_H)
  const x = Math.min(page.width - width, w > 20 ? Math.min(start.x, end.x) : start.x)
  const y = Math.min(page.height - height, h > 20 ? Math.min(start.y, end.y) : start.y)
  return { points: [{ x, y }], width, height }
}

export function listText(text: string, type: Annotation['listType']) {
  if (!type || type === 'none') return text
  return text.split('\n').map((line, i) => !line.trim() ? line :
    (type === 'bullet' ? '•  ' : `${i + 1}.  `) + line).join('\n')
}

let measureContext: CanvasRenderingContext2D | null = null

export function fitTextBox(ann: Annotation, page: PageSize, minimum = ann.height ?? DEFAULT_TEXTBOX_H): Annotation {
  if (!ann.width || !ann.points.length) return ann
  const needed = textLayout(ann).height
  const height = Math.min(page.height, Math.max(minimum, needed))
  const origin = ann.points[0]
  const x = Math.max(0, Math.min(page.width - ann.width, origin.x))
  const y = Math.max(0, Math.min(page.height - height, origin.y))
  return { ...ann, height, points: [{ x, y }] }
}

export function dragTextBox(ann: Annotation, drag: TextDragState, pt: Point, page: PageSize): Annotation {
  const { mode, origWidth: w, origHeight: h, origPoints: [origin] } = drag
  const dx = pt.x - drag.startPt.x, dy = pt.y - drag.startPt.y
  if (mode === 'move') {
    const x = Math.max(0, Math.min(page.width - w, origin.x + dx))
    const y = Math.max(0, Math.min(page.height - h, origin.y + dy))
    // Callout tips stay anchored to the feature being described.
    return { ...ann, points: [{ x, y }] }
  }
  const x = mode.includes('w') ? Math.max(0, Math.min(origin.x + w - 40, origin.x + dx)) : origin.x
  const y = mode.includes('n') ? Math.max(0, Math.min(origin.y + h - 20, origin.y + dy)) : origin.y
  const width = mode.includes('e') ? Math.max(40, w + dx) : origin.x + w - x
  const height = mode.includes('s') ? Math.max(20, h + dy) : origin.y + h - y
  return fitTextBox({ ...ann, points: [{ x, y }], width: Math.min(page.width - x, width) }, page,
    Math.min(page.height - y, height))
}

export function nextArrow(ann: Annotation, page: PageSize): Point {
  const { x, y } = ann.points[0]
  const w = ann.width!, h = ann.height!
  const length = Math.max(60, Math.min(150, w * 0.5))
  const clamp = (value: number, max: number) => Math.max(5, Math.min(value, max - 5))
  const options = [
    { x: x - length, y: y + h + length * 0.6 },
    { x: x + w + length, y: y + h + length * 0.6 },
    { x: x - length, y: y - length * 0.6 },
    { x: x + w + length, y: y - length * 0.6 },
    { x: x + w / 2, y: y - length },
    { x: x + w / 2, y: y + h + length },
  ].map(p => ({ x: clamp(p.x, page.width), y: clamp(p.y, page.height) }))
  const distance = (p: Point) => Math.min(
    Math.hypot(Math.max(0, x - p.x, p.x - x - w), Math.max(0, y - p.y, p.y - y - h)),
    ...(ann.arrows ?? []).map(a => Math.hypot(a.x - p.x, a.y - p.y)),
  )
  return options.sort((a, b) => distance(b) - distance(a))[0]
}

export function textFont(ann: Annotation) {
  const size = (ann.fontSize || (ann.type === 'callout' ? 14 : 16)) * (ann.superscript || ann.subscript ? 0.6 : 1)
  const css = `${ann.italic ? 'italic ' : ''}${ann.bold ? 'bold ' : ''}${size}px "${ann.fontFamily || 'Arial'}", sans-serif`
  return { size, css }
}

/** Browser and PDF share line breaks, baselines, justification, and decorations.
 * All measurements are in page units, independent of zoom and device scale. */
const layouts = new WeakMap<Annotation, ReturnType<typeof measureTextLayout>>()
export function textLayout(ann: Annotation) {
  const saved = layouts.get(ann)
  if (saved) return saved
  const layout = measureTextLayout(ann)
  layouts.set(ann, layout)
  return layout
}

function measureTextLayout(ann: Annotation) {
  const { size, css } = textFont(ann)
  const padding = ann.type === 'callout' ? 4 : 0
  const available = Math.max(1, (ann.width || Infinity) - padding * 2)
  if (!measureContext && typeof document !== 'undefined') measureContext = document.createElement('canvas').getContext('2d')
  const ctx = measureContext
  if (ctx) ctx.font = css
  const measure = (s: string) => ctx ? ctx.measureText(s).width : s.length * size * 0.6
  const metrics = ctx?.measureText('Mg')
  const lineHeight = (ann.fontSize || (ann.type === 'callout' ? 14 : 16)) * (ann.lineHeight || 1.3)
  const shift = ann.superscript ? 0 : ann.subscript ? lineHeight - size * 1.3 : (lineHeight - size * 1.3) / 2
  const baseline = padding + shift + (size * 1.3 + (metrics?.fontBoundingBoxAscent ?? size * 0.9)
    - (metrics?.fontBoundingBoxDescent ?? size * 0.22)) / 2
  const lines = listText(ann.text ?? '', ann.listType).split('\n').flatMap(paragraph => {
    const wrapped = wrapText(paragraph, available, size, ann.bold, measure)
    return wrapped.map((line, index) => ({ line, justify: ann.textAlign === 'justify' && index < wrapped.length - 1 }))
  })
  const runs = lines.map(({ line, justify }, i) => {
    const width = measure(line)
    const y = baseline + i * lineHeight
    if (justify && line.includes(' ')) {
      const words = line.split(' ').map(text => ({ text, width: measure(text) }))
      const space = (available - words.reduce((s, w) => s + w.width, 0)) / (words.length - 1)
      let x = padding
      const spans = words.map(word => {
        const span = { ...word, x }
        x += word.width + space
        return span
      })
      return { y, x: padding, width: available, spans }
    }
    const free = Number.isFinite(available) ? available - width : 0
    const x = padding + (ann.textAlign === 'center' ? free / 2 : ann.textAlign === 'right' ? free : 0)
    return { y, x, width, spans: [{ text: line, x, width }] }
  })
  const decorations = []
  if (ann.underline) decorations.push(size * 0.12)
  if (ann.strikethrough) decorations.push(-size * 0.32)
  return { size, css, runs, decorations, height: Math.ceil(lines.length * lineHeight + padding * 2 + 2) }
}
