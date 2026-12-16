import assert from 'node:assert/strict'
import test from 'node:test'
import { dragTextBox, fitTextBox, listText, nextArrow, placeTextBox, textLayout } from './textLayout.ts'
import { hitTest, unrotateTextPoint } from './geometry.ts'
import type { Annotation } from './types.ts'

const page = { width: 612, height: 792 }
const callout: Annotation = {
  id: 'note', type: 'callout', color: '#000000', strokeWidth: 1, opacity: 1,
  points: [{ x: 120, y: 200 }], width: 180, height: 60, text: 'Review', fontSize: 16,
}

test('clicking by page edges and dragging backwards keep boxes in the page', () => {
  const corner = { x: 610, y: 775 }
  assert.deepEqual(placeTextBox(corner, corner, page), { width: 200, height: 50, points: [{ x: 412, y: 742 }] })
  assert.deepEqual(placeTextBox(corner, { x: 220, y: 650 }, page),
    { width: 390, height: 125, points: [{ x: 220, y: 650 }] })
})

test('long IDs reflow without losing Unicode or splitting surrogate pairs', () => {
  const text = '💡'.repeat(15) + 'ABC'.repeat(18)
  const ann = fitTextBox({ ...callout, text, width: 120, points: [{ x: 22, y: 721 }] }, page)
  const { runs } = textLayout(ann)
  assert.ok(runs.length > 3)
  assert.equal(runs.map(r => r.spans[0].text).join(''), text)
  assert.ok(runs.every(r => r.width <= 112 && !/[\uD800-\uDBFF]$/.test(r.spans[0].text)))
  assert.ok(ann.points[0].y + ann.height! <= page.height)
})

test('right alignment, lists, manual line breaks and justification have shared layout', () => {
  assert.equal(listText('First\n\nLast', 'bullet'), '•  First\n\n•  Last')
  const right = textLayout({ ...callout, textAlign: 'right', listType: 'numbered' })
  assert.equal(right.runs[0].x + right.runs[0].width, callout.width! - 4)
  const justified = textLayout({ ...callout, textAlign: 'justify', text: 'one two three four five six seven\nlast' })
  assert.equal(justified.runs[0].width, callout.width! - 8)
  assert.ok(justified.runs.at(-1)!.width < 60)
})

test('arrow tips remain anchored when moving the box and adding another arrow', () => {
  const first = nextArrow(callout, page)
  const ann = { ...callout, arrows: [first] }
  assert.notDeepEqual(nextArrow(ann, page), first)
  const moved = dragTextBox(ann, { annId: ann.id, mode: 'move', startPt: ann.points[0],
    origPoints: ann.points, origWidth: 180, origHeight: 60 }, { x: 605, y: 780 }, page)
  assert.deepEqual(moved.points, [{ x: 432, y: 732 }])
  assert.deepEqual(moved.arrows, [first])
})

test('rotated callouts keep their arrow tips in page coordinates', () => {
  const tip = { x: 280, y: 320 }
  const ann = { ...callout, rotation: 90, arrows: [tip] }
  const local = unrotateTextPoint(ann, tip)
  assert.ok(Math.abs(local.x - 300) < 0.001 && Math.abs(local.y - 160) < 0.001)
  assert.equal(hitTest(tip, ann, 2), true)
})
