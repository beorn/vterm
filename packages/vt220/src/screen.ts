/**
 * Pure TypeScript VT220 terminal emulator.
 *
 * Extends VT100 with VT220 features: insert/replace mode (IRM),
 * insert/delete characters (ICH/DCH),
 * insert/delete lines (IL/DL), erase characters (ECH), selective erase
 * (DECSED/DECSEL), individual rendition resets, and soft reset (DECSTR).
 *
 * Zero dependencies. Monochrome, no wide chars —
 * those belong in vterm.js.
 */

import { encodePaste } from "../../../shared/paste.ts"
import { defaultTabStops, extendTabStops, nextTabStop } from "../../../shared/tab-stops.ts"

const UNHANDLED_SEQUENCE_LIMIT = 1000

// ═══════════════════════════════════════════════════════
// Internal cell representation
// ═══════════════════════════════════════════════════════

export interface CellColor {
  r: number
  g: number
  b: number
}

export interface ScreenCell {
  char: string
  fg: CellColor | null
  bg: CellColor | null
  bold: boolean
  underline: boolean
  blink: boolean
  inverse: boolean
  hidden: boolean
}

/** Frozen sentinel for unwritten cells — never mutate, copy-on-write in writeChar(). */
const EMPTY_CELL: ScreenCell = Object.freeze({
  char: "",
  fg: null,
  bg: null,
  bold: false,
  underline: false,
  blink: false,
  inverse: false,
  hidden: false,
})

function emptyCell(): ScreenCell {
  return { ...EMPTY_CELL }
}

// ═══════════════════════════════════════════════════════
// Screen
// ═══════════════════════════════════════════════════════

export interface ScreenOptions {
  cols: number
  rows: number
  /**
   * Accepted for the shared backend options and recorded in snapshots, with no other effect: a DEC VT220
   * keeps no host history, so lines that scroll off the top are gone, whatever the limit (#34453, R3).
   */
  scrollbackLimit?: number
  /** Callback for DA1/DA2/DSR responses — write these back to the PTY */
  onResponse?: (data: string) => void
}

export interface Attrs {
  fg: CellColor | null
  bg: CellColor | null
  bold: boolean
  underline: boolean
  blink: boolean
  inverse: boolean
  hidden: boolean
}

/**
 * Serializable VT220 screen state — the same snapshot/restore API shape as
 * vterm.js, restricted to the documented VT220 subset. Deliberately absent:
 * truecolor/256-color, alternate screen, mouse tracking, hyperlinks,
 * sixel/Kitty graphics, OSC clipboard, semantic zones, wide-char shaping.
 * Do not widen without an explicit scope decision (km bead 20667).
 *
 * Version 2 adds the HTS/TBC tab stops (#41591). restore() also accepts version 1, whose engine had fixed
 * stops, so a version 1 snapshot means exactly the default stop every 8 columns.
 */
export interface ScreenSnapshot {
  version: 2
  cols: number
  rows: number
  scrollbackLimit: number
  grid: ScreenCell[][]
  /** Always empty: a DEC VT220 keeps no host history (#34453). restore() refuses a non-empty one by name. */
  scrollback: ScreenCell[][]
  cursor: { x: number; y: number; visible: boolean; savedX: number; savedY: number }
  savedState: { curX: number; curY: number; attrs: Attrs; originMode: boolean; autoWrap: boolean }
  attrs: Attrs
  title: string
  modes: {
    applicationCursor: boolean
    applicationKeypad: boolean
    autoWrap: boolean
    originMode: boolean
    insertMode: boolean
    reverseVideo: boolean
  }
  scrollRegion: { top: number; bottom: number }
  /** Tab stops as 0-based columns, ascending. */
  tabStops: number[]
  /** Always 0: with no host history the viewport is the screen (#34453). restore() refuses another value. */
  viewportOffset: number
  parser: { state: "ground" | "escape" | "csi" | "osc" | "dcs" | "oscString"; escBuf: string; oscBuf: string }
}

export interface Screen {
  readonly cols: number
  readonly rows: number
  process(data: Uint8Array): void
  /** Encode raw UTF-8 paste without changing screen state or newline bytes. */
  encodePaste(text: string): Uint8Array
  resize(cols: number, rows: number): void
  reset(): void
  snapshot(): ScreenSnapshot
  restore(snapshot: ScreenSnapshot): void
  getCell(row: number, col: number): ScreenCell
  getLine(row: number): ScreenCell[]
  getText(): string
  getTextRange(startRow: number, startCol: number, endRow: number, endCol: number): string
  getCursorPosition(): { x: number; y: number }
  getCursorVisible(): boolean
  getTitle(): string
  /** Copied ignored OSC, SGR, DECSET/DECRST and CSI #P/#Q reports; no entry means no decision. */
  getUnhandledSequences(): readonly { readonly kind: "osc" | "csi"; readonly code: string }[]
  getMode(mode: string): boolean | null
  getScrollbackLength(): number
  getViewportOffset(): number
  scrollViewport(delta: number): void
}

export function createScreen(opts: ScreenOptions): Screen {
  let cols = opts.cols
  let rows = opts.rows
  const scrollbackLimit = opts.scrollbackLimit ?? 1000
  const onResponse = opts.onResponse

  // Main screen buffer (no alternate screen in VT220)
  let grid: ScreenCell[][] = makeGrid(cols, rows)

  // Cursor
  let curX = 0
  /** HTS/TBC tab stops (#41591), 0-based columns; every 8 at power-up, RIS and in new columns. */
  let tabStops: Set<number> = defaultTabStops(cols)
  let curY = 0
  let curVisible = true
  let savedCurX = 0
  let savedCurY = 0

  // DECSC/DECRC saved state (cursor + attrs + modes)
  interface SavedState {
    curX: number
    curY: number
    attrs: Attrs
    originMode: boolean
    autoWrap: boolean
  }
  let savedState: SavedState = {
    curX: 0,
    curY: 0,
    attrs: resetAttrs(),
    originMode: false,
    autoWrap: true,
  }

  // Current drawing attributes
  let attrs: Attrs = resetAttrs()

  // Terminal state
  let title = ""
  let applicationCursor = false
  let applicationKeypad = false
  let autoWrap = true
  let originMode = false
  let insertMode = false
  let reverseVideo = false

  // Scroll region (inclusive, 0-based)
  let scrollTop = 0
  let scrollBottom = rows - 1

  // Parser state
  let parserState: "ground" | "escape" | "csi" | "osc" | "dcs" | "oscString" = "ground"
  let escBuf = ""
  let oscBuf = ""
  const unhandledSequences: { readonly kind: "osc" | "csi"; readonly code: string }[] = []

  function recordUnhandledSequence(kind: "osc" | "csi", code: number | string): void {
    if (typeof code === "number" && (!Number.isSafeInteger(code) || code < 0)) return
    unhandledSequences.push({ kind, code: String(code) + (kind === "csi" && typeof code === "number" ? "m" : "") })
    if (unhandledSequences.length > UNHANDLED_SEQUENCE_LIMIT * 2) {
      unhandledSequences.splice(0, unhandledSequences.length - UNHANDLED_SEQUENCE_LIMIT)
    }
  }

  function reportIgnoredOsc(): void {
    const command = /^(\d+)(?:;|$)/.exec(oscBuf)?.[1]
    if (command !== undefined) recordUnhandledSequence("osc", Number(command))
  }

  // Decoder for incoming bytes
  const decoder = new TextDecoder()

  function makeGrid(c: number, r: number): ScreenCell[][] {
    const g: ScreenCell[][] = []
    for (let row = 0; row < r; row++) {
      g.push(makeRow(c))
    }
    return g
  }

  function makeRow(c: number): ScreenCell[] {
    const row: ScreenCell[] = []
    for (let col = 0; col < c; col++) {
      row.push(EMPTY_CELL)
    }
    return row
  }

  function resetAttrs(): Attrs {
    return {
      fg: null,
      bg: null,
      bold: false,
      underline: false,
      blink: false,
      inverse: false,
      hidden: false,
    }
  }

  function clampCursor(): void {
    if (curX < 0) curX = 0
    if (curX >= cols) curX = cols - 1
    if (curY < 0) curY = 0
    if (curY >= rows) curY = rows - 1
  }

  // ── Scrolling ──

  function scrollUp(top: number, bottom: number): void {
    // The top row is gone: a DEC VT220 keeps no host history (#34453).
    // Shift rows up within the region
    for (let i = top; i < bottom; i++) {
      grid[i] = grid[i + 1]!
    }
    grid[bottom] = makeRow(cols)
  }

  function scrollDown(top: number, bottom: number): void {
    for (let i = bottom; i > top; i--) {
      grid[i] = grid[i - 1]!
    }
    grid[top] = makeRow(cols)
  }

  // ── Character writing ──

  function writeChar(ch: string): void {
    // Handle autowrap at end of line
    if (curX >= cols) {
      if (autoWrap) {
        curX = 0
        curY++
        if (curY > scrollBottom) {
          curY = scrollBottom
          scrollUp(scrollTop, scrollBottom)
        }
      } else {
        curX = cols - 1
      }
    }

    // Insert mode: shift existing characters right before writing
    if (insertMode) {
      const row = grid[curY]!
      row.splice(curX, 0, EMPTY_CELL)
      row.pop()
    }

    // Copy-on-write: if cell is the shared EMPTY_CELL sentinel, create a fresh object
    const row = grid[curY]!
    let cell = row[curX]!
    if (cell === EMPTY_CELL) {
      cell = { ...EMPTY_CELL }
      row[curX] = cell
    }
    cell.char = ch
    cell.fg = attrs.fg ? { ...attrs.fg } : null
    cell.bg = attrs.bg ? { ...attrs.bg } : null
    cell.bold = attrs.bold
    cell.underline = attrs.underline
    cell.blink = attrs.blink
    cell.inverse = attrs.inverse
    cell.hidden = attrs.hidden

    curX++
  }

  // ── CSI handler ──

  function handleCSI(params: string, finalByte: string): void {
    const parts = params.split(";").map((s) => (s === "" ? 0 : parseInt(s, 10)))

    switch (finalByte) {
      case "A": // CUU - Cursor Up
        curY -= Math.max(parts[0] ?? 1, 1)
        clampCursor()
        break
      case "B": // CUD - Cursor Down
        curY += Math.max(parts[0] ?? 1, 1)
        clampCursor()
        break
      case "C": // CUF - Cursor Forward
        curX += Math.max(parts[0] ?? 1, 1)
        clampCursor()
        break
      case "D": // CUB - Cursor Back
        curX -= Math.max(parts[0] ?? 1, 1)
        clampCursor()
        break
      case "H": // CUP - Cursor Position
      case "f": // HVP - same as CUP
        curY = (parts[0] ?? 1) - 1
        curX = (parts[1] ?? 1) - 1
        clampCursor()
        break
      case "J": // ED - Erase in Display
        handleEraseDisplay(parts[0] ?? 0)
        break
      case "K": // EL - Erase in Line
        handleEraseLine(parts[0] ?? 0)
        break
      case "L": // IL - Insert Lines
        handleInsertLines(Math.max(parts[0] ?? 1, 1))
        break
      case "M": // DL - Delete Lines
        handleDeleteLines(Math.max(parts[0] ?? 1, 1))
        break
      case "P": // DCH - Delete Characters
        handleDeleteChars(Math.max(parts[0] ?? 1, 1))
        break
      case "@": // ICH - Insert Characters
        handleInsertChars(Math.max(parts[0] ?? 1, 1))
        break
      case "X": // ECH - Erase Characters
        handleEraseChars(Math.max(parts[0] ?? 1, 1))
        break
      case "m": // SGR - Select Graphic Rendition
        handleSGR(params)
        break
      case "r": // DECSTBM - Set Scrolling Region
        scrollTop = (parts[0] ?? 1) - 1
        scrollBottom = (parts[1] ?? rows) - 1
        if (scrollTop < 0) scrollTop = 0
        if (scrollBottom >= rows) scrollBottom = rows - 1
        if (scrollTop > scrollBottom) {
          scrollTop = 0
          scrollBottom = rows - 1
        }
        curX = 0
        curY = originMode ? scrollTop : 0
        break
      case "n": // DSR - Device Status Report
        if (onResponse) {
          if (parts[0] === 5) {
            // Status report - OK
            onResponse("\x1b[0n")
          } else if (parts[0] === 6) {
            // CPR - Cursor position report (1-based)
            onResponse(`\x1b[${curY + 1};${curX + 1}R`)
          }
        }
        break
      case "g": // TBC - Tab Clear: 0 clears the stop at the cursor, 3 clears every stop, others do nothing
        if ((parts[0] ?? 0) === 0) tabStops.delete(curX)
        else if (parts[0] === 3) tabStops.clear()
        break
      case "c": // DA1 - Primary Device Attributes
        if (onResponse) {
          if (params === "" || params === "0") {
            // VT220: class 2 with features: printer (1), selective erase (2),
            // user windows (6), horizontal scrolling (7), ANSI color (8), NRCS (9)
            onResponse("\x1b[?62;1;2;6;7;8;9c")
          }
        }
        break
      default:
        // Unknown CSI sequence — ignore
        break
    }
  }

  function handleCSIWithIntermediate(params: string, intermediate: string, finalByte: string): void {
    if (intermediate === "!" && finalByte === "p") {
      // DECSTR - Soft Terminal Reset
      softReset()
    } else if (intermediate === ">" && finalByte === "c") {
      // DA2 - Secondary Device Attributes
      if (onResponse) {
        // VT220: type 1, firmware version 10, ROM cartridge 0
        onResponse("\x1b[>1;10;0c")
      }
    }
    // Unknown intermediate sequences — ignore
  }

  function handleCSIPrivate(params: string, finalByte: string): void {
    // An intermediate byte makes it another function: DECRQM "?1$p" is not DECRST "?1l". A VT220 has no DECRQM,
    // so such a sequence is ignored rather than run as a mode reset.
    if (!/^[0-9;]*$/.test(params)) return

    const parts = params.split(";").map((s) => (s === "" ? 0 : parseInt(s, 10)))

    if (finalByte === "J") {
      // DECSED - Selective Erase in Display
      handleSelectiveEraseDisplay(parts[0] ?? 0)
      return
    }
    if (finalByte === "K") {
      // DECSEL - Selective Erase in Line
      handleSelectiveEraseLine(parts[0] ?? 0)
      return
    }
    // Only DECSET/DECRST change a mode. Any other private final byte — XTSMGRAPHICS "?2;1;0S", the kitty
    // keyboard query "?u" — is a function a VT220 does not have.
    if (finalByte !== "h" && finalByte !== "l") return

    const set = finalByte === "h"

    for (const code of parts) {
      switch (code) {
        case 1: // DECCKM - Application Cursor
          applicationCursor = set
          break
        case 5: // DECSCNM - Reverse Video
          reverseVideo = set
          break
        case 6: // DECOM - Origin Mode
          originMode = set
          break
        case 7: // DECAWM - Autowrap Mode
          autoWrap = set
          break
        case 25: // DECTCEM - Cursor Visible
          curVisible = set
          break
        case 66: // DECNKM - Application Keypad
          applicationKeypad = set
          break
        default:
          if (Number.isSafeInteger(code)) recordUnhandledSequence("csi", `?${code}${finalByte}`)
      }
    }
  }

  // Also handle standard (non-private) set/reset modes: CSI Ps h / CSI Ps l
  function handleSetResetMode(params: string, finalByte: string): void {
    const parts = params.split(";").map((s) => (s === "" ? 0 : parseInt(s, 10)))
    const set = finalByte === "h"

    for (const code of parts) {
      switch (code) {
        case 4: // IRM - Insert/Replace Mode
          insertMode = set
          break
      }
    }
  }

  function handleEraseDisplay(mode: number): void {
    switch (mode) {
      case 0: // Erase from cursor to end
        eraseCells(curY, curX, curY, cols - 1)
        for (let row = curY + 1; row < rows; row++) {
          eraseCells(row, 0, row, cols - 1)
        }
        break
      case 1: // Erase from start to cursor
        for (let row = 0; row < curY; row++) {
          eraseCells(row, 0, row, cols - 1)
        }
        eraseCells(curY, 0, curY, curX)
        break
      case 2: // Erase entire display
        for (let row = 0; row < rows; row++) {
          eraseCells(row, 0, row, cols - 1)
        }
        break
    }
  }

  function handleEraseLine(mode: number): void {
    switch (mode) {
      case 0: // Erase from cursor to end of line
        eraseCells(curY, curX, curY, cols - 1)
        break
      case 1: // Erase from start to cursor
        eraseCells(curY, 0, curY, curX)
        break
      case 2: // Erase entire line
        eraseCells(curY, 0, curY, cols - 1)
        break
    }
  }

  // ── Selective erase (DECSED/DECSEL) ──
  // These only erase cells that do NOT have the "protected" attribute.
  // Since we don't track DECSCA (protected attribute), selective erase
  // behaves identically to normal erase for now.

  function handleSelectiveEraseDisplay(mode: number): void {
    handleEraseDisplay(mode)
  }

  function handleSelectiveEraseLine(mode: number): void {
    handleEraseLine(mode)
  }

  function eraseCells(row: number, startCol: number, _endRow: number, endCol: number): void {
    const r = grid[row]
    if (!r) return
    for (let col = startCol; col <= endCol && col < cols; col++) {
      r[col] = emptyCell()
    }
  }

  function handleInsertLines(count: number): void {
    if (curY < scrollTop || curY > scrollBottom) return
    for (let i = 0; i < count; i++) {
      scrollDown(curY, scrollBottom)
    }
  }

  function handleDeleteLines(count: number): void {
    if (curY < scrollTop || curY > scrollBottom) return
    for (let i = 0; i < count; i++) {
      scrollUp(curY, scrollBottom)
    }
  }

  function handleDeleteChars(count: number): void {
    const row = grid[curY]
    if (!row) return
    for (let i = 0; i < count; i++) {
      if (curX < cols) {
        row.splice(curX, 1)
        row.push(emptyCell())
      }
    }
  }

  function handleInsertChars(count: number): void {
    const row = grid[curY]
    if (!row) return
    for (let i = 0; i < count; i++) {
      row.splice(curX, 0, emptyCell())
      row.pop()
    }
  }

  function handleEraseChars(count: number): void {
    const row = grid[curY]
    if (!row) return
    for (let i = 0; i < count && curX + i < cols; i++) {
      row[curX + i] = emptyCell()
    }
  }

  // ── SGR (Select Graphic Rendition) ──

  function handleSGR(rawParams: string): void {
    // Colon groups are unsupported as a whole; NaN follows the existing unknown-code path.
    const params = rawParams.split(";").map((s) => (s.includes(":") ? Number.NaN : s === "" ? 0 : parseInt(s, 10)))

    if (params.length === 0 || (params.length === 1 && params[0] === 0)) {
      attrs = resetAttrs()
      return
    }

    for (const code of params) {
      switch (code) {
        case 0:
          attrs = resetAttrs()
          break
        case 1:
          attrs.bold = true
          break
        case 4:
          attrs.underline = true
          break
        case 5: // Blink
          attrs.blink = true
          break
        case 7:
          attrs.inverse = true
          break
        case 22: // Normal intensity (turn off bold)
          attrs.bold = false
          break
        case 24:
          attrs.underline = false
          break
        case 25: // Blink off
          attrs.blink = false
          break
        case 27:
          attrs.inverse = false
          break
        default:
          recordUnhandledSequence("csi", code)
          break
      }
    }
  }

  // ── Main parser ──

  function process(data: Uint8Array): void {
    const text = decoder.decode(data, { stream: true })

    for (const ch of text) {
      const code = ch.charCodeAt(0)

      switch (parserState) {
        case "ground":
          if (code === 0x1b) {
            parserState = "escape"
            escBuf = ""
          } else if (code === 0x07) {
            // BEL — ignore
          } else if (code === 0x08) {
            // BS - Backspace
            if (curX > 0) curX--
          } else if (code === 0x09) {
            // TAB - next tab stop, or the right margin
            curX = nextTabStop(tabStops, curX, cols)
          } else if (code === 0x0a || code === 0x0b || code === 0x0c) {
            // LF, VT, FF — linefeed
            curY++
            if (curY > scrollBottom) {
              curY = scrollBottom
              scrollUp(scrollTop, scrollBottom)
            }
          } else if (code === 0x0d) {
            // CR - Carriage Return
            curX = 0
          } else if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
            // A VT220 prints its 7-bit graphic set and the DEC Multinational right half (0xA0-0xFF): DEL, the C1
            // range and every scalar above 0xFF are ignored and move nothing (#41643). An astral scalar's first
            // UTF-16 unit is a surrogate, so it lands here.
            writeChar(ch)
          }
          break

        case "escape":
          if (escBuf === "(" || escBuf === ")") {
            escBuf = ""
            parserState = ch === "\x1b" ? "escape" : "ground"
          } else if (ch === "[") {
            parserState = "csi"
            escBuf = ""
          } else if (ch === "(" || ch === ")") {
            escBuf = ch
          } else if (ch === "]") {
            parserState = "osc"
            oscBuf = ""
          } else if (ch === "P" || ch === "_" || ch === "^" || ch === "X") {
            parserState = "dcs"
            escBuf = ""
          } else if (ch === "c") {
            // RIS - Reset to Initial State
            fullReset()
          } else if (ch === "D") {
            // IND - Index (move cursor down, scroll if needed)
            curY++
            if (curY > scrollBottom) {
              curY = scrollBottom
              scrollUp(scrollTop, scrollBottom)
            }
            parserState = "ground"
          } else if (ch === "M") {
            // RI - Reverse Index (move cursor up, scroll if needed)
            curY--
            if (curY < scrollTop) {
              curY = scrollTop
              scrollDown(scrollTop, scrollBottom)
            }
            parserState = "ground"
          } else if (ch === "7") {
            // DECSC - Save Cursor + attributes + modes
            savedState = {
              curX,
              curY,
              attrs: { ...attrs, fg: attrs.fg ? { ...attrs.fg } : null, bg: attrs.bg ? { ...attrs.bg } : null },
              originMode,
              autoWrap,
            }
            parserState = "ground"
          } else if (ch === "8") {
            // DECRC - Restore Cursor + attributes + modes
            curX = savedState.curX
            curY = savedState.curY
            attrs = {
              ...savedState.attrs,
              fg: savedState.attrs.fg ? { ...savedState.attrs.fg } : null,
              bg: savedState.attrs.bg ? { ...savedState.attrs.bg } : null,
            }
            originMode = savedState.originMode
            autoWrap = savedState.autoWrap
            clampCursor()
            parserState = "ground"
          } else if (ch === "H") {
            // HTS - Horizontal Tab Set at the cursor column
            tabStops.add(curX)
            parserState = "ground"
          } else if (ch === "E") {
            // NEL - Next Line
            curX = 0
            curY++
            if (curY > scrollBottom) {
              curY = scrollBottom
              scrollUp(scrollTop, scrollBottom)
            }
            parserState = "ground"
          } else if (ch === "=") {
            // DECKPAM - Application Keypad Mode
            applicationKeypad = true
            parserState = "ground"
          } else if (ch === ">") {
            // DECKPNM - Normal Keypad Mode
            applicationKeypad = false
            parserState = "ground"
          } else {
            // Unknown escape — return to ground
            parserState = "ground"
          }
          break

        case "csi":
          if (code >= 0x40 && code <= 0x7e) {
            // Final byte — dispatch CSI
            if (escBuf.startsWith("?")) {
              handleCSIPrivate(escBuf.substring(1), ch)
            } else if (escBuf === "#" && (ch === "P" || ch === "Q")) {
              recordUnhandledSequence("csi", `#${ch}`)
            } else if (ch === "h" || ch === "l") {
              // Standard set/reset mode (non-private)
              handleSetResetMode(escBuf, ch)
            } else {
              // Check for intermediate bytes (0x20-0x2F range, e.g., "!" in CSI ! p)
              // Also check for ">" prefix for DA2 (CSI > c)
              let intermediateIdx = -1
              for (let j = 0; j < escBuf.length; j++) {
                const c = escBuf.charCodeAt(j)
                if ((c >= 0x20 && c <= 0x2f) || c === 0x3e) {
                  // 0x3e = '>'
                  intermediateIdx = j
                  break
                }
              }
              if (intermediateIdx >= 0) {
                const paramPart = escBuf.substring(0, intermediateIdx)
                const intermediatePart = escBuf.substring(intermediateIdx)
                handleCSIWithIntermediate(paramPart, intermediatePart, ch)
              } else {
                handleCSI(escBuf, ch)
              }
            }
            parserState = "ground"
          } else if (escBuf.length >= 256) {
            // Buffer overflow — drop to ground to avoid unbounded accumulation
            parserState = "ground"
          } else {
            // Parameter or intermediate byte
            escBuf += ch
          }
          break

        case "osc":
          if (code === 0x07) {
            // BEL terminates OSC
            reportIgnoredOsc()
            parserState = "ground"
          } else if (code === 0x1b) {
            // ESC might be start of ST (\x1b\\)
            parserState = "oscString"
          } else if (oscBuf.length >= 4096) {
            // Buffer overflow — drop to ground to avoid unbounded accumulation
            parserState = "ground"
          } else {
            oscBuf += ch
          }
          break

        case "oscString":
          // ST or any other byte ends the existing OSC consumption.
          if (ch === "\\") reportIgnoredOsc()
          parserState = "ground"
          break

        case "dcs":
          // ESC ends an opaque control string and starts a normal escape (including ST).
          if (code === 0x1b) {
            parserState = "escape"
            escBuf = ""
          }
          break
      }
    }
  }

  function fullReset(): void {
    tabStops = defaultTabStops(cols)
    grid = makeGrid(cols, rows)
    curX = 0
    curY = 0
    curVisible = true
    savedCurX = 0
    savedCurY = 0
    savedState = { curX: 0, curY: 0, attrs: resetAttrs(), originMode: false, autoWrap: true }
    attrs = resetAttrs()
    title = ""
    applicationCursor = false
    applicationKeypad = false
    autoWrap = true
    originMode = false
    insertMode = false
    reverseVideo = false
    scrollTop = 0
    scrollBottom = rows - 1
    parserState = "ground"
    escBuf = ""
    oscBuf = ""
    unhandledSequences.length = 0
  }

  function softReset(): void {
    attrs = resetAttrs()
    applicationCursor = false
    applicationKeypad = false
    autoWrap = true
    originMode = false
    insertMode = false
    reverseVideo = false
    curVisible = true
    scrollTop = 0
    scrollBottom = rows - 1
    savedState = { curX: 0, curY: 0, attrs: resetAttrs(), originMode: false, autoWrap: true }
    savedCurX = 0
    savedCurY = 0
  }

  function resize(newCols: number, newRows: number): void {
    const newGrid = makeGrid(newCols, newRows)

    // Copy content from old grid
    copyGrid(grid, newGrid, Math.min(cols, newCols), Math.min(rows, newRows))

    grid = newGrid
    extendTabStops(tabStops, cols, newCols)
    cols = newCols
    rows = newRows
    scrollTop = 0
    scrollBottom = rows - 1
    clampCursor()
  }

  function copyGrid(src: ScreenCell[][], dst: ScreenCell[][], copyCols: number, copyRows: number): void {
    for (let row = 0; row < copyRows; row++) {
      for (let col = 0; col < copyCols; col++) {
        const srcCell = src[row]?.[col]
        if (srcCell) {
          dst[row]![col] = { ...srcCell }
        }
      }
    }
  }

  function getCell(row: number, col: number): ScreenCell {
    const r = grid[row]
    if (!r || col >= cols) return emptyCell()
    return { ...r[col]! }
  }

  function getLine(row: number): ScreenCell[] {
    const r = grid[row]
    if (!r) return makeRow(cols)
    return r.map((cell) => ({ ...cell }))
  }

  function getText(): string {
    const lines: string[] = []
    for (let r = 0; r < rows; r++) {
      lines.push(rowToString(grid[r]!))
    }

    return lines.join("\n")
  }

  function rowToString(row: ScreenCell[]): string {
    let line = ""
    for (let i = 0; i < row.length; i++) {
      const cell = row[i]!
      if (cell.char === "") {
        line += " "
      } else {
        line += cell.char
      }
    }
    return line.replace(/\s+$/, "") // Trim trailing whitespace
  }

  function getTextRange(startRow: number, startCol: number, endRow: number, endCol: number): string {
    const parts: string[] = []

    for (let row = startRow; row <= endRow; row++) {
      const r = grid[row]
      if (!r) continue

      const colStart = row === startRow ? startCol : 0
      const colEnd = row === endRow ? endCol : cols

      let line = ""
      for (let col = colStart; col < colEnd; col++) {
        const cell = r[col]
        if (!cell) continue
        line += cell.char || " "
      }
      parts.push(line.replace(/\s+$/, ""))
    }

    return parts.join("\n")
  }

  function getMode(mode: string): boolean | null {
    switch (mode) {
      case "bracketedPaste":
        return false
      case "cursorVisible":
        return curVisible
      case "applicationCursor":
        return applicationCursor
      case "applicationKeypad":
        return applicationKeypad
      case "autoWrap":
        return autoWrap
      case "originMode":
        return originMode
      case "insertMode":
        return insertMode
      case "reverseVideo":
        return reverseVideo
      default:
        return null
    }
  }

  function snapshot(): ScreenSnapshot {
    return structuredClone({
      version: 2 as const,
      cols,
      rows,
      scrollbackLimit,
      grid,
      scrollback: [],
      cursor: { x: curX, y: curY, visible: curVisible, savedX: savedCurX, savedY: savedCurY },
      savedState,
      attrs,
      title,
      modes: { applicationCursor, applicationKeypad, autoWrap, originMode, insertMode, reverseVideo },
      scrollRegion: { top: scrollTop, bottom: scrollBottom },
      // Only stops inside the screen: a narrowing resize keeps the ones past the edge (as vterm.js does), and a
      // snapshot that carried them could not be restored at its own width (@dev/18 7e18656a).
      tabStops: [...tabStops].filter((stop) => stop < cols).sort((a, b) => a - b),
      viewportOffset: 0,
      parser: { state: parserState, escBuf, oscBuf },
    })
  }

  function restore(value: ScreenSnapshot): void {
    if (typeof value !== "object" || value === null) throw new TypeError("Invalid vt220 snapshot")
    // Version 1 predates HTS/TBC: its engine had fixed stops, so it carries the default stops (#41591).
    const version: unknown = value.version
    if (version !== 1 && version !== 2) throw new TypeError(`Unsupported vt220 snapshot version: ${String(version)}`)
    for (const [name, n] of [
      ["cols", value.cols],
      ["rows", value.rows],
      ["scrollbackLimit", value.scrollbackLimit],
      ["viewportOffset", value.viewportOffset],
    ] as const) {
      if (!Number.isInteger(n) || n < 0) throw new TypeError(`Invalid vt220 snapshot ${name}`)
    }
    if (!Array.isArray(value.grid) || value.grid.length !== value.rows) {
      throw new TypeError("Invalid vt220 snapshot grid")
    }
    if (!Array.isArray(value.scrollback)) throw new TypeError("Invalid vt220 snapshot scrollback")
    // No host history (#34453, R3): a snapshot that carries some cannot be this engine's state, so it is refused,
    // never dropped.
    if (value.scrollback.length > 0) {
      const n = value.scrollback.length
      throw new TypeError(
        `Invalid vt220 snapshot scrollback: vt220.js keeps no host history; ${n} line${n === 1 ? "" : "s"} given`,
      )
    }
    if (value.viewportOffset !== 0) {
      throw new TypeError(
        `Invalid vt220 snapshot viewportOffset: vt220.js keeps no host history; ${value.viewportOffset} given`,
      )
    }
    let restoredStops: Set<number>
    if (version === 1) {
      restoredStops = defaultTabStops(value.cols)
    } else {
      const stops: unknown = value.tabStops
      if (!Array.isArray(stops)) throw new TypeError("Invalid vt220 snapshot tabStops: not an array")
      restoredStops = new Set<number>()
      for (const stop of stops as unknown[]) {
        if (!Number.isInteger(stop) || (stop as number) < 0 || (stop as number) >= value.cols) {
          throw new TypeError(
            `Invalid vt220 snapshot tabStops: ${JSON.stringify(stop)} is not a column in 0..${value.cols - 1}`,
          )
        }
        if (restoredStops.has(stop as number)) {
          throw new TypeError(`Invalid vt220 snapshot tabStops: ${String(stop)} appears twice`)
        }
        restoredStops.add(stop as number)
      }
    }
    const copy = structuredClone(value)
    cols = copy.cols
    rows = copy.rows
    grid = copy.grid
    curX = copy.cursor.x
    curY = copy.cursor.y
    curVisible = copy.cursor.visible
    savedCurX = copy.cursor.savedX
    savedCurY = copy.cursor.savedY
    savedState = copy.savedState
    attrs = copy.attrs
    title = copy.title
    applicationCursor = copy.modes.applicationCursor
    applicationKeypad = copy.modes.applicationKeypad
    autoWrap = copy.modes.autoWrap
    originMode = copy.modes.originMode
    insertMode = copy.modes.insertMode
    reverseVideo = copy.modes.reverseVideo
    scrollTop = copy.scrollRegion.top
    scrollBottom = copy.scrollRegion.bottom
    tabStops = restoredStops
    parserState = copy.parser.state
    escBuf = copy.parser.escBuf
    oscBuf = copy.parser.oscBuf
    clampCursor()
  }

  return {
    get cols() {
      return cols
    },
    get rows() {
      return rows
    },
    process,
    encodePaste: (text) => encodePaste(text, false),
    resize,
    reset: fullReset,
    snapshot,
    restore,
    getCell,
    getLine,
    getText,
    getTextRange,
    getCursorPosition: () => ({ x: curX, y: curY }),
    getCursorVisible: () => curVisible,
    getTitle: () => title,
    getUnhandledSequences: () => unhandledSequences.map((entry) => ({ ...entry })),
    getMode,
    // No host history (#34453, R3): the viewport is always the screen.
    getScrollbackLength: () => 0,
    getViewportOffset: () => 0,
    scrollViewport: (_delta: number) => {},
  }
}
