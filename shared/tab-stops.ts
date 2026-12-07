/**
 * Horizontal tab stops, shared by vt100.js, vt220.js and vterm.js (#41591; moved from vterm.js so the
 * three engines keep one implementation). A stop set is the 0-based columns HTS (ESC H) set and TBC
 * (CSI g) clears; power-up, RIS and new columns from a resize get a stop every 8 columns.
 */

/** The power-up stops: every 8th column, column 0 excluded. */
export function defaultTabStops(cols: number): Set<number> {
  const s = new Set<number>()
  for (let i = 8; i < cols; i += 8) s.add(i)
  return s
}

/** The next stop right of `x`; with no stop ahead, the right margin, even when the set is empty. */
export function nextTabStop(stops: ReadonlySet<number>, x: number, cols: number): number {
  for (let i = x + 1; i < cols; i++) {
    if (stops.has(i)) return i
  }
  return cols - 1
}

/** The previous stop left of `x`, or column 0. */
export function prevTabStop(stops: ReadonlySet<number>, x: number): number {
  for (let i = x - 1; i > 0; i--) {
    if (stops.has(i)) return i
  }
  return 0
}

/** A wider screen gets default stops in its new columns; custom stops inside the old width are kept. */
export function extendTabStops(stops: Set<number>, oldCols: number, newCols: number): void {
  if (newCols <= oldCols) return
  for (let i = Math.max(8, Math.ceil(oldCols / 8) * 8); i < newCols; i += 8) stops.add(i)
}
