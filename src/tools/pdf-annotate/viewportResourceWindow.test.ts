import assert from 'node:assert/strict'
import test from 'node:test'
import { closestPage, getPagesIntersectingViewportMargin, pagesInWindow } from './viewportResourceWindow.ts'

test('protects pages that are still inside the render observer margin', () => {
  const pages = getPagesIntersectingViewportMargin({
    pages: [
      { pageNum: 1, top: -2400, bottom: -1200 },
      { pageNum: 2, top: -800, bottom: 400 },
      { pageNum: 3, top: 450, bottom: 1650 },
      { pageNum: 4, top: 2600, bottom: 3800 },
    ],
    viewportTop: 0,
    viewportBottom: 800,
    marginPx: 1000,
  })

  assert.deepEqual(pages, [2, 3])
})

test('does not protect pages outside the render observer margin', () => {
  const pages = getPagesIntersectingViewportMargin({
    pages: [
      { pageNum: 1, top: -1001, bottom: -1 },
      { pageNum: 2, top: 1801, bottom: 2600 },
    ],
    viewportTop: 0,
    viewportBottom: 800,
    marginPx: 1000,
  })

  assert.deepEqual(pages, [1])
})

test('window and closest page match a full scan of variable-height pages', () => {
  let top = -100
  const pages = Array.from({ length: 10000 }, (_, index) => {
    const bottom = top + 200.25 * (index % 3 + 1)
    const page = { top, bottom, pageNum: index + 1 }
    top = bottom + 24
    return page
  })
  for (const y of [-500, 0, 100.25, 4321, 1234567, top + 500]) {
    let reads = 0
    const read = (n: number) => { reads++; return pages[n - 1] }
    const distance = (page: typeof pages[number]) => Math.abs((page.top + page.bottom) / 2 - y)
    const expected = pages.reduce((a, b) => distance(a) <= distance(b) ? a : b)
    assert.equal(closestPage(pages.length, read, y), expected.pageNum)
    assert.deepEqual([...pagesInWindow(pages.length, read, y, y + 500)],
      getPagesIntersectingViewportMargin({ pages, viewportTop: y, viewportBottom: y + 500, marginPx: 0 }))
    assert.ok(reads < 40)
  }
})
