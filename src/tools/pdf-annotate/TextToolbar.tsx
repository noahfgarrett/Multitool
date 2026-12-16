import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowUpRight, Bold, Check,
  ChevronDown, CircleSlash, Italic, List, ListOrdered, MessageSquare, MoreHorizontal,
  PaintBucket, Pencil, Square, Strikethrough, Subscript, Superscript, Type, Underline, X,
} from 'lucide-react'
import { FONT_FAMILIES, type Annotation } from './types.ts'
import './textTools.css'

type Format = Pick<Annotation, 'color' | 'opacity' | 'fontFamily' | 'fontSize' | 'lineHeight' |
  'textAlign' | 'bold' | 'italic' | 'underline' | 'strikethrough' | 'subscript' | 'superscript' |
  'listType' | 'backgroundColor' | 'borderColor'>

interface Props {
  callout: boolean
  format: Format
  editing: boolean
  selected: boolean
  arrowCount: number
  onFormat: (patch: Partial<Format>) => void
  onDone: () => void
  onEdit: () => void
  onAddArrow: () => void
  onRemoveArrow: () => void
  refocus: () => void
}

const sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64, 72, 96]
const palette = ['#000000', '#475569', '#94A3B8', '#FFFFFF', '#991B1B', '#EF4444', '#F97316', '#FACC15',
  '#FEF3C7', '#FCE7F3', '#DBEAFE', '#CCFBF1', '#16A34A', '#0F766E', '#2563EB', '#7C3AED']
const alignments = [['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight], ['justify', AlignJustify]] as const
const colors = { color: 'Text', backgroundColor: 'Fill', borderColor: 'Border' } as const
type ColorKey = keyof typeof colors

export function TextToolbar({ callout, format: f, selected, editing, arrowCount, onFormat, onDone,
  onEdit, onAddArrow, onRemoveArrow, refocus }: Props) {
  const bar = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [panel, setPanel] = useState<'more' | 'colors' | null>(null)
  const [left, setLeft] = useState(0)
  const [channel, setChannel] = useState<ColorKey>('color')
  const touch = typeof window !== 'undefined' && window.matchMedia('(any-pointer: coarse)').matches
  const compact = width < (touch ? 850 : 790)
  const small = width < 520
  const expanded = width >= (touch ? 1180 : 1070)
  const label = callout ? 'Callout' : 'Text'
  const modeIcon = callout ? <MessageSquare /> : <Type />
  const size = f.fontSize ?? 16
  const fill = f.backgroundColor ?? (callout ? '#FFFFFF' : undefined)
  const border = f.borderColor ?? f.color
  const swatch = channel === 'backgroundColor' ? fill : channel === 'borderColor' ? border : f.color

  useLayoutEffect(() => {
    const el = bar.current!
    const measure = () => { setWidth(el.clientWidth); setPanel(null) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => { setPanel(null) }, [callout, editing, selected])
  useEffect(() => {
    if (!panel) return
    function close(e: PointerEvent) {
      if (!bar.current?.contains(e.target as Node)) setPanel(null)
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setPanel(null)
      refocus()
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape, true)
    }
  }, [panel, refocus])

  function togglePanel(button: HTMLElement, next: typeof panel, key?: ColorKey) {
    const anchor = button.getBoundingClientRect()
    const origin = bar.current!.getBoundingClientRect()
    setLeft(Math.max(0, Math.min(origin.width - 296, anchor.left - origin.left + anchor.width / 2 - 148)))
    if (key) setChannel(key)
    setPanel(panel === next && (!key || key === channel) ? null : next)
  }
  function apply(patch: Partial<Format>) {
    onFormat(patch)
    if (!panel) refocus()
  }
  function button(title: string, icon: ReactNode, active: boolean, patch: Partial<Format>) {
    return <button key={title} type="button" title={title} aria-label={title} aria-pressed={active}
      onClick={() => apply(patch)}>{icon}</button>
  }
  const family = <select aria-label="Font family" title="Font family" className="mt-text-family"
    style={{ fontFamily: f.fontFamily }} value={f.fontFamily || 'Arial'}
    onChange={e => apply({ fontFamily: e.target.value })}>
    {FONT_FAMILIES.map(name => <option key={name} style={{ fontFamily: name }}>{name}</option>)}
  </select>
  const spacing = <select aria-label="Line spacing" title="Line spacing" value={f.lineHeight ?? 1.3}
    onChange={e => apply({ lineHeight: Number(e.target.value) })}>
    {[1, 1.15, 1.3, 1.5, 2, 2.5, 3].map(n => <option key={n} value={n}>{n}×</option>)}
  </select>
  const basic = <>
    {button('Bold (Ctrl+B)', <Bold />, !!f.bold, { bold: !f.bold })}
    {button('Italic (Ctrl+I)', <Italic />, !!f.italic, { italic: !f.italic })}
    {button('Underline (Ctrl+U)', <Underline />, !!f.underline, { underline: !f.underline })}
    {button('Strikethrough (Ctrl+Shift+X)', <Strikethrough />, !!f.strikethrough, { strikethrough: !f.strikethrough })}
  </>
  const alignment = alignments.map(([align, Icon]) => button(
    align === 'justify' ? 'Justify' : 'Align ' + align[0].toUpperCase() + align.slice(1),
    <Icon />, (f.textAlign ?? 'left') === align, { textAlign: align }))
  const lists = <>
    {button('Bulleted list', <List />, f.listType === 'bullet', { listType: f.listType === 'bullet' ? 'none' : 'bullet' })}
    {button('Numbered list', <ListOrdered />, f.listType === 'numbered', { listType: f.listType === 'numbered' ? 'none' : 'numbered' })}
  </>
  const add = <button type="button" title="Add arrow" aria-label="Add arrow" className="mt-text-add" onClick={() => {
    setPanel(null); onAddArrow(); refocus()
  }}><ArrowUpRight />{!compact && 'Add arrow'}</button>
  const remove = <button type="button" aria-label="Remove arrow" title="Remove selected or last arrow" onClick={() => {
    onRemoveArrow(); refocus()
  }}><X />{small && 'Remove arrow'}</button>
  const colorButton = (key: ColorKey, icon: ReactNode, value?: string) =>
    <button type="button" title={colors[key] + ' color'} aria-label={colors[key] + ' color'}
      aria-expanded={panel === 'colors' && channel === key} className="mt-text-swatch"
      onClick={e => togglePanel(e.currentTarget, 'colors', key)}>
      {icon}<span style={{ background: value }} />{key === 'color' && <ChevronDown size={11} />}
    </button>

  return <div ref={bar} className="mt-text-bar" data-text-controls role="toolbar" aria-label={label + ' formatting'}
    onMouseDown={e => { if ((e.target as HTMLElement).closest('button')) e.preventDefault() }}>
    {!compact && <span className="mt-text-mode">{modeIcon}{width > 890 && label}</span>}
    {!compact && family}
    <select aria-label="Font size" title="Font size" value={size} onChange={e => apply({ fontSize: Number(e.target.value) })}>
      {(sizes.includes(size) ? sizes : [...sizes, size].sort((a, b) => a - b)).map(n => <option key={n}>{n}</option>)}
    </select>
    {!small && <><i />{basic}</>}
    {!small && <i />}
    {colorButton('color', <Type />, f.color)}
    {!compact && colorButton('backgroundColor', <PaintBucket />, fill)}
    {!compact && callout && colorButton('borderColor', <Square />, border)}
    {expanded && <><i />{alignment}<i />{lists}</>}
    <button type="button" aria-label="More formatting" title="More formatting" aria-expanded={panel === 'more'}
      onClick={e => togglePanel(e.currentTarget, 'more')}><MoreHorizontal /></button>
    <span className="mt-text-space" />
    {callout && selected && <>{add}{!!arrowCount && !small && remove}</>}
    {selected && <button type="button" className="mt-text-done" title={editing ? 'Done (Ctrl+Enter)' : 'Edit text'}
      onClick={editing ? onDone : onEdit}>
      {editing ? <Check /> : <Pencil />}{editing ? 'Done' : 'Edit'}
    </button>}
    {panel && <div className="mt-text-panel" style={{ left }} role="group" aria-label={panel === 'colors' ? 'Colors' : 'More formatting'}>
      {panel === 'colors' ? <>
        <div className="mt-text-tabs">
          {(Object.keys(colors) as ColorKey[]).filter(k => k !== 'borderColor' || callout).map(k =>
            <button key={k} aria-pressed={k === channel} onClick={() => setChannel(k)}>{colors[k]}</button>)}
        </div>
        <div className="mt-text-palette">
          {palette.map(c => <button type="button" key={c} title={c} aria-label={colors[channel] + ' ' + c}
            aria-pressed={swatch?.toUpperCase() === c} onClick={() => apply({ [channel]: c })}>
            <span style={{ background: c }}>{swatch?.toUpperCase() === c && <Check />}</span>
          </button>)}
        </div>
        <div className="mt-text-row">
          <label className="mt-text-custom"><input type="color" aria-label="Custom color" value={swatch || '#ffffff'}
            onChange={e => apply({ [channel]: e.target.value })} />{swatch?.toUpperCase() || 'Custom'}</label>
          {channel === 'backgroundColor' && <button onClick={() => apply({ backgroundColor: undefined })}>
            <CircleSlash />{callout ? 'White' : 'No fill'}</button>}
        </div>
        {channel === 'color' && <label className="mt-text-row">Opacity
          <input type="range" min={5} max={100} value={Math.round(f.opacity * 100)}
            onChange={e => apply({ opacity: Number(e.target.value) / 100 })} />{Math.round(f.opacity * 100)}%
        </label>}
      </> : <>
        {compact && <div className="mt-text-row">Font {family}</div>}
        {small && <div className="mt-text-row">Style <div>{basic}</div></div>}
        {!expanded && <div className="mt-text-row">Align <div>{alignment}</div></div>}
        <div className="mt-text-row">Line spacing {spacing}</div>
        <div className="mt-text-row">Format <div>
          {!expanded && lists}
          {button('Superscript', <Superscript />, !!f.superscript, { superscript: !f.superscript, subscript: false })}
          {button('Subscript', <Subscript />, !!f.subscript, { subscript: !f.subscript, superscript: false })}
        </div></div>
        {small && callout && !!arrowCount && <div className="mt-text-row">Arrows ({arrowCount}) {remove}</div>}
      </>}
    </div>}
  </div>
}
