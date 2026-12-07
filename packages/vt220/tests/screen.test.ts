import { describe, test, expect, vi } from "vitest"
import { createVt220Screen, type Vt220Screen, type Vt220ScreenSnapshot } from "../src/index.ts"

/** Helper: create a screen and return it with convenience methods. */
function createScreen(opts: {
  cols: number
  rows: number
  scrollbackLimit?: number
  onResponse?: (data: string) => void
}): {
  screen: Vt220Screen
  feed: (data: Uint8Array) => void
  getText: () => string
  getCell: (row: number, col: number) => ReturnType<Vt220Screen["getCell"]>
  getLine: (row: number) => ReturnType<Vt220Screen["getLine"]>
  getLines: () => ReturnType<Vt220Screen["getLine"]>[]
  getCursor: () => { x: number; y: number; visible: boolean; style: string }
  getMode: (mode: string) => boolean | null
  getTitle: () => string
  getTextRange: (sr: number, sc: number, er: number, ec: number) => string
  getScrollback: () => { viewportOffset: number; totalLines: number; screenLines: number }
  scrollViewport: (delta: number) => void
  resize: (cols: number, rows: number) => void
  reset: () => void
} {
  const screen = createVt220Screen(opts)
  return {
    screen,
    feed: (data: Uint8Array) => screen.process(data),
    getText: () => screen.getText(),
    getCell: (row: number, col: number) => screen.getCell(row, col),
    getLine: (row: number) => screen.getLine(row),
    getLines: () => {
      const result = []
      for (let row = 0; row < screen.rows; row++) {
        result.push(screen.getLine(row))
      }
      return result
    },
    getCursor: () => ({
      ...screen.getCursorPosition(),
      visible: screen.getCursorVisible(),
      style: "block",
    }),
    getMode: (mode: string) => screen.getMode(mode),
    getTitle: () => screen.getTitle(),
    getTextRange: (sr: number, sc: number, er: number, ec: number) => screen.getTextRange(sr, sc, er, ec),
    getScrollback: () => {
      const scrollbackLength = screen.getScrollbackLength()
      const relativeOffset = screen.getViewportOffset()
      return {
        viewportOffset: scrollbackLength - relativeOffset,
        totalLines: scrollbackLength + screen.rows,
        screenLines: screen.rows,
      }
    },
    scrollViewport: (delta: number) => screen.scrollViewport(delta),
    resize: (cols: number, rows: number) => screen.resize(cols, rows),
    reset: () => screen.reset(),
  }
}

describe("Vt220Screen", () => {
  // @failure A reader scrolls into host history a DEC terminal does not have. @level l0 @consumer Termless viewport
  test.each([false, true])("the viewport stays on the screen during output (sync=%s)", (sync) => {
    for (const offset of [0, 1]) {
      const screen = createVt220Screen({ cols: 64, rows: 24, scrollbackLimit: 100 })
      const enc = new TextEncoder()
      screen.process(enc.encode(Array.from({ length: 48 }, (_, i) => `ROW-${i}`).join("\r\n")))
      screen.scrollViewport(offset)
      expect(screen.getScrollbackLength()).toBe(0)
      expect(screen.getViewportOffset()).toBe(0)
      screen.process(enc.encode(`${sync ? "\x1b[?2026h" : ""}\r\nROW-48${sync ? "\x1b[?2026l" : ""}`))
      expect(screen.getScrollbackLength()).toBe(0)
      expect(screen.getViewportOffset()).toBe(0)
      expect(
        screen
          .getLine(0)
          ?.map((cell) => cell.char)
          .join("")
          .trimEnd(),
      ).toBe("ROW-25")
    }
  })

  // No host history (#34453, R3): lines scrolled off the top are gone, and the snapshot says so.
  describe("lines scrolled off the top are not retained (#34453)", () => {
    const enc = new TextEncoder()
    test("getText holds only the screen, whatever scrollbackLimit says", () => {
      const screen = createVt220Screen({ cols: 10, rows: 3, scrollbackLimit: 5 })
      screen.process(enc.encode(Array.from({ length: 10 }, (_, i) => `line${i}`).join("\r\n")))
      expect(screen.getScrollbackLength()).toBe(0)
      expect(screen.getText()).toBe("line7\nline8\nline9")
    })
    test("a snapshot carries no history and a viewport on the screen", () => {
      const screen = createVt220Screen({ cols: 10, rows: 3 })
      screen.process(enc.encode(Array.from({ length: 10 }, (_, i) => `line${i}`).join("\r\n")))
      screen.scrollViewport(2)
      expect(screen.snapshot()).toMatchObject({ scrollback: [], viewportOffset: 0 })
    })
    test("restore refuses a snapshot that carries host history, naming it", () => {
      const screen = createVt220Screen({ cols: 10, rows: 3 })
      const snap = screen.snapshot()
      const row = snap.grid[0]!
      expect(() => screen.restore({ ...snap, scrollback: [row] })).toThrow(
        /scrollback: vt220.js keeps no host history; 1 line given/,
      )
      expect(() => screen.restore({ ...snap, viewportOffset: 2 })).toThrow(
        /viewportOffset: vt220.js keeps no host history; 2 given/,
      )
    })
  })

  // ── Lifecycle ──

  test("creates screen with specified dimensions", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    const cursor = s.getCursor()
    expect(cursor.x).toBe(0)
    expect(cursor.y).toBe(0)
    const text = s.getText()
    expect(text).toBeDefined()
  })

  // Designation bytes are parser input even when charset translation is unavailable.
  test.each(["(", ")"])("consumes ESC %s charset designations across chunks", (bank) => {
    for (const designation of ["0", "B"]) {
      const s = createScreen({ cols: 8, rows: 2 })
      const encoder = new TextEncoder()
      s.feed(encoder.encode("A"))
      s.feed(encoder.encode(`\x1b${bank}`))
      expect(s.getCursor().x).toBe(1)
      s.feed(encoder.encode(designation))
      expect(s.getCursor().x).toBe(1)
      s.feed(encoder.encode("Z"))
      expect([s.getCell(0, 0).char, s.getCell(0, 1).char]).toEqual(["A", "Z"])
      expect(s.getCursor().x).toBe(2)
      s.feed(encoder.encode(`\x1b${bank}\x1b[1mQ`))
      expect(s.getCell(0, 2)).toMatchObject({ char: "Q", bold: true })
      expect(s.getCursor().x).toBe(3)
    }
  })

  // A supplementary scalar is outside the DEC repertoire (#41643): split anywhere across chunks, it is ignored
  // whole, never written as U+FFFD or a surrogate half.
  test.each([0, 1, 2, 3])("ignores a supplementary scalar with UTF-8 split at byte %i", (split) => {
    const s = createScreen({ cols: 8, rows: 2 })
    const bytes = new TextEncoder().encode("🌍")
    if (split > 0) {
      s.feed(bytes.subarray(0, split))
      expect(s.getCursor().x).toBe(0)
    }
    s.feed(bytes.subarray(split))
    s.feed(new TextEncoder().encode("X"))
    expect(s.getCell(0, 0).char).toBe("X")
    expect(s.getCell(0, 1).char).toBe("")
    expect(s.getCursor().x).toBe(1)
  })

  // R2: former positive color tests promised unsupported extensions.
  test.each(
    Array.from({ length: 108 }, (_, code) => code).filter((code) => ![0, 1, 4, 5, 7, 22, 24, 25, 27].includes(code)),
  )("ignores unsupported SGR %i while applying genuine siblings", (code) => {
    const s = createScreen({ cols: 20, rows: 2 })
    s.feed(new TextEncoder().encode("\x1b[1;4;5;7m\x1b[" + code + "mX"))
    expect(s.getCell(0, 0)).toMatchObject({
      char: "X",
      bold: true,
      underline: true,
      blink: true,
      inverse: true,
      hidden: false,
      fg: null,
      bg: null,
    })
  })

  // R1: DEC positive controls below do not cover rejected extension commands.
  test.each(["5G", "5d", "2E", "2F", "S", "T", "3J", "u"])("ignores non-VT220 CSI %s", (sequence) => {
    const s = createScreen({ cols: 10, rows: 4 })
    s.feed(new TextEncoder().encode("ONE\r\nTWO\x1b[3;4H"))
    const before = s.getText()
    s.feed(new TextEncoder().encode("\x1b[" + sequence))
    expect(s.getCursor()).toMatchObject({ x: 3, y: 2 })
    expect(s.getText()).toBe(before)
  })

  test("CSI s does not overwrite the DEC saved cursor", () => {
    const s = createScreen({ cols: 10, rows: 4 })
    s.feed(new TextEncoder().encode("\x1b[2;3H\x1b7\x1b[3;4H\x1b[s\x1b8"))
    expect(s.getCursor()).toMatchObject({ x: 2, y: 1 })
  })

  test("XTWINOPS 18 sends no response and following DSR/CPR recover", () => {
    const onResponse = vi.fn()
    const s = createScreen({ cols: 10, rows: 4, onResponse })
    s.feed(new TextEncoder().encode("\x1b[2;3H\x1b[18t"))
    expect(onResponse).not.toHaveBeenCalled()
    s.feed(new TextEncoder().encode("\x1b[5n\x1b[6n"))
    expect(onResponse.mock.calls).toEqual([["\x1b[0n"], ["\x1b[2;3R"]])
  })

  test.each([0, 2])("OSC %i consumes its string without setting a title", (code) => {
    const s = createScreen({ cols: 20, rows: 2 })
    s.feed(new TextEncoder().encode("A\x1b]" + code + ";title\x07B"))
    expect(s.getTitle()).toBe("")
    expect(s.getText().trim()).toBe("AB")
  })

  test.each([22, 24, 25, 27, 0])("preserves VT220 rendition reset %i", (code) => {
    const s = createScreen({ cols: 20, rows: 2 })
    s.feed(new TextEncoder().encode("\x1b[1;4;5;7mA\x1b[" + code + "mB"))
    expect(s.getCell(0, 0)).toMatchObject({ bold: true, underline: true, blink: true, inverse: true })
    expect(s.getCell(0, 1)).toMatchObject({
      bold: code !== 0 && code !== 22,
      underline: code !== 0 && code !== 24,
      blink: code !== 0 && code !== 25,
      inverse: code !== 0 && code !== 27,
    })
  })
  // ── Text attributes ──

  // R2: each semicolon operand is independent, including former extended-color payloads.
  test.each([
    ["58;5;1", true, true, false],
    ["58;2;1;2;3", true, false, false],
    ["58;5;1;25", true, false, false],
    ["1;58;5;5;4", true, true, true],
    ["58;5;1;1;5;4", true, true, true],
    ["1;4;5;59", true, true, true],
    ["38;2;1;4;5", true, true, true],
    ["48;5;1;4", true, true, true],
    ["38;2;1", true, false, false],
    ["48;5", false, true, false],
  ] as const)("applies genuine SGR operands independently in %s", (params, bold, blink, underline) => {
    const s = createScreen({ cols: 80, rows: 2 })
    s.feed(new TextEncoder().encode(`\x1b[${params}mX`))
    expect(s.getCell(0, 0)).toMatchObject({ char: "X", bold, blink, underline, fg: null, bg: null })
  })

  // The parser owns opaque-string isolation; every byte boundary can be a process() boundary.
  test.each(["P", "_", "^", "X"])("discards ESC %s payload through ST across writes", (intro) => {
    const input = `\x1b${intro}payload\x07body\x1b\\Y`
    const bytes = new TextEncoder().encode(input)
    for (let split = 0; split <= bytes.length; split++) {
      const s = createScreen({ cols: 80, rows: 2 })
      s.feed(bytes.slice(0, split))
      s.feed(bytes.slice(split))
      expect(s.getText().trim(), `split=${split}`).toBe("Y")
    }
  })

  test.each(["P", "_", "^", "X"])("ESC ends discarded ESC %s and starts a normal escape", (intro) => {
    const s = createScreen({ cols: 80, rows: 2 })
    s.feed(new TextEncoder().encode(`\x1b${intro}discard\x1b[1mY`))
    expect(s.getText().trim()).toBe("Y")
    expect(s.getCell(0, 0).bold).toBe(true)
  })

  test("DCS termination cannot apply an abandoned OSC title", () => {
    const bytes = new TextEncoder().encode("\x1b]2;prior\x07\x1b]2;abandoned\x1b[\x1bPq\x1b\\Y")
    for (let split = 0; split <= bytes.length; split++) {
      const s = createScreen({ cols: 80, rows: 2 })
      s.feed(bytes.slice(0, split))
      s.feed(bytes.slice(split))
      expect(s.getTitle(), `split=${split}`).toBe("")
      expect(s.getText().trim(), `split=${split}`).toBe("Y")
    }
  })

  test.each(["P", "_", "^", "X"])("restores discarded ESC %s strings before and after ESC", (intro) => {
    for (const pendingEscape of [false, true]) {
      const s = createVt220Screen({ cols: 80, rows: 2 })
      s.process(
        new TextEncoder().encode(`\x1b]2;prior\x07\x1b]2;abandoned\x1b[\x1b${intro}body${pendingEscape ? "\x1b" : ""}`),
      )
      const restored = createVt220Screen({ cols: 80, rows: 2 })
      restored.restore(JSON.parse(JSON.stringify(s.snapshot())) as Vt220ScreenSnapshot)
      restored.process(new TextEncoder().encode(`${pendingEscape ? "" : "\x1b"}\\Y`))
      expect(restored.getTitle(), `pendingEscape=${pendingEscape}`).toBe("")
      expect(restored.getText().trim(), `pendingEscape=${pendingEscape}`).toBe("Y")
    }
  })

  test("bold attribute", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[1mB\x1b[0m"))
    expect(s.getCell(0, 0).bold).toBe(true)
  })

  test("underline attribute", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[4mU\x1b[0m"))
    expect(s.getCell(0, 0).underline).toBe(true)

    // Classic tiers ignore compound SGR groups, preserving state and valid siblings.
    for (const initialUnderline of [false, true]) {
      for (const params of ["4:0", "4:1", "4:2", "4:3", "4:4", "4:5", "38:2::1:2:3"]) {
        s.reset()
        s.feed(new TextEncoder().encode(`${initialUnderline ? "\x1b[4m" : ""}\x1b[${params}mX`))
        expect(s.getCell(0, 0).underline, `${params}, initial=${initialUnderline}`).toBe(initialUnderline)
      }
    }
    for (const [params, underline, bold, fg] of [
      ["1;4:3;31", false, true, null],
      ["4:3;1", false, true, null],
      ["4;4:3", true, false, null],
      ["4;4:3;24", false, false, null],
      ["4;0", false, false, null],
      ["4;", false, false, null],
      ["1;38:2::1:2:3;4", true, true, null],
      ["38;2;1;2;3;4", true, true, null],
    ] as const) {
      s.reset()
      s.feed(new TextEncoder().encode(`\x1b[${params}mX`))
      expect(s.getCell(0, 0)).toMatchObject({ char: "X", underline, bold, fg })
    }
  })

  test("blink attribute", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[5mB\x1b[0m"))
    expect(s.getCell(0, 0).blink).toBe(true)
  })

  test("inverse attribute", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[7mI\x1b[0m"))
    expect(s.getCell(0, 0).inverse).toBe(true)
  })

  test("hidden/conceal operands are ignored (SGR 8/28)", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[8mH\x1b[28mV"))
    expect(s.getCell(0, 0).hidden).toBe(false)
    expect(s.getCell(0, 1).hidden).toBe(false)
  })

  test("mixed genuine bold and unsupported color keeps bold only", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[1;31mX\x1b[0m"))
    const cell = s.getCell(0, 0)
    expect(cell.bold).toBe(true)
    expect(cell.fg).toBeNull()
  })

  // ── Insert mode (IRM) — VT220 feature ──

  test("insert mode (IRM) via standard CSI 4h/4l", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    expect(s.getMode("insertMode")).toBe(false)
    s.feed(new TextEncoder().encode("\x1b[4h"))
    expect(s.getMode("insertMode")).toBe(true)
    s.feed(new TextEncoder().encode("\x1b[4l"))
    expect(s.getMode("insertMode")).toBe(false)
  })

  // @failure DEC private ?4 changes ANSI IRM; the ANSI-only insert test cannot catch it.
  // @level l0
  // @consumer Applications using insert/replace mode independently of DECSCLM.
  test("DEC private 4 set/reset leaves ANSI insert mode independent", () => {
    const screen = createVt220Screen({ cols: 10, rows: 3 })
    screen.process(new TextEncoder().encode("1234\x1b[?4h\x1b[1;1HAB"))
    expect(screen.getMode("insertMode")).toBe(false)
    expect([0, 1, 2, 3].map((col) => screen.getCell(0, col).char).join("")).toBe("AB34")

    screen.process(new TextEncoder().encode("\x1b[4h"))
    for (const sequence of ["\x1b[?4h", "\x1b[?4l"]) {
      screen.process(new TextEncoder().encode(sequence))
      expect(screen.getMode("insertMode")).toBe(true)
    }
  })

  // ── Insert/delete characters — VT220 features ──

  describe("insert/delete characters", () => {
    test("DCH deletes characters at cursor position", () => {
      const s = createScreen({ cols: 10, rows: 3 })
      s.feed(new TextEncoder().encode("ABCDE"))

      // Move cursor to col 1 (B)
      s.feed(new TextEncoder().encode("\x1b[1;2H"))
      // Delete 2 characters (CSI 2 P)
      s.feed(new TextEncoder().encode("\x1b[2P"))

      const line = s.getLine(0)
      expect(line[0]!.char).toBe("A")
      expect(line[1]!.char).toBe("D")
      expect(line[2]!.char).toBe("E")
      expect(line[3]!.char).toBe("")
      expect(line[4]!.char).toBe("")
    })

    test("ICH inserts blank characters at cursor position", () => {
      const s = createScreen({ cols: 10, rows: 3 })
      s.feed(new TextEncoder().encode("ABCDE"))

      // Move cursor to col 2 (C)
      s.feed(new TextEncoder().encode("\x1b[1;3H"))
      // Insert 2 blank characters (CSI 2 @)
      s.feed(new TextEncoder().encode("\x1b[2@"))

      const line = s.getLine(0)
      expect(line[0]!.char).toBe("A")
      expect(line[1]!.char).toBe("B")
      expect(line[2]!.char).toBe("") // inserted blank
      expect(line[3]!.char).toBe("") // inserted blank
      expect(line[4]!.char).toBe("C")
      expect(line[5]!.char).toBe("D")
      expect(line[6]!.char).toBe("E")
    })

    test("ECH erases characters without moving cursor", () => {
      const s = createScreen({ cols: 10, rows: 3 })
      s.feed(new TextEncoder().encode("ABCDE"))

      // Move cursor to col 1 (B)
      s.feed(new TextEncoder().encode("\x1b[1;2H"))
      // Erase 2 characters (CSI 2 X)
      s.feed(new TextEncoder().encode("\x1b[2X"))

      const line = s.getLine(0)
      expect(line[0]!.char).toBe("A")
      expect(line[1]!.char).toBe("") // erased
      expect(line[2]!.char).toBe("") // erased
      expect(line[3]!.char).toBe("D")
      expect(line[4]!.char).toBe("E")
      // Cursor should not have moved
      expect(s.getCursor().x).toBe(1)
    })
  })

  // ── Insert/delete lines — VT220 features ──

  describe("insert/delete lines", () => {
    test("IL inserts a blank line at cursor", () => {
      const s = createScreen({ cols: 10, rows: 5 })
      const enc = (str: string) => new TextEncoder().encode(str)

      s.feed(enc("LINE0\r\n"))
      s.feed(enc("LINE1\r\n"))
      s.feed(enc("LINE2\r\n"))
      s.feed(enc("LINE3\r\n"))
      s.feed(enc("LINE4"))

      // Move cursor to row 1
      s.feed(enc("\x1b[2;1H"))
      // Insert 1 line (CSI L)
      s.feed(enc("\x1b[L"))

      // Row 0 should still be LINE0
      expect(s.getLine(0)[4]!.char).toBe("0")
      // Row 1 should be blank (inserted)
      expect(s.getLine(1)[0]!.char).toBe("")
      // Row 2 should now have LINE1 (pushed down)
      expect(s.getLine(2)[4]!.char).toBe("1")
    })

    test("DL deletes line at cursor", () => {
      const s = createScreen({ cols: 10, rows: 5 })
      const enc = (str: string) => new TextEncoder().encode(str)

      s.feed(enc("LINE0\r\n"))
      s.feed(enc("LINE1\r\n"))
      s.feed(enc("LINE2\r\n"))
      s.feed(enc("LINE3\r\n"))
      s.feed(enc("LINE4"))

      // Move cursor to row 1
      s.feed(enc("\x1b[2;1H"))
      // Delete 1 line (CSI M)
      s.feed(enc("\x1b[M"))

      // Row 0 should still be LINE0
      expect(s.getLine(0)[4]!.char).toBe("0")
      // Row 1 should now have LINE2 (pulled up)
      expect(s.getLine(1)[4]!.char).toBe("2")
      // Last row should be blank
      expect(s.getLine(4)[0]!.char).toBe("")
    })
  })

  // ── DECSTR soft reset — VT220 feature ──

  test("DECSTR (CSI ! p) resets modes but not screen", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("hello"))
    s.feed(new TextEncoder().encode("\x1b[?1h")) // application cursor on
    s.feed(new TextEncoder().encode("\x1b[?25l")) // cursor invisible
    s.feed(new TextEncoder().encode("\x1b=")) // application keypad on
    expect(s.getMode("applicationCursor")).toBe(true)
    expect(s.getCursor().visible).toBe(false)
    expect(s.getMode("applicationKeypad")).toBe(true)

    // Soft reset
    s.feed(new TextEncoder().encode("\x1b[!p"))

    // Modes should be reset
    expect(s.getMode("applicationCursor")).toBe(false)
    expect(s.getCursor().visible).toBe(true)
    expect(s.getMode("applicationKeypad")).toBe(false)

    // But content should still be there
    expect(s.getText()).toContain("hello")
  })

  // ── Device responses — VT220 ──

  test("DA1 response (CSI c) — VT220", () => {
    const onResponse = vi.fn()
    const s = createScreen({ cols: 80, rows: 24, onResponse })
    s.feed(new TextEncoder().encode("\x1b[c"))
    expect(onResponse).toHaveBeenCalledWith("\x1b[?62;1;2;6;7;8;9c")
  })

  test("DA2 response (CSI > c) — VT220", () => {
    const onResponse = vi.fn()
    const s = createScreen({ cols: 80, rows: 24, onResponse })
    s.feed(new TextEncoder().encode("\x1b[>c"))
    expect(onResponse).toHaveBeenCalledWith("\x1b[>1;10;0c")
  })

  test("DSR device status (CSI 5n)", () => {
    const onResponse = vi.fn()
    const s = createScreen({ cols: 80, rows: 24, onResponse })
    s.feed(new TextEncoder().encode("\x1b[5n"))
    expect(onResponse).toHaveBeenCalledWith("\x1b[0n")
  })

  test("DSR cursor position report (CSI 6n)", () => {
    const onResponse = vi.fn()
    const s = createScreen({ cols: 80, rows: 24, onResponse })
    s.feed(new TextEncoder().encode("\x1b[5;10H"))
    s.feed(new TextEncoder().encode("\x1b[6n"))
    expect(onResponse).toHaveBeenCalledWith("\x1b[5;10R")
  })

  // ── DECSED/DECSEL — VT220 selective erase ──

  describe("selective erase", () => {
    test("DECSED (CSI ? J) erases display", () => {
      const s = createScreen({ cols: 80, rows: 24 })
      s.feed(new TextEncoder().encode("hello"))
      // DECSED mode 2 — erase entire display
      s.feed(new TextEncoder().encode("\x1b[?2J"))
      expect(s.getText().trim()).toBe("")
    })

    test("DECSEL (CSI ? K) erases line", () => {
      const s = createScreen({ cols: 80, rows: 24 })
      s.feed(new TextEncoder().encode("hello world"))
      // Move cursor to col 5, DECSEL mode 0 — erase from cursor to end
      s.feed(new TextEncoder().encode("\x1b[1;6H\x1b[?K"))
      const text = s.getText()
      expect(text).toContain("hello")
      expect(text).not.toContain("world")
    })
  })

  // ── Cursor movement (inherited from VT100) ──

  test("cursor positioning via CSI H", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[5;10H"))
    expect(s.getCursor().x).toBe(9)
    expect(s.getCursor().y).toBe(4)
  })

  test("DECSC/DECRC saves and restores cursor", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[10;20H"))
    s.feed(new TextEncoder().encode("\x1b7"))
    s.feed(new TextEncoder().encode("\x1b[1;1H"))
    s.feed(new TextEncoder().encode("\x1b8"))
    expect(s.getCursor().x).toBe(19)
    expect(s.getCursor().y).toBe(9)
  })

  // ── Scroll regions (inherited from VT100) ──

  test("scroll region respects DECSTBM", () => {
    const s = createScreen({ cols: 80, rows: 10 })
    s.feed(new TextEncoder().encode("\x1b[3;7r"))
    expect(s.getCursor().x).toBe(0)
    expect(s.getCursor().y).toBe(0)
  })

  // ── Modes (inherited from VT100) ──

  test("autowrap mode", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    expect(s.getMode("autoWrap")).toBe(true)
    s.feed(new TextEncoder().encode("\x1b[?7l"))
    expect(s.getMode("autoWrap")).toBe(false)
  })

  test("application cursor mode (DECCKM)", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    expect(s.getMode("applicationCursor")).toBe(false)
    s.feed(new TextEncoder().encode("\x1b[?1h"))
    expect(s.getMode("applicationCursor")).toBe(true)
  })

  test("application keypad mode via DECKPAM/DECKPNM", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    expect(s.getMode("applicationKeypad")).toBe(false)
    s.feed(new TextEncoder().encode("\x1b="))
    expect(s.getMode("applicationKeypad")).toBe(true)
    s.feed(new TextEncoder().encode("\x1b>"))
    expect(s.getMode("applicationKeypad")).toBe(false)
  })

  // ── ESC sequences (inherited from VT100) ──

  test("IND (ESC D) moves cursor down", () => {
    const s = createScreen({ cols: 10, rows: 3 })
    s.feed(new TextEncoder().encode("LINE0\r\nLINE1\r\nLINE2"))
    s.feed(new TextEncoder().encode("\x1bD"))
    expect(s.getCursor().y).toBe(2)
  })

  test("RI (ESC M) moves cursor up", () => {
    const s = createScreen({ cols: 10, rows: 3 })
    s.feed(new TextEncoder().encode("\x1bM"))
    expect(s.getCursor().y).toBe(0)
  })

  test("NEL (ESC E) moves to next line col 0", () => {
    const s = createScreen({ cols: 10, rows: 3 })
    s.feed(new TextEncoder().encode("ABC"))
    s.feed(new TextEncoder().encode("\x1bE"))
    expect(s.getCursor().x).toBe(0)
    expect(s.getCursor().y).toBe(1)
  })

  test("RIS (ESC c) performs full reset", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("content"))
    s.feed(new TextEncoder().encode("\x1bc"))
    expect(s.getText().trim()).toBe("")
  })

  // ── Forward compatibility ──

  test("later color syntax cannot set a VT220 foreground color", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[38;5;208mX\x1b[0m"))
    s.feed(new TextEncoder().encode("\x1b[38;2;100;200;50mY\x1b[0m"))
    const cellX = s.getCell(0, 0)
    expect(cellX.char).toBe("X")
    expect(cellX.fg).toBeNull()
  })

  test("unknown private modes are silently ignored", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(new TextEncoder().encode("\x1b[?1000h"))
    s.feed(new TextEncoder().encode("\x1b[?2004h"))
    s.feed(new TextEncoder().encode("\x1b[?1049h"))
    s.feed(new TextEncoder().encode("ABC"))
    expect(s.getText()).toContain("ABC")
  })
})

const enc2 = new TextEncoder()
const feedStr = (screen: Vt220Screen, s: string) => screen.process(enc2.encode(s))

describe("snapshot / restore (vt220 subset)", () => {
  function scenarioScreen(): Vt220Screen {
    const screen = createVt220Screen({ cols: 20, rows: 4 })
    feedStr(screen, "\x1b]0;my-title\x07")
    feedStr(screen, "\x1b[?6h") // origin mode
    feedStr(screen, "\x1b[4h") // insert mode
    feedStr(screen, "\x1b[2;3r") // scroll region
    feedStr(screen, "\x1b[1;31mred\x1b[0m plain\r\n")
    feedStr(screen, "a\r\nb\r\nc\r\nd\r\ne\r\nf") // pushes rows into scrollback
    return screen
  }

  test("round-trips grid, scrollback, cursor, title, modes, and scroll region", () => {
    const original = scenarioScreen()
    const restored = createVt220Screen({ cols: 20, rows: 4 })
    restored.restore(original.snapshot())

    expect(restored.getText()).toBe(original.getText())
    expect(restored.getCursorPosition()).toEqual(original.getCursorPosition())
    expect(restored.getTitle()).toBe("")
    expect(restored.getScrollbackLength()).toBe(original.getScrollbackLength())
    for (const mode of ["originMode", "insertMode", "autoWrap", "reverseVideo"]) {
      expect(restored.getMode(mode)).toBe(original.getMode(mode))
    }
    expect(restored.getCell(0, 0)).toEqual(original.getCell(0, 0))
  })

  test("restored screens continue identically (parser + resize state survive)", () => {
    const original = scenarioScreen()
    feedStr(original, "\x1b[") // park the parser mid-CSI at a cut point
    const restored = createVt220Screen({ cols: 20, rows: 4 })
    restored.restore(original.snapshot())

    for (const screen of [original, restored]) {
      feedStr(screen, "2Jafter") // completes the parked CSI, then text
      screen.resize(30, 6)
      feedStr(screen, " wide")
    }
    expect(restored.getText()).toBe(original.getText())
    expect(restored.getCursorPosition()).toEqual(original.getCursorPosition())

    for (const bank of ["(", ")"]) {
      const pending = createVt220Screen({ cols: 20, rows: 4 })
      feedStr(pending, `A\x1b${bank}`)
      const continued = createVt220Screen({ cols: 20, rows: 4 })
      continued.restore(pending.snapshot())
      for (const screen of [pending, continued]) {
        feedStr(screen, "0Z")
        expect([screen.getCell(0, 0).char, screen.getCell(0, 1).char]).toEqual(["A", "Z"])
        expect(screen.getCursorPosition()).toEqual({ x: 2, y: 0 })
      }
    }
  })

  test("snapshot schema stays locked to the VT220 subset", () => {
    const snapshot = scenarioScreen().snapshot()
    expect(Object.keys(snapshot).sort()).toEqual(
      [
        "attrs",
        "cols",
        "cursor",
        "grid",
        "modes",
        "parser",
        "rows",
        "savedState",
        "scrollRegion",
        "scrollback",
        "scrollbackLimit",
        "tabStops", // HTS/TBC are VT220 controls; snapshot version 2 (#41591, @cto dba734ea)
        "title",
        "version",
        "viewportOffset",
      ].sort(),
    )
    // vterm-only capabilities must not leak into the vt220 schema.
    const flat = JSON.stringify(snapshot)
    for (const forbidden of ["altScreen", "sixel", "hyperlink", "kitty", "semanticZone", "clipboard", "mouse"]) {
      expect(flat).not.toContain(forbidden)
    }
  })

  test("restore refuses unknown versions and malformed shapes loudly", () => {
    const screen = createVt220Screen({ cols: 10, rows: 3 })
    const good = screen.snapshot()
    expect(() => screen.restore({ ...good, version: 3 as never })).toThrow(/version/)
    expect(() => screen.restore({ ...good, grid: "nope" as never })).toThrow(/grid/)
    expect(() => screen.restore(null as never)).toThrow(/Invalid/)
  })

  test("snapshot is a deep copy — later output does not mutate it", () => {
    const screen = createVt220Screen({ cols: 10, rows: 3 })
    feedStr(screen, "before")
    const snapshot = screen.snapshot()
    feedStr(screen, "\x1b[2Jafter")
    const restored = createVt220Screen({ cols: 10, rows: 3 })
    restored.restore(snapshot)
    expect(restored.getText()).toContain("before")
    expect(restored.getText()).not.toContain("after")
  })
})

// A private CSI changes a mode only as DECSET/DECRST — final byte h or l, plain numeric parameters
// (DECSED and DECSEL keep J and K). Every other private sequence is a function this engine does not have, so it
// is ignored, never run as a reset.
describe("private CSI other than DECSET/DECRST changes no mode", () => {
  const modes = [
    { code: 1, name: "applicationCursor" },
    { code: 4, name: "insertMode" },
    { code: 5, name: "reverseVideo" },
    { code: 6, name: "originMode" },
    { code: 7, name: "autoWrap" },
    { code: 25, name: "cursorVisible" },
    { code: 66, name: "applicationKeypad" },
  ]
  const queries = [
    { query: "DECRQM", sequence: (code: number) => `\x1b[?${code}$p` },
    { query: "XTSMGRAPHICS", sequence: () => "\x1b[?2;1;0S" },
    { query: "the kitty keyboard query", sequence: (code: number) => `\x1b[?${code}u` },
    { query: "an l after an intermediate", sequence: (code: number) => `\x1b[?${code}$l` },
  ]
  const cases = modes.flatMap((mode) => queries.map((query) => ({ ...mode, ...query })))

  test.each(cases)("$query after CSI ? $code h leaves $name set and sends no reply", ({ code, name, sequence }) => {
    const onResponse = vi.fn()
    const s = createScreen({ cols: 80, rows: 24, onResponse })
    // IRM is ANSI 4; private ?4 remains the query under test, never its setup.
    s.feed(new TextEncoder().encode(code === 4 ? "\x1b[4h" : `\x1b[?${code}h`))
    expect(s.getMode(name)).toBe(true)
    s.feed(new TextEncoder().encode(sequence(code)))
    expect(s.getMode(name)).toBe(true)
    expect(onResponse).not.toHaveBeenCalled()
  })
})

// @failure An untracked mode is fabricated as reset, or tracked state stops following set/reset.
// @level l0
// @consumer Terminal mode readers, including Termless and Terminfo.
test("mode readback distinguishes tracked set/reset from an untracked mode", () => {
  const screen = createVt220Screen({ cols: 20, rows: 4 })
  const encoder = new TextEncoder()
  const modes = [
    ["applicationCursor", 1],
    ["autoWrap", 7],
  ] as const
  for (const [name, number] of modes) {
    screen.process(encoder.encode(`\x1b[?${number}h`))
    expect(screen.getMode(name), `${name} set`).toBe(true)
    screen.process(encoder.encode(`\x1b[?${number}l`))
    expect(screen.getMode(name), `${name} reset`).toBe(false)
  }
  expect(screen.getMode("untracked-mode")).toBeNull()
})

// @failure Ignored input is reported as handled, invented from discarded syntax, or retained without a bound.
// @level l0 @consumer Public VT220 diagnostics and the Termless report forwarder.
describe("ignored OSC commands and SGR operands", () => {
  // @failure Native ignored mode/colour-stack commands are silent, or handled/query paths are falsely reported.
  // @level l0 @consumer Public ignored-sequence readers, including controlled Terminfo negatives.
  test("reports each ignored private mode and colour-stack command without reporting handled modes or queries", () => {
    const screen = createVt220Screen({ cols: 12, rows: 2 })
    feedStr(screen, "\x1b[?7l")
    expect(screen.getMode("autoWrap")).toBe(false)
    expect(screen.getUnhandledSequences()).toEqual([])
    feedStr(screen, "\x1b[?7;1000;1006h\x1b[?1000l\x1b[?20")
    expect(screen.getMode("autoWrap")).toBe(true)
    expect(screen.getUnhandledSequences()).toEqual([
      { kind: "csi", code: "?1000h" },
      { kind: "csi", code: "?1006h" },
      { kind: "csi", code: "?1000l" },
    ])
    feedStr(screen, "04h\x1b[#P\x1b[#Q")
    expect(screen.getUnhandledSequences().slice(3)).toEqual([
      { kind: "csi", code: "?2004h" },
      { kind: "csi", code: "#P" },
      { kind: "csi", code: "#Q" },
    ])
    feedStr(screen, "\x1b[?7$p\x1b[?1000$h\x1b[?9007199254740992h\x1b[#R\x1b[#{\x1b[#}\x1b[?1;5;6;7;25;66l")
    expect(screen.getUnhandledSequences()).toHaveLength(6)
    expect(screen.getMode("autoWrap")).toBe(false)
  })

  test("reports ignored numeric operands beside an applied handled control", () => {
    const screen = createVt220Screen({ cols: 20, rows: 4 })
    feedStr(screen, "\x1b[1mA")
    expect(screen.getUnhandledSequences()).toEqual([])
    expect(screen.getCell(0, 0).bold).toBe(true)
    feedStr(screen, "\x1b[3mB")
    expect(screen.getUnhandledSequences()).toEqual([{ kind: "csi", code: "3m" }])
    expect(screen.getCell(0, 1).fg).toBeNull()
    feedStr(screen, "\x1b[1;003;4mC")
    expect(screen.getCell(0, 2)).toMatchObject({ bold: true, underline: true })
    expect(screen.getUnhandledSequences()).toEqual([
      { kind: "csi", code: "3m" },
      { kind: "csi", code: "3m" },
    ])
    // These paths have no retained numeric operand to report; do not reconstruct one.
    feedStr(screen, "\x1b[4:3;9007199254740992m\x1b[>4;2m\x1b[3$m")
    expect(screen.getUnhandledSequences()).toHaveLength(2)
    feedStr(screen, "\x1b[0;1;4;5;7;22;24;25;27m")
    expect(screen.getUnhandledSequences()).toHaveLength(2)
  })

  test.each([
    { name: "BEL across chunks", chunks: ["\x1b]7", "77;private payload", "\x07"], code: "777" },
    { name: "ST across chunks", chunks: ["\x1b]777;private payload", "\x1b", "\\"], code: "777" },
    { name: "leading zero command", chunks: ["\x1b]000777;private payload", "\x07"], code: "777" },
    { name: "command without a payload", chunks: ["\x1b]777", "\x07"], code: "777" },
    { name: "unsafe command", chunks: ["\x1b]9007199254740992;private payload", "\x07"], code: null },
    { name: "nonnumeric first field", chunks: ["\x1b]777x;private payload", "\x07"], code: null },
    { name: "aborted ESC", chunks: ["\x1b]777;private payload", "\x1b["], code: null },
    { name: "incomplete command", chunks: ["\x1b]777;private payload"], code: null },
    { name: "overflow", chunks: ["\x1b]777;" + "x".repeat(4097), "\x07"], code: null },
  ])("reports only a numeric completed OSC: $name", ({ chunks, code }) => {
    const screen = createVt220Screen({ cols: 20, rows: 4 })
    // This engine handles no OSC: its applied control is a non-OSC sequence on the same reader.
    feedStr(screen, "\x1b[1mA")
    expect(screen.getCell(0, 0).bold).toBe(true)
    expect(screen.getUnhandledSequences()).toEqual([])
    for (const chunk of chunks) {
      expect(screen.getUnhandledSequences()).toEqual([])
      feedStr(screen, chunk)
    }
    expect(screen.getUnhandledSequences()).toEqual(code === null ? [] : [{ kind: "osc", code }])
    expect(screen.getTitle()).toBe("")
  })

  test("keeps copied instance history across soft reset and restore, clearing on reset and RIS", () => {
    const source = createVt220Screen({ cols: 20, rows: 4 })
    feedStr(source, "\x1b[3m\x1b]777;private payload")
    const screen = createVt220Screen({ cols: 20, rows: 4 })
    feedStr(screen, "\x1b[9m")
    screen.restore(source.snapshot())
    expect(screen.getUnhandledSequences()).toEqual([{ kind: "csi", code: "9m" }])
    feedStr(screen, "\x07\x07")
    const expected = [
      { kind: "csi", code: "9m" },
      { kind: "osc", code: "777" },
    ]
    expect(screen.getUnhandledSequences()).toEqual(expected)
    feedStr(screen, "\x1b[!p\x1b[0m")
    screen.resize(30, 5)
    expect(screen.getUnhandledSequences()).toEqual(expected)
    const copy = screen.getUnhandledSequences() as { kind: "osc" | "csi"; code: string }[]
    copy[0]!.code = "changed"
    copy.push({ kind: "osc", code: "2" })
    expect(screen.getUnhandledSequences()).toEqual(expected)
    expect(source.getUnhandledSequences()).toEqual([{ kind: "csi", code: "3m" }])
    screen.reset()
    expect(screen.getUnhandledSequences()).toEqual([])
    feedStr(screen, "\x1b[3m\x1bc")
    expect(screen.getUnhandledSequences()).toEqual([])
  })

  test.each(["osc", "csi"] as const)("bounds %s history by dropping oldest entries in bulk", (kind) => {
    const screen = createVt220Screen({ cols: 20, rows: 4 })
    const sequence = (n: number) => (kind === "osc" ? `\x1b]${n};private payload\x07` : `\x1b[${10000 + n}m`)
    const code = (n: number) => (kind === "osc" ? String(n) : `${10000 + n}m`)
    feedStr(screen, Array.from({ length: 2000 }, (_, n) => sequence(n)).join(""))
    expect(screen.getUnhandledSequences()).toHaveLength(2000)
    feedStr(screen, sequence(2000))
    const reports = screen.getUnhandledSequences()
    expect(reports).toHaveLength(1000)
    expect(reports[0]).toEqual({ kind, code: code(1001) })
    expect(reports.at(-1)).toEqual({ kind, code: code(2000) })
  })
})

// #41591: HTS (ESC H) and TBC (CSI g, CSI 3 g) are VT220 controls (EK-VT220-RM-001 Ch. 4, "Tab Stops"); the engine
// used to hard-code a stop every 8 columns.
describe("tab stops: HTS and TBC (#41591)", () => {
  const enc = (s: string) => new TextEncoder().encode(s)
  test("HTS at column 4, then TAB from column 0, lands on 4", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(enc("\x1b[1;5H\x1bH\x1b[1;1H\t"))
    expect(s.getCursor().x).toBe(4)
  })
  test("TBC 0 at column 8 clears that stop; TBC 3 clears all", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(enc("\x1b[1;9H\x1b[g\x1b[1;1H\t"))
    expect(s.getCursor().x).toBe(16)
    s.feed(enc("\x1b[3g\x1b[1;1H\t"))
    expect(s.getCursor().x).toBe(79)
  })
  test("custom stops (HTS, then TBC 0) survive snapshot and restore (snapshot version 2)", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.feed(enc("\x1b[1;6H\x1bH\x1b[1;9H\x1b[0g"))
    const snap = s.screen.snapshot()
    expect(snap.version).toBe(2)
    expect(snap.tabStops).toEqual([5, 16, 24, 32, 40, 48, 56, 64, 72])
    const restored = createScreen({ cols: 80, rows: 24 })
    restored.screen.restore(JSON.parse(JSON.stringify(snap)) as Vt220ScreenSnapshot)
    restored.feed(enc("\x1b[1;1H\t"))
    expect(restored.getCursor().x).toBe(5)
    restored.feed(enc("\t"))
    expect(restored.getCursor().x).toBe(16)
  })
  test("a version 1 snapshot restores with the default every-8 stops it was taken with", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    const { tabStops: _stops, ...rest } = s.screen.snapshot()
    const restored = createScreen({ cols: 80, rows: 24 })
    restored.feed(enc("\x1b[3g"))
    restored.screen.restore({ ...rest, version: 1 } as never)
    restored.feed(enc("\x1b[1;1H\t"))
    expect(restored.getCursor().x).toBe(8)
  })
  test("a snapshot taken after a narrowing resize restores, and TAB still stops at 8 (@dev/18 7e18656a)", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    s.resize(40, 24)
    const snap = s.screen.snapshot()
    expect(snap.tabStops).toEqual([8, 16, 24, 32])
    const restored = createScreen({ cols: 40, rows: 24 })
    restored.screen.restore(JSON.parse(JSON.stringify(snap)) as Vt220ScreenSnapshot)
    restored.feed(enc("\x1b[1;1H\t"))
    expect(restored.getCursor().x).toBe(8)
  })
  test("restore refuses tab stops outside the screen", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    const snap = s.screen.snapshot()
    expect(() => s.screen.restore({ ...snap, tabStops: [80] })).toThrow(/tabStops/)
    expect(() => s.screen.restore({ ...snap, tabStops: [1.5] })).toThrow(/tabStops/)
    expect(() => s.screen.restore({ ...snap, tabStops: [8, 8] })).toThrow(/tabStops: 8 appears twice/)
  })
  test("restore refuses an unknown snapshot version by name", () => {
    const s = createScreen({ cols: 80, rows: 24 })
    const snap = s.screen.snapshot()
    expect(() => s.screen.restore({ ...snap, version: 3 as never })).toThrow(/Unsupported vt220 snapshot version: 3/)
  })
})

// vt220.js models a real DEC terminal: a ground-state printable write keeps only the DEC repertoire, and anything
// outside it is ignored without moving the cursor (#41643, @cto 5d781149 Q1).
describe("ground-state printable writes keep only the DEC repertoire (#41643)", () => {
  const enc = (text: string) => new TextEncoder().encode(text)

  test.each([
    ["U+25CF BLACK CIRCLE", "\u25CF"],
    ["a flag emoji (two regional indicators)", "\u{1F1FA}\u{1F1F8}"],
    ["an emoji with VS16", "\u263A\uFE0F"],
    ["a CJK ideograph", "\u4E2D"],
    ["DEL", "\x7f"],
  ])("ignores %s", (_label, text) => {
    const s = createScreen({ cols: 8, rows: 2 })
    s.feed(enc(`A${text}X`))
    expect(s.getCell(0, 0).char).toBe("A")
    expect(s.getCell(0, 1).char).toBe("X")
    expect(s.getCell(0, 2).char).toBe("")
    expect(s.getCursor().x).toBe(2)
  })

  test("keeps every 7-bit graphic character", () => {
    const s = createScreen({ cols: 100, rows: 2 })
    const ascii = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)).join("")
    s.feed(enc(ascii))
    expect(s.getCursor().x).toBe(ascii.length)
    expect(s.getCell(0, 0x41 - 0x20).char).toBe("A")
    expect(s.getCell(0, 0x7e - 0x20).char).toBe("~")
  })

  test("a character-set designation still passes the 7-bit line-drawing bytes through", () => {
    const s = createScreen({ cols: 8, rows: 2 })
    s.feed(enc("\x1b(0lqk\x1b(Bx"))
    expect([0, 1, 2, 3].map((col) => s.getCell(0, col).char).join("")).toBe("lqkx")
    expect(s.getCursor().x).toBe(4)
  })

  test("keeps 0xA0-0xFF, the DEC Multinational right half", () => {
    const s = createScreen({ cols: 8, rows: 2 })
    s.feed(enc("\u00A0\u00E9\u00FFX"))
    expect([0, 1, 2, 3].map((col) => s.getCell(0, col).char)).toEqual(["\u00A0", "\u00E9", "\u00FF", "X"])
    expect(s.getCursor().x).toBe(4)
  })

  test("ignores the C1 range 0x80-0x9F as printable scalars", () => {
    const s = createScreen({ cols: 8, rows: 2 })
    s.feed(enc("A\u0080\u009FX"))
    expect(s.getCell(0, 1).char).toBe("X")
    expect(s.getCursor().x).toBe(2)
  })

  test.each([0, 1, 2])("keeps a DEC Multinational character with UTF-8 split at byte %i", (split) => {
    const s = createScreen({ cols: 8, rows: 2 })
    const bytes = enc("\u00E9")
    s.feed(bytes.subarray(0, split))
    s.feed(bytes.subarray(split))
    s.feed(enc("X"))
    expect(s.getCell(0, 0).char).toBe("\u00E9")
    expect(s.getCell(0, 1).char).toBe("X")
  })
})
