import { useRef } from 'react'
import type { Point } from './types.ts'

interface Props {
  points: Point[]
  zoom: number
  selected: number | null
  select: (index: number) => void
  toPoint: (event: React.PointerEvent) => Point
  move: (points: Point[], final: boolean) => void
  remove: (index: number) => void
}

export function ArrowHandles({ points, zoom, selected, select, toPoint, move, remove }: Props) {
  const drag = useRef<{ start: Point; origin: Point; id: number } | null>(null)
  return points.map((tip, index) => {
    const replace = (point: Point, final: boolean) => move(points.map((p, i) => i === index ? point : p), final)
    const position = (e: React.PointerEvent) => {
      const state = drag.current!
      const pt = toPoint(e)
      return { x: state.origin.x + pt.x - state.start.x, y: state.origin.y + pt.y - state.start.y }
    }
    return <button key={index} data-text-controls type="button" className="mt-arrow-handle"
      aria-label={`Move arrow ${index + 1}`} aria-pressed={selected === index} title="Drag to point at a detail"
      style={{ left: tip.x, top: tip.y, transform: `translate(-50%, -50%) scale(${1 / zoom})` }}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { start: toPoint(e), origin: tip, id: e.pointerId }
        select(index)
      }}
      onPointerMove={e => {
        if (drag.current?.id === e.pointerId) replace(position(e), false)
      }}
      onPointerCancel={e => {
        if (drag.current?.id !== e.pointerId) return
        replace(drag.current.origin, false)
        drag.current = null
      }}
      onPointerUp={e => {
        if (drag.current?.id !== e.pointerId) return
        const pt = position(e)
        const { origin } = drag.current
        drag.current = null
        if (pt.x !== origin.x || pt.y !== origin.y || tip.x !== pt.x || tip.y !== pt.y) replace(pt, true)
      }}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); remove(index); return }
        if (!e.key.startsWith('Arrow')) return
        e.preventDefault()
        select(index)
        const d = e.shiftKey ? 10 : 1
        replace({ x: tip.x + (e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0),
          y: tip.y + (e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0) }, true)
      }}>
      <span />
    </button>
  })
}
