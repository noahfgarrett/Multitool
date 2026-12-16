export interface PageViewportBounds {
  pageNum: number
  top: number
  bottom: number
}

export interface ViewportResourceWindowOptions {
  pages: readonly PageViewportBounds[]
  viewportTop: number
  viewportBottom: number
  marginPx: number
}

export function getPagesIntersectingViewportMargin(options: ViewportResourceWindowOptions): number[] {
  const { pages, viewportTop, viewportBottom, marginPx } = options
  const margin = Math.max(0, marginPx)
  const top = viewportTop - margin
  const bottom = viewportBottom + margin

  return pages
    .filter(page => page.bottom >= top && page.top <= bottom)
    .map(page => page.pageNum)
    .sort((a, b) => a - b)
}

type ReadPage = (pageNum: number) => { top: number; bottom: number }

/** Pages form a single ordered column. Read only logarithmically many DOM
 * bounds, keeping subpixel layout, variable sizes and live transforms exact. */
function lowerBound(count: number, predicate: (page: number) => boolean): number {
  let low = 1
  let high = count + 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (predicate(mid)) high = mid
    else low = mid + 1
  }
  return low
}

export function closestPage(count: number, read: ReadPage, y: number): number {
  const center = (n: number) => {
    const rect = read(n)
    return (rect.top + rect.bottom) / 2
  }
  const next = lowerBound(count, n => center(n) >= y)
  if (next === 1) return 1
  if (next > count) return count
  return y - center(next - 1) <= center(next) - y ? next - 1 : next
}

export function pagesInWindow(count: number, read: ReadPage, top: number, bottom: number): Set<number> {
  const first = lowerBound(count, n => read(n).bottom >= top)
  const result = new Set<number>()
  for (let n = first; n <= count && read(n).top <= bottom; n++) result.add(n)
  return result
}
