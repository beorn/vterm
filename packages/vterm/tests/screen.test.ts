import { describe, test, expect } from "vitest"
import { createVtermScreen, type Snapshot, type Color, type Cursor } from "../src/index.ts"

// Type-level proof the §9 migration window is over: these names no longer resolve.
// Each import errors (TS2305/TS2724 — "has no exported member"); if a name is ever
// re-added, the now-unneeded @ts-expect-error itself becomes a typecheck failure.
// @ts-expect-error — CellColor was deleted (§9 naming ruling); only Color is exported.
import type { CellColor as _CellColor } from "../src/index.ts"
// @ts-expect-error — ScreenSnapshot was deleted (§9 naming ruling); only Snapshot is exported.
import type { ScreenSnapshot as _ScreenSnapshot } from "../src/index.ts"
// @ts-expect-error — VtermScreenSnapshot was deleted (§9 naming ruling); only Snapshot is exported.
import type { VtermScreenSnapshot as _VtermScreenSnapshot } from "../src/index.ts"

const enc = new TextEncoder()

/** Helper: create a screen and process a string */
function screenWith(input: string, opts?: Parameters<typeof createVtermScreen>[0]) {
  const screen = createVtermScreen(opts)
  screen.process(enc.encode(input))
  return screen
}

// @failure Application output must not inject control bytes into replies sent back to a PTY.
// @level l0
// @consumer Embedders forwarding onResponse to terminal input.
describe("application fields in replies", () => {
  test.each([
    {
      name: "OSC 99 id",
      clean: "id_+.-7",
      sequence: (v: string) => `\x1b]99;i=${v}:p=?;\x1b\\`,
      expected: "\x1b]99;i=id_+.-7:p=?;o=always:p=title,body\x1b\\",
    },
    {
      name: "XTGETXRES name",
      clean: "7465726d4e616d65",
      sequence: (v: string) => `\x1bP+Q${v}\x1b\\`,
      expected: "\x1bP1+R7465726d4e616d65=767465726d\x1b\\",
      hostileExpected: "\x1bP0+R\x1b\\",
    },
    {
      name: "title",
      clean: "café☃",
      sequence: (v: string) => `\x1b]2;${v}\x07\x1b[21t`,
      expected: "\x1b]lcafé☃\x1b\\",
    },
    { name: "icon", clean: "icon", sequence: (v: string) => `\x1b]1;${v}\x07\x1b[20t`, expected: "\x1b]Licon\x1b\\" },
    {
      name: "locale",
      clean: "en_US.UTF-8",
      sequence: (v: string) => `\x1b]701;${v}\x07\x1b]701;?\x07`,
      expected: "\x1b]701;en_US.UTF-8\x1b\\",
    },
    {
      name: "APC G id",
      clean: "7",
      sequence: (v: string) => `\x1b_Ga=q,i=${v};\x1b\\`,
      expected: "\x1b_Gi=7;ENOTSUP\x1b\\",
    },
  ])("$name keeps clean bytes and removes hostile field controls", ({ clean, sequence, expected, hostileExpected }) => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (reply) => responses.push(reply) })
    screen.process(enc.encode(sequence(clean)))
    expect(responses).toEqual([expected])
    responses.length = 0
    const hostile = clean.slice(0, 1) + "\x00\t\n\r\x7f\u0080\u009f" + clean.slice(1)
    screen.process(enc.encode(sequence(hostile)))
    expect(responses).toEqual([hostileExpected ?? expected])
  })
})

// ═══════════════════════════════════════════════════════
// §9 naming ruling — canonical names only (aliases deleted)
// ═══════════════════════════════════════════════════════

describe("§9 naming ruling", () => {
  test("getRow returns cells (row = cells, line = text)", () => {
    const screen = screenWith("\x1b[1mHi\x1b[0m")
    const row = screen.getRow(0)
    expect(row[0]?.char).toBe("H")
    expect(row[0]?.bold).toBe(true)
  })

  test("getCursor returns {col,row}", () => {
    const screen = screenWith("hello")
    expect(screen.getCursor()).toEqual({ col: 5, row: 0 })
  })

  test("Color is the canonical shape", () => {
    const screen = screenWith("\x1b[38;2;255;100;0mX\x1b[0m")
    const c: Color | null = screen.getRow(0)[0]?.fg ?? null
    expect(c).toEqual({ r: 255, g: 100, b: 0 })
  })

  test("Snapshot is the canonical persist/restore value", () => {
    const screen = screenWith("world")
    const snap: Snapshot = screen.snapshot()
    const restored = createVtermScreen({ cols: snap.cols, rows: snap.rows })
    restored.restore(snap)
    expect(restored.getText()).toBe(screen.getText())
  })

  test("the deprecated methods are gone from the runtime object", () => {
    const screen = screenWith("x") as unknown as Record<string, unknown>
    expect(screen.getLine).toBeUndefined()
    expect(screen.getCursorPosition).toBeUndefined()
  })
})

// ═══════════════════════════════════════════════════════
// Basic / existing tests
// ═══════════════════════════════════════════════════════

describe("vterm screen", () => {
  /** @failure Untyped callers silently lose string input. @level l1 @consumer VtermScreen.process */
  test("process rejects string input with a named error", () => {
    const screen = createVtermScreen()
    // @ts-expect-error — JavaScript callers can pass strings despite the byte-only signature.
    expect(() => screen.process("X")).toThrow(TypeError)
  })

  test("creates with default dimensions", () => {
    const screen = createVtermScreen()
    expect(screen.cols).toBe(80)
    expect(screen.rows).toBe(24)
  })

  test("creates with custom dimensions", () => {
    const screen = createVtermScreen({ cols: 120, rows: 40 })
    expect(screen.cols).toBe(120)
    expect(screen.rows).toBe(40)
  })

  test("cursor starts at origin", () => {
    const screen = createVtermScreen()
    expect(screen.getCursor()).toEqual({ col: 0, row: 0 })
  })

  test("cursor is visible by default", () => {
    const screen = createVtermScreen()
    expect(screen.getCursorVisible()).toBe(true)
  })

  test("cursor shape defaults to block", () => {
    const screen = createVtermScreen()
    expect(screen.getCursorShape()).toBe("block")
  })

  test("reset returns to initial state", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("hello"))
    screen.reset()
    expect(screen.getCursor()).toEqual({ col: 0, row: 0 })
    expect(screen.getTitle()).toBe("")
  })

  test("autoWrap is on by default", () => {
    const screen = createVtermScreen()
    expect(screen.getMode("autoWrap")).toBe(true)
  })

  test("resize updates dimensions", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.resize(120, 40)
    expect(screen.cols).toBe(120)
    expect(screen.rows).toBe(40)
  })
})

// ═══════════════════════════════════════════════════════
// Text writing and cursor movement
// ═══════════════════════════════════════════════════════

describe("text writing", () => {
  test("writes text and advances cursor", () => {
    const screen = screenWith("hello")
    expect(screen.getCursor()).toEqual({ col: 5, row: 0 })
    expect(screen.getCell(0, 0).char).toBe("h")
    expect(screen.getCell(0, 4).char).toBe("o")
  })

  test("newline moves cursor down", () => {
    const screen = screenWith("hello\r\nworld")
    expect(screen.getCursor()).toEqual({ col: 5, row: 1 })
    expect(screen.getCell(1, 0).char).toBe("w")
  })

  test("carriage return moves cursor to start", () => {
    const screen = screenWith("hello\rworld")
    expect(screen.getCursor()).toEqual({ col: 5, row: 0 })
    expect(screen.getCell(0, 0).char).toBe("w")
  })

  test("backspace moves cursor back", () => {
    const screen = screenWith("ab\x08")
    expect(screen.getCursor()).toEqual({ col: 1, row: 0 })
  })

  test("tab advances to the next stop or the right margin after all stops are cleared", () => {
    const screen = screenWith("a\t")
    expect(screen.getCursor().col).toBe(8)
    screen.process(enc.encode("\t"))
    expect(screen.getCursor().col).toBe(16)
    screen.process(enc.encode("\t"))
    expect(screen.getCursor().col).toBe(24)
    // TBC removes destinations, but HT still advances to the right margin.
    screen.process(enc.encode("\x1b[3g\x1b[1;1H\t"))
    expect(screen.getCursor()).toEqual({ col: 79, row: 0 })
  })

  test("autowrap wraps at end of line", () => {
    const screen = createVtermScreen({ cols: 5, rows: 3 })
    screen.process(enc.encode("123456"))
    expect(screen.getCursor()).toEqual({ col: 1, row: 1 })
    expect(screen.getCell(1, 0).char).toBe("6")
  })
})

// ═══════════════════════════════════════════════════════
// Cursor movement sequences
// ═══════════════════════════════════════════════════════

describe("cursor movement", () => {
  test("CUP moves cursor to position", () => {
    const screen = screenWith("\x1b[5;10H")
    expect(screen.getCursor()).toEqual({ col: 9, row: 4 })
  })

  test("CUU moves cursor up", () => {
    const screen = screenWith("\x1b[5;1H\x1b[2A")
    expect(screen.getCursor()).toEqual({ col: 0, row: 2 })
  })

  test("CUD moves cursor down", () => {
    const screen = screenWith("\x1b[2B")
    expect(screen.getCursor()).toEqual({ col: 0, row: 2 })
  })

  test("CUF moves cursor forward", () => {
    const screen = screenWith("\x1b[5C")
    expect(screen.getCursor()).toEqual({ col: 5, row: 0 })
  })

  test("CUB moves cursor back", () => {
    const screen = screenWith("\x1b[10;1H\x1b[3D")
    expect(screen.getCursor()).toEqual({ col: 0, row: 9 }) // clamped at 0
  })

  test("CHA sets column", () => {
    const screen = screenWith("\x1b[15G")
    expect(screen.getCursor().col).toBe(14)
  })

  test("VPA sets row", () => {
    const screen = screenWith("\x1b[10d")
    expect(screen.getCursor().row).toBe(9)
  })

  test("CNL moves to next line start", () => {
    const screen = screenWith("hello\x1b[E")
    expect(screen.getCursor()).toEqual({ col: 0, row: 1 })
  })

  test("CPL moves to previous line start", () => {
    const screen = screenWith("\x1b[5;10H\x1b[2F")
    expect(screen.getCursor()).toEqual({ col: 0, row: 2 })
  })

  test("HVP moves cursor (same as CUP)", () => {
    const screen = screenWith("\x1b[3;7f")
    expect(screen.getCursor()).toEqual({ col: 6, row: 2 })
  })
})

// ═══════════════════════════════════════════════════════
// Erase operations
// ═══════════════════════════════════════════════════════

describe("erase operations", () => {
  test("ED 0 erases from cursor to end", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("aaaaaaaaaa"))
    screen.process(enc.encode("\x1b[1;5H")) // row 0, col 4
    screen.process(enc.encode("\x1b[0J"))
    expect(screen.getCell(0, 3).char).toBe("a")
    expect(screen.getCell(0, 4).char).toBe("")
  })

  test("ED 2 erases entire display", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("hello"))
    screen.process(enc.encode("\x1b[2J"))
    expect(screen.getCell(0, 0).char).toBe("")
  })

  test("EL 0 erases to end of line", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("1234567890"))
    screen.process(enc.encode("\x1b[1;5H\x1b[0K"))
    expect(screen.getCell(0, 3).char).toBe("4")
    expect(screen.getCell(0, 4).char).toBe("")
  })

  test("ECH erases characters at cursor", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("1234567890"))
    screen.process(enc.encode("\x1b[1;3H\x1b[3X"))
    expect(screen.getCell(0, 1).char).toBe("2")
    expect(screen.getCell(0, 2).char).toBe("")
    expect(screen.getCell(0, 4).char).toBe("")
    expect(screen.getCell(0, 5).char).toBe("6")
  })
})

// ═══════════════════════════════════════════════════════
// SGR attributes (existing from vt100)
// ═══════════════════════════════════════════════════════

describe("SGR attributes", () => {
  test("bold", () => {
    const screen = screenWith("\x1b[1mX")
    expect(screen.getCell(0, 0).bold).toBe(true)
  })

  test("faint", () => {
    const screen = screenWith("\x1b[2mX")
    expect(screen.getCell(0, 0).faint).toBe(true)
  })

  test("italic", () => {
    const screen = screenWith("\x1b[3mX")
    expect(screen.getCell(0, 0).italic).toBe(true)
  })

  test("underline single", () => {
    const screen = screenWith("\x1b[4mX")
    expect(screen.getCell(0, 0).underline).toBe("single")
  })

  test("underline curly (4:3)", () => {
    const screen = screenWith("\x1b[4:3mX")
    expect(screen.getCell(0, 0).underline).toBe("curly")
  })

  test("underline double (4:2)", () => {
    const screen = screenWith("\x1b[4:2mX")
    expect(screen.getCell(0, 0).underline).toBe("double")
  })

  test("underline dotted (4:4)", () => {
    const screen = screenWith("\x1b[4:4mX")
    expect(screen.getCell(0, 0).underline).toBe("dotted")
  })

  test("underline dashed (4:5)", () => {
    const screen = screenWith("\x1b[4:5mX")
    expect(screen.getCell(0, 0).underline).toBe("dashed")
  })

  test("strikethrough", () => {
    const screen = screenWith("\x1b[9mX")
    expect(screen.getCell(0, 0).strikethrough).toBe(true)
  })

  test("inverse", () => {
    const screen = screenWith("\x1b[7mX")
    expect(screen.getCell(0, 0).inverse).toBe(true)
  })

  test("hidden", () => {
    const screen = screenWith("\x1b[8mX")
    expect(screen.getCell(0, 0).hidden).toBe(true)
  })

  test("reset clears all attributes", () => {
    const screen = screenWith("\x1b[1;3;4;9mX\x1b[0mY")
    const x = screen.getCell(0, 0)
    expect(x.bold).toBe(true)
    expect(x.italic).toBe(true)
    expect(x.underline).toBe("single")
    expect(x.strikethrough).toBe(true)
    const y = screen.getCell(0, 1)
    expect(y.bold).toBe(false)
    expect(y.italic).toBe(false)
    expect(y.underline).toBe("none")
    expect(y.strikethrough).toBe(false)
  })

  test("16-color foreground", () => {
    const screen = screenWith("\x1b[31mX")
    expect(screen.getCell(0, 0).fg).toEqual({ r: 0x80, g: 0, b: 0 }) // Red
  })

  test("16-color background", () => {
    const screen = screenWith("\x1b[42mX")
    expect(screen.getCell(0, 0).bg).toEqual({ r: 0, g: 0x80, b: 0 }) // Green
  })

  test("256-color foreground", () => {
    const screen = screenWith("\x1b[38;5;196mX")
    expect(screen.getCell(0, 0).fg).toBeDefined()
    expect(screen.getCell(0, 0).fg!.r).toBe(0xff)
  })

  test("24-bit truecolor foreground", () => {
    const screen = screenWith("\x1b[38;2;100;150;200mX")
    expect(screen.getCell(0, 0).fg).toEqual({ r: 100, g: 150, b: 200 })
  })

  test("24-bit truecolor background", () => {
    const screen = screenWith("\x1b[48;2;50;75;100mX")
    expect(screen.getCell(0, 0).bg).toEqual({ r: 50, g: 75, b: 100 })
  })

  test("bright foreground 90-97", () => {
    const screen = screenWith("\x1b[91mX")
    expect(screen.getCell(0, 0).fg).toEqual({ r: 0xff, g: 0, b: 0 }) // Bright red
  })

  test("bright background 100-107", () => {
    const screen = screenWith("\x1b[102mX")
    expect(screen.getCell(0, 0).bg).toEqual({ r: 0, g: 0xff, b: 0 }) // Bright green
  })

  test("SGR 22 resets bold and faint", () => {
    const screen = screenWith("\x1b[1;2mX\x1b[22mY")
    expect(screen.getCell(0, 1).bold).toBe(false)
    expect(screen.getCell(0, 1).faint).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// NEW: SGR blink (5, 6, 25)
// ═══════════════════════════════════════════════════════

describe("SGR blink", () => {
  test("slow blink (SGR 5)", () => {
    const screen = screenWith("\x1b[5mX")
    expect(screen.getCell(0, 0).blink).toBe(true)
  })

  test("rapid blink (SGR 6)", () => {
    const screen = screenWith("\x1b[6mX")
    expect(screen.getCell(0, 0).blink).toBe(true)
  })

  test("blink off (SGR 25)", () => {
    const screen = screenWith("\x1b[5mX\x1b[25mY")
    expect(screen.getCell(0, 0).blink).toBe(true)
    expect(screen.getCell(0, 1).blink).toBe(false)
  })

  test("reset clears blink", () => {
    const screen = screenWith("\x1b[5mX\x1b[0mY")
    expect(screen.getCell(0, 0).blink).toBe(true)
    expect(screen.getCell(0, 1).blink).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// NEW: SGR overline (53, 55)
// ═══════════════════════════════════════════════════════

describe("SGR overline", () => {
  test("overline on (SGR 53)", () => {
    const screen = screenWith("\x1b[53mX")
    expect(screen.getCell(0, 0).overline).toBe(true)
  })

  test("overline off (SGR 55)", () => {
    const screen = screenWith("\x1b[53mX\x1b[55mY")
    expect(screen.getCell(0, 0).overline).toBe(true)
    expect(screen.getCell(0, 1).overline).toBe(false)
  })

  test("reset clears overline", () => {
    const screen = screenWith("\x1b[53mX\x1b[0mY")
    expect(screen.getCell(0, 1).overline).toBe(false)
  })

  test("overline combined with other attributes", () => {
    const screen = screenWith("\x1b[1;53mX")
    const cell = screen.getCell(0, 0)
    expect(cell.bold).toBe(true)
    expect(cell.overline).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════
// NEW: SGR underline color (58, 59)
// ═══════════════════════════════════════════════════════

describe("SGR underline color", () => {
  test("underline color with 256-color (58;5;N)", () => {
    const screen = screenWith("\x1b[4m\x1b[58;5;196mX")
    const cell = screen.getCell(0, 0)
    expect(cell.underline).toBe("single")
    expect(cell.underlineColor).toBeDefined()
    expect(cell.underlineColor!.r).toBe(0xff)
  })

  test("underline color with truecolor (58;2;R;G;B)", () => {
    const screen = screenWith("\x1b[4m\x1b[58;2;100;200;50mX")
    const cell = screen.getCell(0, 0)
    expect(cell.underlineColor).toEqual({ r: 100, g: 200, b: 50 })
  })

  test("underline color reset (SGR 59)", () => {
    const screen = screenWith("\x1b[4;58;2;100;200;50mX\x1b[59mY")
    expect(screen.getCell(0, 0).underlineColor).toEqual({ r: 100, g: 200, b: 50 })
    expect(screen.getCell(0, 1).underlineColor).toBeNull()
  })

  test("full reset clears underline color", () => {
    const screen = screenWith("\x1b[58;2;100;200;50mX\x1b[0mY")
    expect(screen.getCell(0, 1).underlineColor).toBeNull()
  })
})

// ═══════════════════════════════════════════════════════
// NEW: Cursor shape (DECSCUSR)
// ═══════════════════════════════════════════════════════

describe("cursor shape (DECSCUSR)", () => {
  test("default is blinking block", () => {
    const screen = createVtermScreen()
    expect(screen.getCursorShape()).toBe("block")
    expect(screen.getCursorBlinking()).toBe(true)
  })

  test("CSI 0 SP q = blinking block", () => {
    const screen = screenWith("\x1b[0 q")
    expect(screen.getCursorShape()).toBe("block")
    expect(screen.getCursorBlinking()).toBe(true)
  })

  test("CSI 1 SP q = blinking block", () => {
    const screen = screenWith("\x1b[1 q")
    expect(screen.getCursorShape()).toBe("block")
    expect(screen.getCursorBlinking()).toBe(true)
  })

  test("CSI 2 SP q = steady block", () => {
    const screen = screenWith("\x1b[2 q")
    expect(screen.getCursorShape()).toBe("block")
    expect(screen.getCursorBlinking()).toBe(false)
  })

  test("CSI 3 SP q = blinking underline", () => {
    const screen = screenWith("\x1b[3 q")
    expect(screen.getCursorShape()).toBe("underline")
    expect(screen.getCursorBlinking()).toBe(true)
  })

  test("CSI 4 SP q = steady underline", () => {
    const screen = screenWith("\x1b[4 q")
    expect(screen.getCursorShape()).toBe("underline")
    expect(screen.getCursorBlinking()).toBe(false)
  })

  test("CSI 5 SP q = blinking bar", () => {
    const screen = screenWith("\x1b[5 q")
    expect(screen.getCursorShape()).toBe("bar")
    expect(screen.getCursorBlinking()).toBe(true)
  })

  test("CSI 6 SP q = steady bar", () => {
    const screen = screenWith("\x1b[6 q")
    expect(screen.getCursorShape()).toBe("bar")
    expect(screen.getCursorBlinking()).toBe(false)
  })

  test("reset restores default cursor shape", () => {
    const screen = screenWith("\x1b[6 q")
    screen.reset()
    expect(screen.getCursorShape()).toBe("block")
    expect(screen.getCursorBlinking()).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════
// NEW: REP (repeat previous character)
// ═══════════════════════════════════════════════════════

describe("REP (CSI Ps b)", () => {
  test("repeats last character", () => {
    const screen = screenWith("X\x1b[3b")
    expect(screen.getCell(0, 0).char).toBe("X")
    expect(screen.getCell(0, 1).char).toBe("X")
    expect(screen.getCell(0, 2).char).toBe("X")
    expect(screen.getCell(0, 3).char).toBe("X")
    expect(screen.getCursor().col).toBe(4)
  })

  test("repeats with default count of 1", () => {
    const screen = screenWith("A\x1b[b")
    expect(screen.getCell(0, 0).char).toBe("A")
    expect(screen.getCell(0, 1).char).toBe("A")
    expect(screen.getCursor().col).toBe(2)
  })

  test("does nothing if no previous character", () => {
    const screen = screenWith("\x1b[3b")
    expect(screen.getCursor().col).toBe(0)
  })

  test("preserves attributes of repeated character", () => {
    const screen = screenWith("\x1b[1mA\x1b[2b")
    expect(screen.getCell(0, 1).char).toBe("A")
    expect(screen.getCell(0, 1).bold).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════
// NEW: DA1 / DA2 responses
// ═══════════════════════════════════════════════════════

describe("DA1 / DA2 responses", () => {
  test("DA1 responds with device attributes", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[c"))
    expect(responses).toEqual(["\x1b[?62;4c"])
  })

  test("DA1 with explicit 0 param", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[0c"))
    expect(responses).toEqual(["\x1b[?62;4c"])
  })

  test("DA2 responds with secondary attributes", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[>c"))
    expect(responses).toEqual(["\x1b[>1;100;0c"])
  })

  test("no response without callback", () => {
    // Should not throw
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[c"))
    screen.process(enc.encode("\x1b[>c"))
  })
})

// ═══════════════════════════════════════════════════════
// NEW: DSR (device status report)
// ═══════════════════════════════════════════════════════

describe("DSR (device status report)", () => {
  test("DSR 5 reports OK status", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[5n"))
    expect(responses).toEqual(["\x1b[0n"])
  })

  test("DSR 6 reports cursor position", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[5;10H")) // Move cursor to row 5, col 10
    screen.process(enc.encode("\x1b[6n"))
    expect(responses).toEqual(["\x1b[5;10R"])
  })

  test("DSR 6 at origin reports 1;1", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[6n"))
    expect(responses).toEqual(["\x1b[1;1R"])
  })
})

// ═══════════════════════════════════════════════════════
// NEW: DECRPM (mode reporting)
// ═══════════════════════════════════════════════════════

describe("DECRPM (mode reporting)", () => {
  test("reports autoWrap mode as set", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[?7$p"))
    expect(responses).toEqual(["\x1b[?7;1$y"]) // 1 = set
  })

  test("reports origin mode as reset", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[?6$p"))
    expect(responses).toEqual(["\x1b[?6;2$y"]) // 2 = reset
  })

  test("reports cursor visible as set", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[?25$p"))
    expect(responses).toEqual(["\x1b[?25;1$y"])
  })

  test("reports cursor visible after hide as reset", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[?25l")) // Hide cursor
    screen.process(enc.encode("\x1b[?25$p"))
    expect(responses).toEqual(["\x1b[?25;2$y"])
  })

  test("reports bracketed paste mode", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[?2004h")) // Enable bracketed paste
    screen.process(enc.encode("\x1b[?2004$p"))
    expect(responses).toEqual(["\x1b[?2004;1$y"])
  })

  test("reports synchronized output mode", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[?2026$p"))
    expect(responses).toEqual(["\x1b[?2026;2$y"]) // Not set by default
  })

  test("reports unknown mode as 0", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[?9999$p"))
    expect(responses).toEqual(["\x1b[?9999;0$y"])
  })
})

// ═══════════════════════════════════════════════════════
// NEW: OSC 8 (hyperlinks)
// ═══════════════════════════════════════════════════════

describe("OSC 8 hyperlinks", () => {
  test("sets hyperlink on cells (BEL terminated)", () => {
    const screen = screenWith("\x1b]8;;https://example.com\x07link\x1b]8;;\x07")
    expect(screen.getCell(0, 0).char).toBe("l")
    expect(screen.getCell(0, 0).url).toBe("https://example.com")
    expect(screen.getCell(0, 1).url).toBe("https://example.com")
    expect(screen.getCell(0, 3).url).toBe("https://example.com")
  })

  test("closing hyperlink sets url to null", () => {
    const screen = screenWith("\x1b]8;;https://example.com\x07AB\x1b]8;;\x07CD")
    expect(screen.getCell(0, 0).url).toBe("https://example.com")
    expect(screen.getCell(0, 1).url).toBe("https://example.com")
    expect(screen.getCell(0, 2).url).toBeNull()
    expect(screen.getCell(0, 3).url).toBeNull()
  })

  test("hyperlink with ST terminator", () => {
    const screen = screenWith("\x1b]8;;https://test.org\x1b\\text\x1b]8;;\x1b\\")
    expect(screen.getCell(0, 0).url).toBe("https://test.org")
    expect(screen.getCell(0, 3).url).toBe("https://test.org")
  })

  test("hyperlink with params", () => {
    const screen = screenWith("\x1b]8;id=foo;https://example.com\x07X\x1b]8;;\x07")
    expect(screen.getCell(0, 0).url).toBe("https://example.com")
  })

  test("reset clears hyperlink", () => {
    const screen = screenWith("\x1b]8;;https://example.com\x07X")
    screen.reset()
    screen.process(enc.encode("Y"))
    expect(screen.getCell(0, 0).url).toBeNull()
  })
})

// ═══════════════════════════════════════════════════════
// NEW: DEC Special Graphics character set
// ═══════════════════════════════════════════════════════

describe("DEC Special Graphics character set", () => {
  test("ESC ( 0 activates line drawing", () => {
    const screen = screenWith("\x1b(0lqqk")
    expect(screen.getCell(0, 0).char).toBe("\u250c") // ┌
    expect(screen.getCell(0, 1).char).toBe("\u2500") // ─
    expect(screen.getCell(0, 2).char).toBe("\u2500") // ─
    expect(screen.getCell(0, 3).char).toBe("\u2510") // ┐
  })

  test("ESC ( B deactivates line drawing", () => {
    const screen = screenWith("\x1b(0q\x1b(Bq")
    expect(screen.getCell(0, 0).char).toBe("\u2500") // ─ (line drawing)
    expect(screen.getCell(0, 1).char).toBe("q") // Normal q
  })

  test("G0 and G1 designations remain independent while SO and SI select GL", () => {
    const screen = screenWith("A\x1b(B\x1b)0l\x0el\x0flZ", { cols: 10, rows: 2 })
    expect(Array.from({ length: 5 }, (_, col) => screen.getCell(0, col).char)).toEqual(["A", "l", "┌", "l", "Z"])
    expect(screen.snapshot().unicode).toMatchObject({ charsetG0: false, charsetG1: true, activeG1: false })

    const opposite = screenWith("\x1b(0\x1b)B\x0el\x0fl", { cols: 10, rows: 2 })
    expect([opposite.getCell(0, 0).char, opposite.getCell(0, 1).char]).toEqual(["l", "┌"])
  })

  test.each(["\x1b[!p", "\x1bc"])("%s resets both designations and GL selection", (reset) => {
    const screen = screenWith("\x1b(0\x1b)0\x0e", { cols: 10, rows: 2 })
    screen.process(enc.encode(reset + "l"))
    expect(screen.getCell(0, 0).char).toBe("l")
    expect(screen.snapshot().unicode).toMatchObject({ charsetG0: false, charsetG1: false, activeG1: false })
  })

  test("DECSC and DECRC save and restore both designations and GL selection", () => {
    const screen = screenWith("\x1b(0\x1b)0\x0e\x1b7\x1b(B\x1b)B\x0f\x1b8l", { cols: 10, rows: 2 })
    expect(screen.getCell(0, 0).char).toBe("┌")
    expect(screen.snapshot().savedState).toMatchObject({ charsetG0: true, charsetG1: true, activeG1: true })
    expect(screen.snapshot().unicode).toMatchObject({ charsetG0: true, charsetG1: true, activeG1: true })
  })

  test("full box drawing", () => {
    const screen = screenWith("\x1b(0lqkxxx")
    expect(screen.getCell(0, 0).char).toBe("\u250c") // ┌
    expect(screen.getCell(0, 1).char).toBe("\u2500") // ─
    expect(screen.getCell(0, 2).char).toBe("\u2510") // ┐
    expect(screen.getCell(0, 3).char).toBe("\u2502") // │
  })

  test("vertical line character", () => {
    const screen = screenWith("\x1b(0x")
    expect(screen.getCell(0, 0).char).toBe("\u2502") // │
  })

  test("intersection character", () => {
    const screen = screenWith("\x1b(0n")
    expect(screen.getCell(0, 0).char).toBe("\u253c") // ┼
  })

  test("tee characters", () => {
    const screen = screenWith("\x1b(0tuvw")
    expect(screen.getCell(0, 0).char).toBe("\u251c") // ├
    expect(screen.getCell(0, 1).char).toBe("\u2524") // ┤
    expect(screen.getCell(0, 2).char).toBe("\u2534") // ┴
    expect(screen.getCell(0, 3).char).toBe("\u252c") // ┬
  })

  test("corner characters", () => {
    const screen = screenWith("\x1b(0jklm")
    expect(screen.getCell(0, 0).char).toBe("\u2518") // ┘
    expect(screen.getCell(0, 1).char).toBe("\u2510") // ┐
    expect(screen.getCell(0, 2).char).toBe("\u250c") // ┌
    expect(screen.getCell(0, 3).char).toBe("\u2514") // └
  })

  test("special symbols", () => {
    const screen = screenWith("\x1b(0afg")
    expect(screen.getCell(0, 0).char).toBe("\u2592") // ▒
    expect(screen.getCell(0, 1).char).toBe("\u00b0") // °
    expect(screen.getCell(0, 2).char).toBe("\u00b1") // ±
  })

  test("unmapped characters pass through", () => {
    const screen = screenWith("\x1b(0ABC")
    expect(screen.getCell(0, 0).char).toBe("A")
    expect(screen.getCell(0, 1).char).toBe("B")
    expect(screen.getCell(0, 2).char).toBe("C")
  })

  test("reset clears charset", () => {
    const screen = screenWith("\x1b(0")
    screen.reset()
    screen.process(enc.encode("q"))
    expect(screen.getCell(0, 0).char).toBe("q") // Normal q
  })
})

// ═══════════════════════════════════════════════════════
// NEW: DECSTR (soft terminal reset)
// ═══════════════════════════════════════════════════════

describe("DECSTR (soft terminal reset)", () => {
  test("resets insert mode", () => {
    const screen = screenWith("\x1b[4h") // ANSI IRM
    expect(screen.getMode("insertMode")).toBe(true)
    screen.process(enc.encode("\x1b[!p"))
    expect(screen.getMode("insertMode")).toBe(false)
  })

  test("resets origin mode", () => {
    const screen = screenWith("\x1b[?6h")
    expect(screen.getMode("originMode")).toBe(true)
    screen.process(enc.encode("\x1b[!p"))
    expect(screen.getMode("originMode")).toBe(false)
  })

  test("restores autowrap", () => {
    const screen = screenWith("\x1b[?7l") // Disable autowrap
    expect(screen.getMode("autoWrap")).toBe(false)
    screen.process(enc.encode("\x1b[!p"))
    expect(screen.getMode("autoWrap")).toBe(true)
  })

  test("restores cursor visibility", () => {
    const screen = screenWith("\x1b[?25l") // Hide cursor
    expect(screen.getCursorVisible()).toBe(false)
    screen.process(enc.encode("\x1b[!p"))
    expect(screen.getCursorVisible()).toBe(true)
  })

  test("resets cursor shape to blinking block", () => {
    const screen = screenWith("\x1b[6 q") // Steady bar
    expect(screen.getCursorShape()).toBe("bar")
    screen.process(enc.encode("\x1b[!p"))
    expect(screen.getCursorShape()).toBe("block")
    expect(screen.getCursorBlinking()).toBe(true)
  })

  test("resets attributes", () => {
    const screen = screenWith("\x1b[1;3;31mX\x1b[!p")
    screen.process(enc.encode("Y"))
    const cell = screen.getCell(0, 1)
    expect(cell.bold).toBe(false)
    expect(cell.italic).toBe(false)
    expect(cell.fg).toBeNull()
  })

  test("resets character set", () => {
    const screen = screenWith("\x1b(0\x1b[!p")
    screen.process(enc.encode("q"))
    expect(screen.getCell(0, 0).char).toBe("q") // Not line drawing
  })

  test("moves cursor to home", () => {
    const screen = screenWith("\x1b[10;20H\x1b[!p")
    expect(screen.getCursor()).toEqual({ col: 0, row: 0 })
  })
})

// ═══════════════════════════════════════════════════════
// NEW: XTVERSION
// ═══════════════════════════════════════════════════════

describe("XTVERSION", () => {
  test("responds with version string", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[>0q"))
    expect(responses).toEqual(["\x1bP>|vterm.js 0.1.0\x1b\\"])
  })

  test("responds to bare >q", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b[>q"))
    expect(responses).toEqual(["\x1bP>|vterm.js 0.1.0\x1b\\"])
  })
})

// ═══════════════════════════════════════════════════════
// NEW: Synchronized output (mode 2026)
// ═══════════════════════════════════════════════════════

describe("synchronized output (mode 2026)", () => {
  test("off by default", () => {
    const screen = createVtermScreen()
    expect(screen.getMode("syncOutput")).toBe(false)
  })

  test("can be enabled", () => {
    const screen = screenWith("\x1b[?2026h")
    expect(screen.getMode("syncOutput")).toBe(true)
  })

  test("can be disabled", () => {
    const screen = screenWith("\x1b[?2026h\x1b[?2026l")
    expect(screen.getMode("syncOutput")).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// NEW: SGR mouse (mode 1006)
// ═══════════════════════════════════════════════════════

describe("SGR mouse mode (1006)", () => {
  test("off by default", () => {
    const screen = createVtermScreen()
    expect(screen.getMode("sgrMouse")).toBe(false)
  })

  test("can be enabled", () => {
    const screen = screenWith("\x1b[?1006h")
    expect(screen.getMode("sgrMouse")).toBe(true)
  })

  test("can be disabled", () => {
    const screen = screenWith("\x1b[?1006h\x1b[?1006l")
    expect(screen.getMode("sgrMouse")).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// NEW: Mouse tracking modes
// ═══════════════════════════════════════════════════════

describe("mouse tracking modes", () => {
  // @failure Selecting or resetting a mouse encoding overwrites the active tracking protocol.
  // @level l0
  // @consumer Mouse adapters reading engine mode state and applications querying independent DEC modes.
  test.each([1015, 1016])("encoding %s preserves tracking and independent mode replies", (encoding) => {
    const replies: string[] = []
    const screen = createVtermScreen({ onResponse: (reply) => replies.push(reply) })
    screen.process(enc.encode(`\x1b[?1002h\x1b[?${encoding}h`))
    expect(screen.snapshot().modes.mouseTrackingMode).toBe(1002)
    screen.process(enc.encode(`\x1b[?1000$p\x1b[?1002$p\x1b[?${encoding}$p`))
    expect(replies).toEqual(["\x1b[?1000;2$y", "\x1b[?1002;1$y", `\x1b[?${encoding};1$y`])
    const restored = createVtermScreen()
    restored.restore(screen.snapshot())
    expect(restored.signals.modes$.get()).toMatchObject({
      mouseTrackingMode: 1002,
      urxvtMouse: encoding === 1015,
      pixelMouse: encoding === 1016,
    })
    restored.reset()
    expect(restored.signals.modes$.get()).toMatchObject({ urxvtMouse: false, pixelMouse: false })
    screen.process(enc.encode(`\x1b[?${encoding}l`))
    expect(screen.getMode("mouseTracking")).toBe(true)
    expect(screen.snapshot().modes.mouseTrackingMode).toBe(1002)
    if (encoding === 1016) expect(screen.getMode("pixelMouse")).toBe(false)
  })

  test("1000 basic tracking", () => {
    const screen = screenWith("\x1b[?1000h")
    expect(screen.getMode("mouseTracking")).toBe(true)
  })

  test("1002 button tracking", () => {
    const screen = screenWith("\x1b[?1002h")
    expect(screen.getMode("mouseTracking")).toBe(true)
  })

  test("1003 all-motion tracking", () => {
    const screen = screenWith("\x1b[?1003h")
    expect(screen.getMode("mouseTracking")).toBe(true)
  })

  test("disabling mouse tracking", () => {
    const screen = screenWith("\x1b[?1000h\x1b[?1000l")
    expect(screen.getMode("mouseTracking")).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// OSC title
// ═══════════════════════════════════════════════════════

describe("OSC title", () => {
  // Snapshots are durable state; previous title tests could not detect dropped independent labels.
  test("JSON snapshots preserve distinct and empty icon labels, with legacy fallback only on restore", () => {
    const source = screenWith("\x1b]2;window\x07\x1b]1;icon\x07", { cols: 8, rows: 2 })
    const original = source.snapshot()
    expect(Object.hasOwn(original, "iconLabel")).toBe(true)
    expect(Reflect.get(original, "iconLabel")).toBe("icon")
    const restored = createVtermScreen()
    restored.restore(JSON.parse(JSON.stringify(original)) as Snapshot)
    expect(restored.snapshot()).toEqual(original)
    source.process(enc.encode("\x1b]1;\x07"))
    const empty = source.snapshot()
    expect(Reflect.get(empty, "iconLabel")).toBe("")
    restored.restore(empty)
    expect(Reflect.get(restored.snapshot(), "iconLabel")).toBe("")
    const legacy = structuredClone(original)
    Reflect.deleteProperty(legacy, "iconLabel")
    const before = structuredClone(legacy)
    restored.restore(legacy)
    expect(Reflect.get(restored.snapshot(), "iconLabel")).toBe("window")
    expect(legacy).toEqual(before)
    restored.process(enc.encode("\x1b]2;changed-window\x07"))
    expect(Reflect.get(restored.snapshot(), "iconLabel")).toBe("window")
  })

  test("own malformed iconLabel rejects atomically rather than using legacy fallback", () => {
    const target = screenWith("target\x1b]0;target-label\x07", { cols: 8, rows: 2 })
    const before = target.snapshot()
    for (const invalid of [undefined, null, 1, {}, []]) {
      const donor = screenWith("donor\x1b]2;donor-window\x07", { cols: 10, rows: 3 }).snapshot()
      Reflect.set(donor, "iconLabel", invalid)
      const inputBefore = structuredClone(donor)
      expect(() => target.restore(donor)).toThrow("Invalid vterm snapshot iconLabel")
      expect(target.snapshot()).toEqual(before)
      expect(donor).toEqual(inputBefore)
    }
  })

  test("OSC 0 sets title (BEL)", () => {
    const screen = screenWith("\x1b]0;My Title\x07")
    expect(screen.getTitle()).toBe("My Title")
  })

  test("OSC 2 sets title (BEL)", () => {
    const screen = screenWith("\x1b]2;Window Title\x07")
    expect(screen.getTitle()).toBe("Window Title")
  })

  test("OSC 0 sets title (ST)", () => {
    const screen = screenWith("\x1b]0;My Title\x1b\\")
    expect(screen.getTitle()).toBe("My Title")
  })
})

// ═══════════════════════════════════════════════════════
// NEW: OSC 10/11 (color queries)
// ═══════════════════════════════════════════════════════

describe("OSC 10/11 color queries", () => {
  test("OSC 10 responds with foreground color", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b]10;?\x07"))
    expect(responses).toEqual(["\x1b]10;rgb:ffff/ffff/ffff\x1b\\"])
  })

  test("OSC 11 responds with background color", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    screen.process(enc.encode("\x1b]11;?\x07"))
    expect(responses).toEqual(["\x1b]11;rgb:0000/0000/0000\x1b\\"])
  })
})

// ═══════════════════════════════════════════════════════
// NEW: OSC 52 (clipboard)
// ═══════════════════════════════════════════════════════

describe("OSC 52 clipboard", () => {
  // #38825 (@cto 18db9fba): a set is not answered. No terminal echoes a clipboard write, and an echo reads as a
  // read-back that never happened.
  test("stores clipboard content and answers a set with nothing", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    const base64 = btoa("hello world")
    screen.process(enc.encode(`\x1b]52;c;${base64}\x07`))
    expect(responses).toEqual([])
    expect(screen.getClipboard()).toBe("hello world")
  })

  // @failure The embedder can't see what an OSC 52 set handed the library, so a clipboard write can only be graded
  //   from the read-back, which is read evidence (#38825, @cpo/term 3ad6dc0e).
  test("hands each set to onClipboardWrite as received, before decoding; a query never calls it", () => {
    const writes: Array<[string, string]> = []
    const responses: string[] = []
    const screen = createVtermScreen({
      onClipboardWrite: (selector, base64) => writes.push([selector, base64]),
      onResponse: (d) => responses.push(d),
    })
    screen.process(enc.encode(`\x1b]52;c;${btoa("one")}\x07`))
    screen.process(enc.encode("\x1b]52;pc;not base64!\x1b\\"))
    screen.process(enc.encode("\x1b]52;c;?\x07"))
    expect(writes).toEqual([
      ["c", btoa("one")],
      ["pc", "not base64!"],
    ])
    // The control: the query is answered, so silence above is the set's own.
    expect(responses).toEqual([`\x1b]52;c;\x1b\\`])
  })

  test("queries clipboard content", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (d) => responses.push(d) })
    const base64 = btoa("test data")
    screen.process(enc.encode(`\x1b]52;c;${base64}\x07`))
    responses.length = 0 // Clear the set response
    screen.process(enc.encode("\x1b]52;c;?\x07"))
    expect(responses.length).toBe(1)
    expect(responses[0]).toContain(base64)
  })
})

// ═══════════════════════════════════════════════════════
// Scroll operations
// ═══════════════════════════════════════════════════════

describe("scroll operations", () => {
  test("SU scrolls up", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("line1\r\nline2\r\nline3"))
    screen.process(enc.encode("\x1b[S")) // Scroll up 1
    expect(screen.getCell(0, 0).char).toBe("l") // line2
    expect(screen.getCell(0, 4).char).toBe("2")
  })

  test("SD scrolls down", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("line1\r\nline2\r\nline3"))
    screen.process(enc.encode("\x1b[T")) // Scroll down 1
    expect(screen.getCell(0, 0).char).toBe("") // New empty row
    expect(screen.getCell(1, 0).char).toBe("l") // line1
  })

  test("IND scrolls at bottom", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("line1\r\nline2\r\nline3"))
    screen.process(enc.encode("\x1bD")) // IND
    expect(screen.getCell(0, 4).char).toBe("2") // line2 moved up
  })

  test("RI scrolls at top", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("line1\r\nline2\r\nline3"))
    screen.process(enc.encode("\x1b[H")) // Move to top
    screen.process(enc.encode("\x1bM")) // RI - Reverse Index
    expect(screen.getCell(0, 0).char).toBe("") // New empty row
    expect(screen.getCell(1, 0).char).toBe("l") // line1
  })

  test("DECSTBM sets scroll region", () => {
    const screen = createVtermScreen({ cols: 10, rows: 5 })
    screen.process(enc.encode("\x1b[2;4r")) // Scroll region rows 2-4
    // Cursor should be at home after DECSTBM
    expect(screen.getCursor()).toEqual({ col: 0, row: 0 })
  })
})

// ═══════════════════════════════════════════════════════
// Editing operations
// ═══════════════════════════════════════════════════════

describe("editing operations", () => {
  test("ICH inserts blank characters", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("1234567890"))
    screen.process(enc.encode("\x1b[1;3H")) // col 3
    screen.process(enc.encode("\x1b[2@")) // Insert 2 blanks
    expect(screen.getCell(0, 0).char).toBe("1")
    expect(screen.getCell(0, 1).char).toBe("2")
    expect(screen.getCell(0, 2).char).toBe("") // inserted blank
    expect(screen.getCell(0, 3).char).toBe("") // inserted blank
    expect(screen.getCell(0, 4).char).toBe("3")
  })

  test("DCH deletes characters", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("1234567890"))
    screen.process(enc.encode("\x1b[1;3H")) // col 3
    screen.process(enc.encode("\x1b[2P")) // Delete 2
    expect(screen.getCell(0, 2).char).toBe("5")
    expect(screen.getCell(0, 3).char).toBe("6")
  })

  test("IL inserts lines", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("AAA\r\nBBB\r\nCCC"))
    screen.process(enc.encode("\x1b[2;1H")) // Row 2
    screen.process(enc.encode("\x1b[1L")) // Insert 1 line
    expect(screen.getCell(0, 0).char).toBe("A")
    expect(screen.getCell(1, 0).char).toBe("") // Inserted line
    expect(screen.getCell(2, 0).char).toBe("B")
  })

  test("DL deletes lines", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("AAA\r\nBBB\r\nCCC"))
    screen.process(enc.encode("\x1b[2;1H")) // Row 2
    screen.process(enc.encode("\x1b[1M")) // Delete 1 line
    expect(screen.getCell(0, 0).char).toBe("A")
    expect(screen.getCell(1, 0).char).toBe("C") // CCC moved up
    expect(screen.getCell(2, 0).char).toBe("") // New empty row
  })
})

// ═══════════════════════════════════════════════════════
// Mode management
// ═══════════════════════════════════════════════════════

describe("mode management", () => {
  test("reverse wrap backspace requires mode 45 and autowrap", () => {
    const screen = screenWith("\x1b[2;1H\b", { cols: 10, rows: 3 })
    expect(screen.getCursor()).toMatchObject({ row: 1, col: 0 })
    screen.process(enc.encode("\x1b[?45h\b"))
    expect(screen.getCursor()).toMatchObject({ row: 0, col: 9 })
    screen.process(enc.encode("\x1b[?7l\x1b[2;1H\b"))
    expect(screen.getCursor()).toMatchObject({ row: 1, col: 0 })
  })

  test.each(["}", "q"])(
    "SGR stack restores nested and selected video attributes without restoring protection (%s)",
    (pop) => {
      const screen = screenWith(`\x1b[1m\x1b[#{\x1b[22;3m\x1b[#{\x1b[23m\x1b[#${pop}A\x1b[#${pop}B`)
      expect(screen.getCell(0, 0)).toMatchObject({ bold: false, italic: true })
      expect(screen.getCell(0, 1)).toMatchObject({ bold: true, italic: false })
      screen.process(enc.encode(`\x1b[1#p\x1b[22;3m\x1b[1"q\x1b[#${pop}C`))
      expect(screen.getCell(0, 2)).toMatchObject({ bold: true, italic: true, protected: true })
      screen.process(enc.encode(`\x1b[#${pop}D`))
      expect(screen.getCell(0, 3)).toMatchObject({ bold: true, italic: true })
    },
  )

  test.each([47, 1047])("alternate mode %i preserves main, and only 1047 clears alt on exit", (mode) => {
    const screen = screenWith(`MAIN\x1b[?${mode}h\x1b[HALT\x1b[?${mode}l`)
    expect(screen.getCell(0, 0).char).toBe("M")
    screen.process(enc.encode(`\x1b[?${mode}h`))
    expect(screen.getCell(0, 0).char).toBe(mode === 1047 ? "" : "A")
  })

  test("alternate screen", () => {
    const screen = screenWith("hello\x1b[?1049h")
    expect(screen.getMode("altScreen")).toBe(true)
    expect(screen.getCell(0, 0).char).toBe("") // Alt screen is blank
    screen.process(enc.encode("\x1b[?1049l"))
    expect(screen.getMode("altScreen")).toBe(false)
    expect(screen.getCell(0, 0).char).toBe("h") // Original content restored
  })

  test("cursor visible toggle", () => {
    const screen = screenWith("\x1b[?25l")
    expect(screen.getCursorVisible()).toBe(false)
    screen.process(enc.encode("\x1b[?25h"))
    expect(screen.getCursorVisible()).toBe(true)
  })

  test("bracketed paste", () => {
    const screen = screenWith("\x1b[?2004h")
    expect(screen.getMode("bracketedPaste")).toBe(true)
  })

  test("application cursor", () => {
    const screen = screenWith("\x1b[?1h")
    expect(screen.getMode("applicationCursor")).toBe(true)
  })

  test("reverse video", () => {
    const screen = screenWith("\x1b[?5h")
    expect(screen.getMode("reverseVideo")).toBe(true)
  })

  test("focus tracking", () => {
    const screen = screenWith("\x1b[?1004h")
    expect(screen.getMode("focusTracking")).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════
// DECSC / DECRC (save/restore cursor)
// ═══════════════════════════════════════════════════════

describe("DECSC / DECRC", () => {
  test("saves and restores cursor position", () => {
    const screen = screenWith("\x1b[5;10H\x1b7\x1b[1;1H\x1b8")
    expect(screen.getCursor()).toEqual({ col: 9, row: 4 })
  })

  test("saves and restores attributes", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[1;31m\x1b7")) // Bold red, save
    screen.process(enc.encode("\x1b[0m")) // Reset
    screen.process(enc.encode("\x1b8X")) // Restore + write
    const cell = screen.getCell(4, 9) // Restored to position from save
    // Actually the restore puts cursor at saved pos (0,0 initially)
    // Let's test differently
    const screen2 = createVtermScreen()
    screen2.process(enc.encode("\x1b[1;31m\x1b7")) // Bold red at (0,0), save
    screen2.process(enc.encode("\x1b[0m")) // Reset attrs
    screen2.process(enc.encode("Y")) // Write with no attrs
    screen2.process(enc.encode("\x1b8X")) // Restore, now at (0,0) with bold red
    const cell2 = screen2.getCell(0, 0)
    expect(cell2.char).toBe("X")
    expect(cell2.bold).toBe(true)
    expect(cell2.fg).toEqual({ r: 0x80, g: 0, b: 0 })
  })
})

// ═══════════════════════════════════════════════════════
// NEL
// ═══════════════════════════════════════════════════════

describe("NEL (Next Line)", () => {
  test("moves to start of next line", () => {
    const screen = screenWith("hello\x1bE")
    expect(screen.getCursor()).toEqual({ col: 0, row: 1 })
  })
})

// ═══════════════════════════════════════════════════════
// Wide characters
// ═══════════════════════════════════════════════════════

describe("wide characters", () => {
  test("CJK character takes 2 columns", () => {
    const screen = screenWith("\u4e16") // 世
    expect(screen.getCell(0, 0).char).toBe("\u4e16")
    expect(screen.getCell(0, 0).wide).toBe(true)
    expect(screen.getCursor().col).toBe(2)
  })
})

// ═══════════════════════════════════════════════════════
// Scrollback
// ═══════════════════════════════════════════════════════

describe("scrollback", () => {
  // @failure Output moves a scrolled-up reader to another row. @level l0 @consumer Termless viewport
  test.each([false, true])("holds the viewed row during output (sync=%s)", (sync) => {
    for (const offset of [0, 1]) {
      const screen = createVtermScreen({ cols: 64, rows: 24, scrollbackLimit: 100 })
      screen.process(enc.encode(Array.from({ length: 48 }, (_, i) => `ROW-${i}`).join("\r\n")))
      screen.scrollViewport(offset)
      expect(screen.getScrollbackLength()).toBe(24)
      expect(screen.getViewportOffset()).toBe(offset)

      screen.process(enc.encode(`${sync ? "\x1b[?2026h" : ""}\r\nROW-48${sync ? "\x1b[?2026l" : ""}`))

      expect(screen.getScrollbackLength()).toBe(25)
      expect(screen.getViewportOffset()).toBe(offset === 0 ? 0 : 2)
      const top = screen.viewportTop()
      expect(top).toBe(offset === 0 ? 25 : 23)
      expect(
        screen
          .getRowAbsolute(top)
          .map((cell) => cell.char)
          .join("")
          .trimEnd(),
      ).toBe(offset === 0 ? "ROW-25" : "ROW-23")
    }
  })

  // @failure Bulk eviction loses a surviving anchor or leaves a negative viewport top. @level l0 @consumer viewport
  test.each([0, 1, 4])("retains a valid anchor through bulk eviction (offset=%s)", (offset) => {
    const screen = createVtermScreen({ cols: 24, rows: 3, scrollbackLimit: 2 })
    screen.process(enc.encode(Array.from({ length: 7 }, (_, i) => `ROW-${i}`).join("\r\n")))
    screen.scrollViewport(offset)
    expect(screen.getScrollbackLength()).toBe(4)
    expect(screen.getViewportOffset()).toBe(offset)

    screen.process(enc.encode("\r\nROW-7"))

    expect(screen.getScrollbackLength()).toBe(2)
    expect(screen.getViewportOffset()).toBe(offset === 0 ? 0 : 2)
    expect(screen.viewportTop()).toBe(offset === 0 ? 2 : 0)
    expect(
      screen
        .getRowAbsolute(screen.viewportTop())
        .map((cell) => cell.char)
        .join("")
        .trimEnd(),
    ).toBe(offset === 0 ? "ROW-5" : "ROW-3")
  })

  test("lines scroll into scrollback", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3, scrollbackLimit: 100 })
    screen.process(enc.encode("line1\r\nline2\r\nline3\r\nline4"))
    expect(screen.getScrollbackLength()).toBe(1) // line1 scrolled off
  })

  test("viewport scrolling", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3, scrollbackLimit: 100 })
    screen.process(enc.encode("line1\r\nline2\r\nline3\r\nline4"))
    screen.scrollViewport(1)
    expect(screen.getViewportOffset()).toBe(1)
    screen.scrollViewport(-1)
    expect(screen.getViewportOffset()).toBe(0)
  })

  test("OSC 720 scrolls viewport up into scrollback", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3, scrollbackLimit: 100 })
    screen.process(enc.encode("line1\r\nline2\r\nline3\r\nline4"))

    screen.process(enc.encode("\x1b]720\x07"))

    expect(screen.getViewportOffset()).toBe(1)
  })
})

// ═══════════════════════════════════════════════════════
// getText / getTextRange
// ═══════════════════════════════════════════════════════

describe("getText", () => {
  test("returns screen content", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("hello"))
    const text = screen.getText()
    const firstLine = text.split("\n")[0]
    expect(firstLine).toBe("hello")
  })

  test("getTextRange extracts range", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("hello world"))
    const range = screen.getTextRange(0, 0, 0, 5)
    expect(range).toBe("hello")
  })
})

// ═══════════════════════════════════════════════════════
// DCS handling
// ═══════════════════════════════════════════════════════

describe("DCS handling", () => {
  test("consumes DCS sequences without crashing", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1bPsome data\x1b\\"))
    // Should not crash and return to ground state
    screen.process(enc.encode("X"))
    expect(screen.getCell(0, 0).char).toBe("X")
  })
})

// ═══════════════════════════════════════════════════════
// RIS (full reset)
// ═══════════════════════════════════════════════════════

describe("RIS (ESC c)", () => {
  test("resets everything", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("hello\x1b[?1049h\x1b[1;31m"))
    screen.process(enc.encode("\x1bc")) // Full reset
    expect(screen.getCursor()).toEqual({ col: 0, row: 0 })
    expect(screen.getMode("altScreen")).toBe(false)
    expect(screen.getTitle()).toBe("")
  })
})

// ═══════════════════════════════════════════════════════
// Insert mode
// ═══════════════════════════════════════════════════════

describe("insert mode", () => {
  // @failure DEC private ?4 changes ANSI IRM; existing insert tests exercise ANSI 4 only.
  // @level l0
  // @consumer Applications using insert/replace mode independently of DECSCLM.
  test("DEC private 4 set/reset leaves ANSI insert mode independent", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("1234\x1b[?4h\x1b[1;1HAB"))
    expect(screen.getMode("insertMode")).toBe(false)
    expect(
      screen
        .getRow(0)
        .slice(0, 4)
        .map((cell) => cell.char)
        .join(""),
    ).toBe("AB34")

    screen.process(enc.encode("\x1b[4h"))
    for (const sequence of ["\x1b[?4h", "\x1b[?4l"]) {
      screen.process(enc.encode(sequence))
      expect(screen.getMode("insertMode")).toBe(true)
    }
  })

  // @failure DECRQM ?4 reports ANSI IRM instead of the unsupported DECSCLM mode.
  // @level l0
  // @consumer Terminal applications querying DEC private mode support.
  test.each([false, true])("smooth-scroll mode set/query/reset is independent of ANSI insert mode %s", (insert) => {
    const replies: string[] = []
    const screen = createVtermScreen({ onResponse: (reply) => replies.push(reply) })
    if (insert) screen.process(enc.encode("\x1b[4h"))
    screen.process(enc.encode("\x1b[?4h\x1b[?4$p"))
    expect(screen.getMode("smoothScroll")).toBe(true)
    expect(screen.getMode("insertMode")).toBe(insert)
    screen.process(enc.encode("\x1b[?4l\x1b[?4$p"))
    expect(screen.getMode("smoothScroll")).toBe(false)
    expect(screen.getMode("insertMode")).toBe(insert)
    expect(replies).toEqual(["\x1b[?4;1$y", "\x1b[?4;2$y"])
  })

  test("insert mode shifts characters right", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("1234"))
    screen.process(enc.encode("\x1b[4h")) // Enable ANSI insert mode
    screen.process(enc.encode("\x1b[1;1H")) // Go to start
    screen.process(enc.encode("AB"))
    expect(screen.getCell(0, 0).char).toBe("A")
    expect(screen.getCell(0, 1).char).toBe("B")
    expect(screen.getCell(0, 2).char).toBe("1")
    expect(screen.getCell(0, 3).char).toBe("2")
  })
})

// ═══════════════════════════════════════════════════════
// Combined attributes test
// ═══════════════════════════════════════════════════════

describe("combined SGR attributes", () => {
  test("all new attributes together", () => {
    // Bold + Blink + Overline + Underline with color
    const screen = screenWith("\x1b[1;5;53;4m\x1b[58;2;255;0;128mX")
    const cell = screen.getCell(0, 0)
    expect(cell.bold).toBe(true)
    expect(cell.blink).toBe(true)
    expect(cell.overline).toBe(true)
    expect(cell.underline).toBe("single")
    expect(cell.underlineColor).toEqual({ r: 255, g: 0, b: 128 })
  })

  test("all attributes clear on reset", () => {
    const screen = screenWith("\x1b[1;2;3;4;5;7;8;9;53m\x1b[58;2;1;2;3mX\x1b[0mY")
    const y = screen.getCell(0, 1)
    expect(y.bold).toBe(false)
    expect(y.faint).toBe(false)
    expect(y.italic).toBe(false)
    expect(y.underline).toBe("none")
    expect(y.blink).toBe(false)
    expect(y.inverse).toBe(false)
    expect(y.hidden).toBe(false)
    expect(y.strikethrough).toBe(false)
    expect(y.overline).toBe(false)
    expect(y.underlineColor).toBeNull()
  })
})

// ═══════════════════════════════════════════════════════
// SCP / RCP (save/restore cursor position via CSI s/u)
// ═══════════════════════════════════════════════════════

describe("SCP/RCP", () => {
  test("saves and restores cursor position", () => {
    const screen = screenWith("\x1b[5;10H\x1b[s\x1b[1;1H\x1b[u")
    expect(screen.getCursor()).toEqual({ col: 9, row: 4 })
  })
})

// ═══════════════════════════════════════════════════════
// Resize
// ═══════════════════════════════════════════════════════

describe("resize", () => {
  test("preserves content on resize", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("hello"))
    screen.resize(20, 5)
    expect(screen.getCell(0, 0).char).toBe("h")
    expect(screen.getCell(0, 4).char).toBe("o")
  })

  test("clamps cursor on shrink", () => {
    const screen = createVtermScreen({ cols: 20, rows: 10 })
    screen.process(enc.encode("\x1b[8;15H")) // Row 8, Col 15
    screen.resize(10, 5)
    expect(screen.getCursor().col).toBeLessThan(10)
    expect(screen.getCursor().row).toBeLessThan(5)
  })
})

// ═══════════════════════════════════════════════════════
// Semantic Prompts (OSC 133)
// ═══════════════════════════════════════════════════════

describe("semantic prompts (OSC 133)", () => {
  test("XTGETXRES reports the existing terminal identity and refuses unknown resources", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1bP+Q7465726d4e616d65\x1b\\\x1bP+Q6e6f73756368\x1b\\"))
    expect(responses).toEqual(["\x1bP1+R7465726d4e616d65=767465726d\x1b\\", "\x1bP0+R6e6f73756368\x1b\\"])
  })

  test("OSC 133 P marks a prompt at the current cursor without moving it", () => {
    const screen = screenWith("prefix\x1b]133;P\x07")
    expect(screen.getSemanticZones()).toEqual([{ type: "prompt", startRow: 0, startCol: 6 }])
    expect(screen.getCursor()).toMatchObject({ row: 0, col: 6 })
  })

  test("OSC 633 P updates the existing working directory", () => {
    const screen = screenWith("\x1b]7;file://host/before\x07\x1b]633;P;Cwd=/tmp/one\x07")
    expect(screen.getCwd()).toBe("/tmp/one")
    screen.process(enc.encode("\x1b]633;P;Cwd=/tmp/two=three\x1b\\"))
    expect(screen.getCwd()).toBe("/tmp/two=three")
    screen.process(enc.encode("\x1b]633;P;Unknown=ignored\x07"))
    expect(screen.getCwd()).toBe("/tmp/two=three")
  })

  test("OSC 133 semantic prompt markers", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b]133;A\x07$ \x1b]133;B\x07ls\n\x1b]133;C\x07file1 file2\n\x1b]133;D;0\x07"))
    const zones = screen.getSemanticZones()
    expect(zones.length).toBeGreaterThan(0)
    expect(zones[0]!.type).toBe("prompt")
  })

  test("records all zone types", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b]133;A\x07$ \x1b]133;B\x07ls\n\x1b]133;C\x07output\n\x1b]133;D;0\x07"))
    const zones = screen.getSemanticZones()
    expect(zones).toHaveLength(3) // A=prompt, B=command, C=output (D is end, not stored)
    expect(zones[0]!.type).toBe("prompt")
    expect(zones[1]!.type).toBe("command")
    expect(zones[2]!.type).toBe("output")
  })

  test("records cursor position at marker", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("hello\r\n"))
    screen.process(enc.encode("\x1b]133;A\x07"))
    const zones = screen.getSemanticZones()
    expect(zones).toHaveLength(1)
    expect(zones[0]!.startRow).toBe(1)
    expect(zones[0]!.startCol).toBe(0)
  })

  test("zones cleared on reset", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b]133;A\x07$ \x1b]133;B\x07"))
    expect(screen.getSemanticZones().length).toBeGreaterThan(0)
    screen.reset()
    expect(screen.getSemanticZones()).toHaveLength(0)
  })

  test("OSC 133 with ST terminator", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b]133;A\x1b\\prompt\x1b]133;B\x1b\\"))
    const zones = screen.getSemanticZones()
    expect(zones).toHaveLength(2)
    expect(zones[0]!.type).toBe("prompt")
    expect(zones[1]!.type).toBe("command")
  })
})

// ═══════════════════════════════════════════════════════
// Text Reflow on Resize
// ═══════════════════════════════════════════════════════

describe("text reflow", () => {
  test("same-size resize is a no-op: deferred autowrap survives", () => {
    // zsh's PROMPT_SP writes exactly `cols` cells and relies on the deferred
    // wrap keeping the cursor on the row; an attach hello often re-sends the
    // unchanged geometry. Reflowing here clamps the past-the-end cursor back
    // into the row, so the next byte OVERWRITES the last cell instead of
    // wrapping (xterm treats a same-size resize as a no-op and preserves it).
    const screen = createVtermScreen({ cols: 10, rows: 4 })
    screen.process(enc.encode("AAAAAAAAAA")) // fills row 0 exactly; wrap pending
    screen.resize(10, 4)
    screen.process(enc.encode("B"))
    expect(screen.getCell(0, 9).char).toBe("A")
    expect(screen.getCell(1, 0).char).toBe("B")
    expect(screen.getCursor()).toEqual({ col: 1, row: 1 })
  })

  test("text reflows when terminal widens", () => {
    const screen = createVtermScreen({ cols: 10, rows: 5 })
    screen.process(enc.encode("abcdefghij")) // fills row 0 exactly, soft-wraps
    screen.process(enc.encode("klmno"))
    screen.resize(20, 5)
    // "abcdefghijklmno" should be on one line now
    expect(screen.getCell(0, 14).char).toBe("o")
  })

  test("text reflows when terminal narrows", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("abcdefghijklmno"))
    screen.resize(10, 5)
    // Should wrap to two lines
    expect(screen.getCell(1, 0).char).toBe("k")
  })

  test("hard line breaks preserved during reflow", () => {
    const screen = createVtermScreen({ cols: 10, rows: 5 })
    screen.process(enc.encode("hello\r\nworld"))
    screen.resize(20, 5)
    // "hello" and "world" should still be on separate lines
    expect(screen.getCell(0, 0).char).toBe("h")
    expect(screen.getCell(1, 0).char).toBe("w")
  })

  test("multiple soft-wrapped lines unwrap correctly", () => {
    const screen = createVtermScreen({ cols: 5, rows: 10 })
    // Write 15 chars — should fill 3 rows via soft-wrap
    screen.process(enc.encode("abcdefghijklmno"))
    expect(screen.getCell(0, 0).char).toBe("a")
    expect(screen.getCell(1, 0).char).toBe("f")
    expect(screen.getCell(2, 0).char).toBe("k")
    // Widen to 15 — all should fit on one line
    screen.resize(15, 10)
    expect(screen.getCell(0, 0).char).toBe("a")
    expect(screen.getCell(0, 14).char).toBe("o")
    expect(screen.getCell(1, 0).char).toBe("")
  })

  test("mixed hard and soft breaks reflow correctly", () => {
    const screen = createVtermScreen({ cols: 5, rows: 10 })
    // "abcde" fills row 0, soft-wraps, "fg" on row 1, then hard break (CR+LF), "hi" on row 2
    screen.process(enc.encode("abcdefg\r\nhi"))
    expect(screen.getCell(0, 0).char).toBe("a")
    expect(screen.getCell(1, 0).char).toBe("f")
    expect(screen.getCell(2, 0).char).toBe("h")
    // Widen — soft-wrap should unwrap, hard break stays
    screen.resize(10, 10)
    expect(screen.getCell(0, 0).char).toBe("a")
    expect(screen.getCell(0, 5).char).toBe("f")
    expect(screen.getCell(0, 6).char).toBe("g")
    expect(screen.getCell(1, 0).char).toBe("h")
    expect(screen.getCell(1, 1).char).toBe("i")
  })

  test("narrowing then widening round-trips", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("abcdefghijklmno"))
    screen.resize(5, 5)
    // Should be on 3 rows
    expect(screen.getCell(0, 0).char).toBe("a")
    expect(screen.getCell(1, 0).char).toBe("f")
    expect(screen.getCell(2, 0).char).toBe("k")
    // Widen back
    screen.resize(20, 5)
    expect(screen.getCell(0, 0).char).toBe("a")
    expect(screen.getCell(0, 14).char).toBe("o")
  })

  test("cursor follows its logical line through widening reflow", () => {
    const screen = createVtermScreen({ cols: 10, rows: 6 })
    screen.process(enc.encode("abcdefghijklmno")) // soft-wraps rows 0-1
    screen.process(enc.encode("\r\n> ")) // prompt on its own hard line
    expect(screen.getCursor()).toEqual({ col: 2, row: 2 })
    screen.resize(20, 6) // packs the wrapped line into row 0; prompt moves to row 1
    expect(screen.getCell(1, 0).char).toBe(">")
    // The cursor must move WITH its logical line, not stay at its old row.
    expect(screen.getCursor()).toEqual({ col: 2, row: 1 })
  })

  test("output after widening reflow continues adjacent to content (no blank band)", () => {
    // The recorded-session shape behind the journal differential divergence:
    // wrapped output, in-stream widen, more output. The post-resize output
    // must land directly under the packed content — not at the cursor's old
    // absolute row, which leaves a blank band where the wraps used to be.
    const screen = createVtermScreen({ cols: 10, rows: 8 })
    screen.process(enc.encode("abcdefghijklmno\r\n")) // rows 0-1 + cursor on row 2
    screen.resize(20, 8)
    screen.process(enc.encode("next"))
    expect(screen.getCell(1, 0).char).toBe("n")
    expect(screen.getCell(2, 0).char).toBe("")
  })

  test("cursor follows its logical line when narrowing splits it", () => {
    const screen = createVtermScreen({ cols: 20, rows: 8 })
    screen.process(enc.encode("abcdefghijklmno")) // one row, cursor at col 15
    screen.resize(10, 8) // splits into rows 0-1
    expect(screen.getCell(1, 0).char).toBe("k")
    expect(screen.getCursor()).toEqual({ col: 5, row: 1 })
  })

  test("cursor on a blank line below content survives widening reflow", () => {
    const screen = createVtermScreen({ cols: 10, rows: 6 })
    screen.process(enc.encode("abcdefghijkl\r\n")) // rows 0-1 wrapped, cursor row 2 col 0
    screen.resize(20, 6) // content packs to row 0
    expect(screen.getCursor()).toEqual({ col: 0, row: 1 })
  })
})

// ═══════════════════════════════════════════════════════
// Kitty keyboard protocol
// ═══════════════════════════════════════════════════════

describe("kitty keyboard protocol", () => {
  test("CSI > 1 u enables kitty keyboard", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b[>1u"))
    expect(screen.getMode("kittyKeyboard")).toBe(true)
  })

  test("CSI < u disables kitty keyboard", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b[>1u"))
    screen.process(enc.encode("\x1b[<u"))
    expect(screen.getMode("kittyKeyboard")).toBe(false)
  })

  test("push/pop stack works", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b[>1u")) // push 1
    screen.process(enc.encode("\x1b[>3u")) // push 3
    screen.process(enc.encode("\x1b[<u")) // pop → back to 1
    expect(screen.getMode("kittyKeyboard")).toBe(true)
    screen.process(enc.encode("\x1b[<u")) // pop → back to 0
    expect(screen.getMode("kittyKeyboard")).toBe(false)
  })

  test("CSI = flags ; mode u sets flags without touching the stack", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b[=5u")) // mode defaults to 1 (assign)
    expect(screen.snapshot().modes.kittyKeyboardFlags).toBe(5)
    expect(screen.snapshot().modes.kittyKeyboardStack).toEqual([])
    screen.process(enc.encode("\x1b[=3;2u")) // mode 2: OR the given flags in
    expect(screen.snapshot().modes.kittyKeyboardFlags).toBe(7)
    screen.process(enc.encode("\x1b[=1;3u")) // mode 3: clear the given flags
    expect(screen.snapshot().modes.kittyKeyboardFlags).toBe(6)
    expect(screen.snapshot().modes.kittyKeyboardStack).toEqual([])
  })

  test("CSI ? u queries keyboard mode", () => {
    let response = ""
    const screen = createVtermScreen({
      cols: 80,
      rows: 24,
      onResponse: (d) => {
        response += d
      },
    })
    screen.process(enc.encode("\x1b[>5u"))
    screen.process(enc.encode("\x1b[?u"))
    expect(response).toContain("?5u")
  })

  test("reset clears kitty keyboard", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b[>1u"))
    screen.reset()
    expect(screen.getMode("kittyKeyboard")).toBe(false)
  })
})

describe("kitty graphics protocol", () => {
  // #31020: kittyGraphics is the declared kittyGraphicsImages capability, so the
  // pre-existing positive cases construct opted-in screens; default behaviour is
  // covered by kitty-graphics-truth.test.ts.
  test("accepts kitty graphics APC sequence", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24, kittyGraphicsImages: true })
    // Minimal kitty graphics: transmit a 1x1 red pixel
    screen.process(enc.encode("\x1b_Gf=32,s=1,v=1,a=T;/w==\x1b\\"))
    expect(screen.getMode("kittyGraphics")).toBe(true)
  })

  test("responds to kitty graphics query", () => {
    let response = ""
    const screen = createVtermScreen({
      cols: 80,
      rows: 24,
      kittyGraphicsImages: true,
      onResponse: (d) => {
        response += d
      },
    })
    screen.process(enc.encode("\x1b_Gi=1,a=q;\x1b\\"))
    expect(response).toContain("OK")
  })

  test("kitty graphics doesn't break parser", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b_Gf=32,s=1,v=1;AAAA\x1b\\Hello"))
    expect(screen.getCell(0, 0).char).toBe("H")
  })

  test("BEL-terminated kitty graphics", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24, kittyGraphicsImages: true })
    screen.process(enc.encode("\x1b_Gf=32,a=T;data\x07"))
    expect(screen.getMode("kittyGraphics")).toBe(true)
  })

  test("query response includes image id", () => {
    let response = ""
    const screen = createVtermScreen({
      cols: 80,
      rows: 24,
      kittyGraphicsImages: true,
      onResponse: (d) => {
        response += d
      },
    })
    screen.process(enc.encode("\x1b_Gi=42,a=q;\x1b\\"))
    expect(response).toBe("\x1b_Gi=42;OK\x1b\\")
  })

  // Was "reset clears kitty graphics flag": the flag is now the declared
  // capability, so a reset preserves it instead of clearing a payload latch.
  test("reset keeps the declared kitty graphics capability", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24, kittyGraphicsImages: true })
    screen.process(enc.encode("\x1b_Gf=32,a=T;data\x1b\\"))
    expect(screen.getMode("kittyGraphics")).toBe(true)
    screen.reset()
    expect(screen.getMode("kittyGraphics")).toBe(true)
  })

  test("non-graphics APC is ignored", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1b_Xsome-data\x1b\\"))
    expect(screen.getMode("kittyGraphics")).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// Unicode width handling
// ═══════════════════════════════════════════════════════

describe("unicode width", () => {
  test("emoji with VS-16 is wide", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("A\u2764\ufe0fB")) // A❤️B — heart with VS-16
    expect(screen.getCell(0, 1).wide).toBe(true)
    expect(screen.getCell(0, 3).char).toBe("B") // B at col 3 (A=1, ❤️=2)
  })

  test("regional indicator flags are wide", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("\ud83c\uddfa\ud83c\uddf8X")) // 🇺🇸X
    expect(screen.getCell(0, 0).wide).toBe(true)
    expect(screen.getCell(0, 0).char).toBe("\ud83c\uddfa\ud83c\uddf8") // Combined flag
    expect(screen.getCell(0, 2).char).toBe("X")
  })

  test("ZWJ emoji sequence occupies 2 cells", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    // 👨‍👩‍👧 = U+1F468 U+200D U+1F469 U+200D U+1F467
    screen.process(enc.encode("\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67X"))
    // The ZWJ sequence should be in cell 0 (wide), X at col 2
    expect(screen.getCell(0, 0).wide).toBe(true)
    expect(screen.getCell(0, 2).char).toBe("X")
  })

  test("combining characters are zero-width", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("e\u0301X")) // é (e + combining acute) + X
    expect(screen.getCell(0, 0).char).toBe("e\u0301") // Combined in one cell
    expect(screen.getCell(0, 1).char).toBe("X") // X at col 1, not 2
  })

  test("emoji modifier (skin tone) appends to previous cell", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    // 👋🏽 = U+1F44B U+1F3FD (wave + medium skin tone)
    screen.process(enc.encode("\ud83d\udc4b\ud83c\udffcX"))
    expect(screen.getCell(0, 0).wide).toBe(true)
    expect(screen.getCell(0, 0).char).toContain("\ud83d\udc4b") // wave emoji
    expect(screen.getCell(0, 2).char).toBe("X")
  })

  test("basic emoji without VS-16 are already wide", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    // 😀 = U+1F600 — in the Misc Symbols/Emoticons range
    screen.process(enc.encode("\ud83d\ude00X"))
    expect(screen.getCell(0, 0).wide).toBe(true)
    expect(screen.getCell(0, 2).char).toBe("X")
  })

  test("multiple flags in sequence", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    // 🇺🇸🇬🇧 = two flags, each width 2
    screen.process(enc.encode("\ud83c\uddfa\ud83c\uddf8\ud83c\uddec\ud83c\udde7X"))
    expect(screen.getCell(0, 0).wide).toBe(true) // US flag
    expect(screen.getCell(0, 2).wide).toBe(true) // GB flag
    expect(screen.getCell(0, 4).char).toBe("X")
  })

  test("CJK characters remain wide", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("A\u4e16X")) // A + 世 + X
    expect(screen.getCell(0, 1).wide).toBe(true)
    expect(screen.getCell(0, 3).char).toBe("X")
  })

  test("ZWJ sequence: man + ZWJ + woman + ZWJ + girl", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    // Full family emoji ZWJ sequence
    const family = "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67"
    screen.process(enc.encode(family + "A"))
    // The entire ZWJ sequence should be in one cell at col 0
    const cell = screen.getCell(0, 0)
    expect(cell.wide).toBe(true)
    // Next printable character should be at col 2
    expect(screen.getCell(0, 2).char).toBe("A")
  })

  test("heart with VS-16 between text", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("I\u2764\ufe0fU")) // I❤️U
    expect(screen.getCell(0, 0).char).toBe("I")
    expect(screen.getCell(0, 1).wide).toBe(true) // heart widened by VS-16
    expect(screen.getCell(0, 3).char).toBe("U")
  })

  test("combining diacritical marks on multiple characters", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("n\u0303a\u0301l")) // ñál
    expect(screen.getCell(0, 0).char).toBe("n\u0303") // n with tilde
    expect(screen.getCell(0, 1).char).toBe("a\u0301") // a with acute
    expect(screen.getCell(0, 2).char).toBe("l")
  })

  test("unpaired regional indicator renders as wide", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    // Single RI followed by non-RI should flush the pending RI
    screen.process(enc.encode("\ud83c\uddfaX"))
    // The RI should have been flushed and rendered
    expect(screen.getCell(0, 0).wide).toBe(true)
    expect(screen.getCell(0, 2).char).toBe("X")
  })
})

// ═══════════════════════════════════════════════════════
// Sixel graphics
// ═══════════════════════════════════════════════════════

describe("sixel graphics", () => {
  test("accepts sixel DCS sequence terminated with ST", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    // Simple sixel: DCS q data ST
    screen.process(enc.encode("\x1bPq#0;2;0;0;0!10~-!10~\x1b\\"))
    expect(screen.getMode("sixel")).toBe(true)
  })

  test("accepts sixel DCS sequence terminated with BEL", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1bPq#0;2;0;0;0!10~\x07"))
    expect(screen.getMode("sixel")).toBe(true)
  })

  test("sixel with params", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    // DCS 0;1;0 q data ST
    screen.process(enc.encode("\x1bP0;1;0q#0;2;100;0;0!10~\x1b\\"))
    expect(screen.getMode("sixel")).toBe(true)
  })

  test("sixel doesn't break parser state", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1bPq!10~\x1b\\Hello"))
    expect(screen.getCell(0, 0).char).toBe("H")
    expect(screen.getCell(0, 1).char).toBe("e")
    expect(screen.getCell(0, 4).char).toBe("o")
  })

  test("sixel mode is false when no sixel received", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("Hello"))
    expect(screen.getMode("sixel")).toBe(false)
  })

  test("getSixelImages returns stored sixel data", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1bPq#0;2;0;0;0!10~\x1b\\"))
    const images = screen.getSixelImages()
    expect(images).toHaveLength(1)
    expect(images[0]!.data).toBe("#0;2;0;0;0!10~")
    expect(images[0]!.row).toBe(0)
    expect(images[0]!.col).toBe(0)
  })

  test("getSixelImages records cursor position at DCS start", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    // Move cursor to row 5, col 10, then send sixel
    screen.process(enc.encode("\x1b[6;11H\x1bPq!10~\x1b\\"))
    const images = screen.getSixelImages()
    expect(images).toHaveLength(1)
    expect(images[0]!.row).toBe(5)
    expect(images[0]!.col).toBe(10)
  })

  test("multiple sixel images are tracked", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1bPqAAA\x1b\\\x1bPqBBB\x1b\\"))
    const images = screen.getSixelImages()
    expect(images).toHaveLength(2)
    expect(images[0]!.data).toBe("AAA")
    expect(images[1]!.data).toBe("BBB")
  })

  test("sixel state resets on full reset", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    screen.process(enc.encode("\x1bPq!10~\x1b\\"))
    expect(screen.getMode("sixel")).toBe(true)
    expect(screen.getSixelImages()).toHaveLength(1)
    screen.reset()
    expect(screen.getMode("sixel")).toBe(false)
    expect(screen.getSixelImages()).toHaveLength(0)
  })

  test("non-sixel DCS doesn't set sixel mode", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    // Some other DCS sequence (not ending with q introducer)
    screen.process(enc.encode("\x1bP+p544F505F434F4C4F5253\x1b\\"))
    expect(screen.getMode("sixel")).toBe(false)
    expect(screen.getSixelImages()).toHaveLength(0)
  })

  test("sixel with empty data", () => {
    const screen = createVtermScreen({ cols: 80, rows: 24 })
    // DCS q ST (no sixel data)
    screen.process(enc.encode("\x1bPq\x1b\\"))
    expect(screen.getMode("sixel")).toBe(true)
    const images = screen.getSixelImages()
    expect(images).toHaveLength(1)
    expect(images[0]!.data).toBe("")
  })
})

// ═══════════════════════════════════════════════════════
// DECLRMM — Left/Right Margin Mode (DECSET ?69)
// ═══════════════════════════════════════════════════════

describe("DECLRMM — left/right margins", () => {
  test("mode flag is off by default", () => {
    const screen = createVtermScreen()
    expect(screen.getMode("leftRightMargin")).toBe(false)
  })

  test("DECSET ?69 enables left/right margin mode", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[?69h"))
    expect(screen.getMode("leftRightMargin")).toBe(true)
  })

  test("DECRST ?69 disables left/right margin mode", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[?69h"))
    screen.process(enc.encode("\x1b[?69l"))
    expect(screen.getMode("leftRightMargin")).toBe(false)
  })

  test("DECRPM reports mode 69", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    // Query mode 69 (should be off = 2)
    screen.process(enc.encode("\x1b[?69$p"))
    expect(responses[0]).toBe("\x1b[?69;2$y")
    // Enable and query again
    screen.process(enc.encode("\x1b[?69h"))
    screen.process(enc.encode("\x1b[?69$p"))
    expect(responses[1]).toBe("\x1b[?69;1$y")
  })

  test("DECSLRM sets left and right margins when mode enabled", () => {
    // 20-col screen, set margins to columns 5-15 (1-based)
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("\x1b[?69h")) // Enable DECLRMM
    screen.process(enc.encode("\x1b[5;15s")) // DECSLRM: left=5, right=15

    // Write text that should wrap at the right margin (col 14, 0-based)
    // Cursor starts at 0,0 after DECSLRM
    screen.process(enc.encode("\x1b[1;5H")) // Move cursor to row 1, col 5 (1-based)
    screen.process(enc.encode("ABCDEFGHIJKLMNO")) // 15 chars, should wrap at col 14

    // First 11 chars fit in cols 4..14 (0-based), then wrap
    const line0 = screen.getRow(0)
    expect(line0[4]!.char).toBe("A")
    expect(line0[14]!.char).toBe("K")
    // After wrapping, cursor goes to leftMargin (col 4) on next row
    const line1 = screen.getRow(1)
    expect(line1[4]!.char).toBe("L")
  })

  test("CSI s is save-cursor when DECLRMM is off", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    screen.process(enc.encode("ABC"))
    // CSI s should save cursor (not DECSLRM)
    screen.process(enc.encode("\x1b[s"))
    screen.process(enc.encode("DEF"))
    // CSI u should restore cursor
    screen.process(enc.encode("\x1b[u"))
    expect(screen.getCursor()).toEqual({ col: 3, row: 0 })
  })

  test("erase in line respects left/right margins", () => {
    const screen = createVtermScreen({ cols: 20, rows: 5 })
    // Write text across the full line
    screen.process(enc.encode("01234567890123456789"))
    // Enable margins
    screen.process(enc.encode("\x1b[?69h"))
    screen.process(enc.encode("\x1b[5;15s")) // margins at cols 5-15 (1-based)
    // Move cursor to col 10 (1-based) and erase to end of line
    screen.process(enc.encode("\x1b[1;10H"))
    screen.process(enc.encode("\x1b[0K")) // EL 0 — erase cursor to end (within right margin)

    const line = screen.getRow(0)
    // Cols 0-3 should still have original text
    expect(line[0]!.char).toBe("0")
    expect(line[3]!.char).toBe("3")
    // Col 9 (cursor was at 1-based 10) should be cleared
    expect(line[9]!.char).toBe("")
    // Cols within margins should be cleared
    expect(line[14]!.char).toBe("")
    // Cols outside right margin should retain original content
    expect(line[15]!.char).toBe("5")
    expect(line[19]!.char).toBe("9")
  })

  test("scroll up within margins only moves margin columns", () => {
    const screen = createVtermScreen({ cols: 10, rows: 5 })
    // Set up content
    screen.process(enc.encode("0123456789"))
    screen.process(enc.encode("ABCDEFGHIJ"))
    screen.process(enc.encode("KLMNOPQRST"))
    // Enable margins cols 3-7 (1-based)
    screen.process(enc.encode("\x1b[?69h"))
    screen.process(enc.encode("\x1b[3;7s"))
    // Set scroll region rows 1-3 (1-based)
    screen.process(enc.encode("\x1b[1;3r"))
    // Scroll up
    screen.process(enc.encode("\x1b[S"))

    // Row 0: cols outside margins should keep original content
    const line0 = screen.getRow(0)
    expect(line0[0]!.char).toBe("0")
    expect(line0[1]!.char).toBe("1")
    // Cols 2-6 (0-based) should have shifted up from row 1
    expect(line0[2]!.char).toBe("C")
    expect(line0[6]!.char).toBe("G")
    // Cols outside right margin keep original
    expect(line0[7]!.char).toBe("7")
  })

  test("scroll down within margins only moves margin columns", () => {
    const screen = createVtermScreen({ cols: 10, rows: 5 })
    // Set up content
    screen.process(enc.encode("0123456789"))
    screen.process(enc.encode("ABCDEFGHIJ"))
    screen.process(enc.encode("KLMNOPQRST"))
    // Enable margins cols 3-7 (1-based)
    screen.process(enc.encode("\x1b[?69h"))
    screen.process(enc.encode("\x1b[3;7s"))
    // Set scroll region rows 1-3 (1-based)
    screen.process(enc.encode("\x1b[1;3r"))
    // Scroll down
    screen.process(enc.encode("\x1b[T"))

    // Row 0: within margins should be blank (scrolled in)
    const line0 = screen.getRow(0)
    expect(line0[0]!.char).toBe("0")
    expect(line0[1]!.char).toBe("1")
    expect(line0[2]!.char).toBe("") // Blank from scroll
    expect(line0[6]!.char).toBe("") // Blank from scroll
    expect(line0[7]!.char).toBe("7")
  })

  test("insert chars works within margins", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("ABCDEFGHIJ"))
    // Enable margins
    screen.process(enc.encode("\x1b[?69h"))
    screen.process(enc.encode("\x1b[3;8s")) // margins at cols 3-8 (1-based)
    // Move cursor to col 5 (1-based) row 1 and insert a char
    screen.process(enc.encode("\x1b[1;5H"))
    screen.process(enc.encode("\x1b[@")) // ICH — insert 1 character

    const line = screen.getRow(0)
    // Col 0-1 unchanged
    expect(line[0]!.char).toBe("A")
    expect(line[1]!.char).toBe("B")
    // Col 4 (where cursor was) should be blank (inserted)
    expect(line[4]!.char).toBe("")
    // Col 5 should be what was at col 4 (shifted right)
    expect(line[5]!.char).toBe("E")
    // Cols outside right margin should be unchanged
    expect(line[8]!.char).toBe("I")
    expect(line[9]!.char).toBe("J")
  })

  test("delete chars works within margins", () => {
    const screen = createVtermScreen({ cols: 10, rows: 3 })
    screen.process(enc.encode("ABCDEFGHIJ"))
    // Enable margins
    screen.process(enc.encode("\x1b[?69h"))
    screen.process(enc.encode("\x1b[3;8s")) // margins at cols 3-8 (1-based)
    // Move cursor to col 4 (1-based) row 1 and delete a char
    screen.process(enc.encode("\x1b[1;4H"))
    screen.process(enc.encode("\x1b[P")) // DCH — delete 1 character

    const line = screen.getRow(0)
    // Col 0-1 unchanged
    expect(line[0]!.char).toBe("A")
    expect(line[1]!.char).toBe("B")
    // Col 3 (where cursor was) should now have what was at col 4
    expect(line[3]!.char).toBe("E")
    // Right margin position should be blank (shifted in)
    expect(line[7]!.char).toBe("")
    // Outside right margin should be unchanged
    expect(line[8]!.char).toBe("I")
    expect(line[9]!.char).toBe("J")
  })

  test("reset clears left/right margin state", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[?69h"))
    expect(screen.getMode("leftRightMargin")).toBe(true)
    screen.reset()
    expect(screen.getMode("leftRightMargin")).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// Color Scheme Reporting (Mode 2031)
// ═══════════════════════════════════════════════════════

describe("color scheme reporting (mode 2031)", () => {
  test("mode flag is off by default", () => {
    const screen = createVtermScreen()
    expect(screen.getMode("colorSchemeReporting")).toBe(false)
  })

  test("DECSET ?2031 enables color scheme reporting", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[?2031h"))
    expect(screen.getMode("colorSchemeReporting")).toBe(true)
  })

  test("DECRST ?2031 disables color scheme reporting", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[?2031h"))
    screen.process(enc.encode("\x1b[?2031l"))
    expect(screen.getMode("colorSchemeReporting")).toBe(false)
  })

  test("DECRPM reports mode 2031", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    // Query when off
    screen.process(enc.encode("\x1b[?2031$p"))
    expect(responses[0]).toBe("\x1b[?2031;2$y")
    // Enable and query
    screen.process(enc.encode("\x1b[?2031h"))
    screen.process(enc.encode("\x1b[?2031$p"))
    expect(responses[1]).toBe("\x1b[?2031;1$y")
  })

  test("DSR 996 reports the OSC 11 background scheme, including reset", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b[?996n\x1b]11;rgb:ff/ff/ff\x07\x1b[?996n"))
    screen.process(enc.encode("\x1b]111\x07\x1b[?996n\x1b[?997n"))
    expect(responses).toEqual(["\x1b[?997;1n", "\x1b[?997;2n", "\x1b[?997;1n"])
  })

  test("reset clears color scheme reporting", () => {
    const screen = createVtermScreen()
    screen.process(enc.encode("\x1b[?2031h"))
    expect(screen.getMode("colorSchemeReporting")).toBe(true)
    screen.reset()
    expect(screen.getMode("colorSchemeReporting")).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════
// OSC 66 — Text Sizing
// ═══════════════════════════════════════════════════════

describe("OSC 66 — text sizing", () => {
  test("query responds with default scale", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]66;?\x1b\\"))
    expect(responses[0]).toBe("\x1b]66;s=1\x1b\\")
  })

  test("set scale and query it back", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    // Set scale to 2
    screen.process(enc.encode("\x1b]66;s=2\x1b\\"))
    // Query
    screen.process(enc.encode("\x1b]66;?\x1b\\"))
    expect(responses[0]).toBe("\x1b]66;s=2\x1b\\")
  })

  test("set scale with BEL terminator", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]66;s=3\x07"))
    screen.process(enc.encode("\x1b]66;?\x07"))
    expect(responses[0]).toBe("\x1b]66;s=3\x1b\\")
  })

  test("reset restores default scale", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]66;s=5\x1b\\"))
    screen.reset()
    screen.process(enc.encode("\x1b]66;?\x1b\\"))
    expect(responses[0]).toBe("\x1b]66;s=1\x1b\\")
  })
})

// ═══════════════════════════════════════════════════════
// Mintty/rxvt-unicode query OSCs
// ═══════════════════════════════════════════════════════

describe("OSC 7770/7777 — mintty font size queries", () => {
  test("OSC 7770 query responds with restorable font size", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]7770;?\x07"))
    expect(responses[0]).toBe("\x1b]7770;12\x1b\\")
  })

  test("OSC 7777 query responds with restorable font/window zoom size", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]7777;?\x07"))
    expect(responses[0]).toBe("\x1b]7777;12\x1b\\")
  })
})

describe("OSC 701/702/776 — rxvt-unicode queries", () => {
  test("OSC 701 locale set/query round-trips", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]701;en_GB.UTF-8\x07\x1b]701;?\x07"))
    expect(responses[0]).toBe("\x1b]701;en_GB.UTF-8\x1b\\")
  })

  test("OSC 702 reports a version tuple", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]702\x07"))
    expect(responses[0]).toBe("\x1b]702;vterm.js;vterm;0;2\x1b\\")
  })

  test("OSC 776 reports unknown cell metrics", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]776\x07"))
    expect(responses).toEqual(["\x1b]776;0;0;0\x1b\\"])
  })
})

// ═══════════════════════════════════════════════════════
// OSC 1337 — iTerm2 cell size
// ═══════════════════════════════════════════════════════

describe("host-declared pixel geometry", () => {
  test.each([
    ["XTWINOPS 14", "\x1b[14t", "\x1b[4;384;640t"],
    ["XTWINOPS 16", "\x1b[16t", "\x1b[6;16;8t"],
    ["OSC 1337", "\x1b]1337;ReportCellSize\x1b\\", "\x1b]1337;ReportCellSize=16;8\x1b\\"],
    ["OSC 776", "\x1b]776\x07", "\x1b]776;8;16;0\x1b\\"],
    ["sixel geometry", "\x1b[?2;1;0S", "\x1b[?2;0;640;384S"],
  ])("%s replies from the declared cell size", (_name, query, reply) => {
    const responses: string[] = []
    const screen = createVtermScreen({
      cols: 80,
      rows: 24,
      pixelGeometry: { cellWidth: 8, cellHeight: 16 },
      onResponse: (response) => responses.push(response),
    })
    screen.process(enc.encode(query))
    expect(responses).toEqual([reply])
  })

  // The existing OSC 776/1337 tests below pin their no-option bytes.
  test.each([
    ["XTWINOPS 14", "\x1b[14t", ["\x1b[4;0;0t"]],
    ["XTWINOPS 16", "\x1b[16t", ["\x1b[6;0;0t"]],
    ["sixel geometry", "\x1b[?2;1;0S", []],
  ] as const)("%s preserves the no-option reply", (_name, query, replies) => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (response) => responses.push(response) })
    screen.process(enc.encode(query))
    expect(responses).toEqual(replies)
  })

  test.each([0, -1, 1.5, NaN, Infinity])("rejects non-positive-integer dimensions %s", (value) => {
    expect(() => createVtermScreen({ pixelGeometry: { cellWidth: value, cellHeight: 16 } })).toThrow(
      /pixelGeometry.cellWidth.*positive integer/,
    )
    expect(() => createVtermScreen({ pixelGeometry: { cellWidth: 8, cellHeight: value } })).toThrow(
      /pixelGeometry.cellHeight.*positive integer/,
    )
  })

  test("window and sixel dimensions follow resize without changing cell size", () => {
    const responses: string[] = []
    const screen = createVtermScreen({
      cols: 80,
      rows: 24,
      pixelGeometry: { cellWidth: 8, cellHeight: 16 },
      onResponse: (response) => responses.push(response),
    })
    const query = enc.encode("\x1b[14t\x1b[?2;1;0S\x1b[16t")
    screen.process(query)
    screen.resize(100, 30)
    screen.process(query)
    expect(responses).toEqual([
      "\x1b[4;384;640t",
      "\x1b[?2;0;640;384S",
      "\x1b[6;16;8t",
      "\x1b[4;480;800t",
      "\x1b[?2;0;800;480S",
      "\x1b[6;16;8t",
    ])
  })
})

test("OSC 1337 ReportCellSize reports unknown physical dimensions", () => {
  const responses: string[] = []
  const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
  screen.process(enc.encode("\x1b]1337;ReportCellSize\x07"))
  expect(responses).toEqual(["\x1b]1337;ReportCellSize=0;0\x1b\\"])
})

// The feature-reporting spec and real probe use Capabilities; cell-size queries miss this dispatch branch.
test("OSC 1337 Capabilities answers the official feature-reporting request", () => {
  const responses: string[] = []
  const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
  screen.process(enc.encode("\x1b]1337;Capabilities\x1b\\"))
  expect(responses).toEqual(["\x1b]1337;Capabilities=\x1b\\"])
})

// ═══════════════════════════════════════════════════════
// OSC 5522 — Advanced Clipboard (Kitty protocol)
// ═══════════════════════════════════════════════════════

// @failure Real typed OSC 5522 transfers must share OSC 52 state and preserve it on invalid writes.
// @level l0
// @consumer Terminal applications reading/writing the emulator clipboard.
describe("OSC 5522 — advanced clipboard", () => {
  test.each(["\x07", "\x1b\\"])("accepts a legal 4096-byte chunk and consumes rejected overflow through %j", (end) => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    const data = "x".repeat(4096)
    const write = (value: string) => {
      screen.process(enc.encode(`\x1b]5522;type=write:id=chunk${end}`))
      screen.process(enc.encode(`\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;${value}`))
      screen.process(enc.encode(end))
      screen.process(enc.encode(`\x1b]5522;type=wdata${end}`))
    }
    write(btoa(data))
    expect(screen.getClipboard()).toBe(data)
    screen.process(enc.encode(`\x1b]52;c;?${end}`))
    expect(responses.at(-1)).toBe(`\x1b]52;c;${btoa(data)}\x1b\\`)
    responses.length = 0
    write("A".repeat(13000))
    expect(screen.getClipboard()).toBe(data)
    expect(responses).toEqual(["\x1b]5522;type=write:status=EINVAL:id=chunk\x1b\\"])
    expect(screen.getText().trim()).toBe("")
    write(btoa("recovered"))
    expect(screen.getClipboard()).toBe("recovered")
  })

  test.each([
    ["ASCII", "hello", "aGVsbG8="],
    ["non-ASCII", "☃", "4piD"],
    ["empty", "", ""],
  ])(
    "extensions.osc5522-clipboard: %s paste emits exact Kitty frames, overrides 2004 and reads back",
    (_label, text, encoded) => {
      const responses: string[] = []
      const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
      screen.process(enc.encode("\x1b[?2004h\x1b[?5522h"))
      const saved = screen.snapshot()
      const expected =
        "\x1b]5522;type=read:status=OK\x1b\\" +
        "\x1b]5522;type=read:status=DATA:mime=Lg==" +
        (text ? ";dGV4dC9wbGFpbgo=" : "") +
        "\x1b\\\x1b]5522;type=read:status=DONE\x1b\\"
      expect(new TextDecoder().decode(screen.encodePaste(text))).toBe(expected)
      screen.process(enc.encode("\x1b]52;c;?\x07\x1b]5522;type=read;dGV4dC9wbGFpbg==\x07"))
      expect(responses[0]).toBe(`\x1b]52;c;${encoded}\x1b\\`)
      expect(responses.filter((frame) => frame.includes("type=read:status=DATA"))).toEqual(
        text ? [`\x1b]5522;type=read:status=DATA:mime=dGV4dC9wbGFpbg==;${encoded}\x1b\\`] : [],
      )
      screen.process(enc.encode("\x1b[?5522l"))
      screen.restore(saved)
      expect(new TextDecoder().decode(screen.encodePaste(text))).toBe(expected)
      screen.reset()
      expect(new TextDecoder().decode(screen.encodePaste(text))).toBe(text)
    },
  )

  test.each([false, true])(
    "extensions.osc5522-clipboard: mode off preserves bytes with bracketed paste %s",
    (bracketed) => {
      const screen = createVtermScreen()
      if (bracketed) screen.process(enc.encode("\x1b[?2004h"))
      const text = "paste\n☃"
      expect(new TextDecoder().decode(screen.encodePaste(text))).toBe(bracketed ? `\x1b[200~${text}\x1b[201~` : text)
    },
  )

  test("chunked write and typed read share OSC 52 clipboard, preserve ids and advertise real mode", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]5522;type=write:id=w\x1b\\"))
    screen.process(enc.encode("\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;aG\x1b\\"))
    screen.process(enc.encode("\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;VsbG8=\x1b\\"))
    expect(screen.getClipboard()).toBe("")
    screen.process(enc.encode("\x1b]5522;type=wdata\x1b\\"))
    expect(screen.getClipboard()).toBe("hello")
    screen.process(enc.encode("\x1b]52;c;?\x07\x1b]5522;type=read:id=r;dGV4dC9wbGFpbg==\x1b\\"))
    screen.process(enc.encode("\x1b[?5522$p\x1b[?5522h\x1b[?5522$p"))
    expect(responses).toEqual([
      "\x1b]5522;type=write:status=DONE:id=w\x1b\\",
      "\x1b]52;c;aGVsbG8=\x1b\\",
      "\x1b]5522;type=read:status=OK:id=r\x1b\\",
      "\x1b]5522;type=read:status=DATA:id=r:mime=dGV4dC9wbGFpbg==;aGVsbG8=\x1b\\",
      "\x1b]5522;type=read:status=DONE:id=r\x1b\\",
      "\x1b[?5522;2$y",
      "\x1b[?5522;1$y",
    ])
  })

  test.each([
    ["text/plain", "%%%="],
    ["text/plain", "aGVsbG8"],
    ["image/png", "AA=="],
  ])("refuses invalid or unsupported write %s/%s without replacing clipboard", (mime, data) => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]52;c;a2VlcA==\x07"))
    responses.length = 0
    screen.process(enc.encode("\x1b]5522;type=write:id=bad\x07"))
    screen.process(enc.encode(`\x1b]5522;type=wdata:mime=${btoa(mime)};${data}\x07`))
    screen.process(enc.encode("\x1b]5522;type=wdata\x07"))
    expect(screen.getClipboard()).toBe("keep")
    expect(responses).toEqual(["\x1b]5522;type=write:status=EINVAL:id=bad\x1b\\"])
  })

  test("restore discards unfinished transfer while retaining completed clipboard and mode", () => {
    const screen = screenWith("\x1b]52;c;a2VlcA==\x07\x1b[?5522h")
    const saved = screen.snapshot()
    screen.process(enc.encode("\x1b]5522;type=write\x07\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;bmV3\x07"))
    screen.restore(saved)
    screen.process(enc.encode("\x1b]5522;type=wdata\x07"))
    expect(screen.getClipboard()).toBe("keep")
    expect(Reflect.get(screen.snapshot().modes, "clipboardPasteEvents")).toBe(true)
    screen.reset()
    expect(screen.getClipboard()).toBe("")
    expect(Reflect.get(screen.snapshot().modes, "clipboardPasteEvents")).toBe(false)
  })
})

// @failure Query-only OSC 99 support must not stand in for completed notification delivery.
// @level l0
// @consumer Applications using Kitty notifications via the existing notification reader.
describe("OSC 99 — notifications", () => {
  test("query echoes id and multipart notifications deliver through the existing store", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ onResponse: (r) => responses.push(r) })
    screen.process(enc.encode("\x1b]9;legacy\x07\x1b]99;i=query:p=?;\x1b\\"))
    screen.process(enc.encode("\x1b]99;i=a:d=0;Title\x1b\\"))
    expect(screen.getNotifications()).toEqual(["legacy"])
    screen.process(enc.encode("\x1b]99;i=b:p=body;Other\x1b\\"))
    screen.process(enc.encode("\x1b]99;i=a:p=body:e=1;4piD\x1b\\"))
    expect(screen.getNotifications()).toEqual(["legacy", "Other", "Title\n☃"])
    expect(responses).toEqual(["\x1b]99;i=query:p=?;o=always:p=title,body\x1b\\"])
  })

  test.each(["restore", "reset"])("%s discards unfinished notification assembly", (action) => {
    const screen = createVtermScreen()
    const saved = screen.snapshot()
    screen.process(enc.encode("\x1b]99;i=a:d=0;Stale title\x07"))
    if (action === "restore") screen.restore(saved)
    else screen.reset()
    screen.process(enc.encode("\x1b]99;i=a:p=body;Body\x07"))
    expect(screen.getNotifications()).toEqual(["Body"])
  })
})

// ═══════════════════════════════════════════════════════
// Snapshot / restore
// ═══════════════════════════════════════════════════════

function expectRestoredSnapshot(snapshot: Snapshot): void {
  const restored = createVtermScreen()
  restored.restore(snapshot)
  expect(restored.snapshot()).toEqual(snapshot)
}

describe("snapshot / restore", () => {
  test("round-trips the deferred-autowrap cursor (past-the-end position)", () => {
    // The checkpoint/resume shape of the PROMPT_SP class: a full-width write
    // leaves the cursor past the last column with the wrap pending. restore()
    // must not clamp that to the last column, or the first byte written by
    // the resumed session overwrites the final cell instead of wrapping.
    const source = createVtermScreen({ cols: 10, rows: 4 })
    source.process(enc.encode("AAAAAAAAAA")) // fills row 0 exactly; wrap pending
    const restored = createVtermScreen({ cols: 10, rows: 4 })
    restored.restore(source.snapshot())
    expect(restored.getCursor()).toEqual({ col: 10, row: 0 })
    restored.process(enc.encode("B"))
    expect(restored.getCell(0, 9).char).toBe("A")
    expect(restored.getCell(1, 0).char).toBe("B")
  })

  test("round-trips T0-T3 screen state", () => {
    const screen = createVtermScreen({ cols: 8, rows: 3, scrollbackLimit: 20 })
    screen.process(enc.encode("\x1b]0;session-title\x07"))
    screen.process(enc.encode("\x1b]7;file://localhost/tmp/project\x07"))
    screen.process(enc.encode("\x1b[38;2;1;2;3mone\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix"))
    screen.process(enc.encode("\x1b[?25l\x1b[6 q\x1b[?6h\x1b[?7l\x1b[4h\x1b[?69h\x1b[2;6s"))
    screen.process(enc.encode("\x1b[?1049hALT\x1b[2;3H"))

    const snapshot = screen.snapshot()

    expect(snapshot.version).toBe(1)
    expect(snapshot.title).toBe("session-title")
    expect(snapshot.cwd).toBe("file://localhost/tmp/project")
    expect(snapshot.cursor.shape).toBe("bar")
    expect(snapshot.cursor.visible).toBe(false)
    expect(snapshot.modes.origin).toBe(true)
    expect(snapshot.modes.autoWrap).toBe(false)
    expect(snapshot.modes.insert).toBe(true)
    expect(snapshot.margins.leftRight).toBe(true)
    expect(snapshot.activeBuffer).toBe("alt")
    expect(snapshot.scrollback.length).toBeGreaterThan(0)

    expectRestoredSnapshot(snapshot)

    screen.process(enc.encode("mutate-source-after-snapshot"))
    expectRestoredSnapshot(snapshot)
  })

  test("has a stable top-level schema", () => {
    const snapshot = createVtermScreen({ cols: 2, rows: 1 }).snapshot()
    expect(Object.keys(snapshot).sort()).toEqual([
      "activeBuffer",
      "alt",
      "attrs",
      "clipboard",
      "colors",
      "cols",
      "cursor",
      "cwd",
      "iconLabel",
      // Sparse DEC line attributes (DECDWL/DECDHL). Optional on the type and
      // absent from older snapshots, but always emitted by snapshot().
      "lineAttrs",
      "main",
      "margins",
      "modes",
      "notifications",
      "parser",
      "rows",
      "savedState",
      "scrollback",
      "scrollbackLimit",
      "scrollbackSoftWrapped",
      "tabStops",
      "title",
      "unicode",
      "version",
      "viewportOffset",
    ])
    expect(snapshot.parser).toEqual({
      state: "ground",
      esc: "",
      osc: "",
      dcs: "",
      dcsOverflow: false,
      dcsReceivedLength: 0,
      dcsStart: { row: 0, col: 0 },
      apc: "",
      apcOverflow: false,
      apcReceivedLength: 0,
      apcStart: { row: 0, col: 0 },
      utf8PendingBytes: [],
    })
    expect(snapshot.unicode).toMatchObject({ charsetG0: false, charsetG1: false, activeG1: false })
    expect(snapshot.savedState).toMatchObject({ charsetG0: false, charsetG1: false, activeG1: false })
  })

  test("rejects unsupported snapshot versions", () => {
    const screen = createVtermScreen()
    const snapshot = screen.snapshot()

    expect(() => {
      screen.restore({ ...snapshot, version: 999 } as unknown as Snapshot)
    }).toThrow(/Unsupported vterm snapshot version/)
  })

  test("rejects malformed snapshots without mutating the current screen", () => {
    const target = screenWith("target", { cols: 6, rows: 2 })
    const before = target.snapshot()
    const donor = screenWith("donor", { cols: 8, rows: 3 }).snapshot()
    const malformed = { ...donor, colors: undefined } as unknown as Snapshot

    expect(() => {
      target.restore(malformed)
    }).toThrow(/Invalid vterm snapshot colors/)
    expect(target.snapshot()).toEqual(before)
  })

  test("optional charset fields reject wrong types atomically without editing the caller snapshot", () => {
    const target = screenWith("target", { cols: 10, rows: 2 })
    const before = target.snapshot()
    const donor = screenWith("\x1b)0\x0e", { cols: 10, rows: 2 }).snapshot()
    for (const section of ["unicode", "savedState"] as const) {
      for (const key of ["charsetG1", "activeG1"] as const) {
        for (const invalid of ["not-a-boolean", undefined]) {
          const malformed = structuredClone(donor)
          Reflect.set(malformed[section], key, invalid)
          const inputBefore = structuredClone(malformed)
          expect(() => target.restore(malformed), `${section}.${key}=${String(invalid)}`).toThrow(
            `Invalid vterm snapshot ${section}.${key}`,
          )
          expect(target.snapshot(), `${section}.${key}`).toEqual(before)
          expect(malformed, `${section}.${key} input`).toEqual(inputBefore)
        }
      }
    }
  })

  test("old snapshots default absent G1 and GL fields without mutating the input", () => {
    const source = screenWith("\x1b)0\x0e", { cols: 10, rows: 2 })
    const old = source.snapshot()
    delete old.unicode.charsetG1
    delete old.unicode.activeG1
    delete old.savedState.charsetG1
    delete old.savedState.activeG1
    const inputBefore = JSON.stringify(old)
    const restored = createVtermScreen({ cols: 10, rows: 2 })
    restored.restore(old)
    restored.process(enc.encode("l"))
    expect(restored.getCell(0, 0).char).toBe("l")
    expect(restored.snapshot().unicode).toMatchObject({ charsetG1: false, activeG1: false })
    expect(JSON.stringify(old)).toBe(inputBefore)
  })

  test("a pending G1 designator survives JSON snapshot and old empty-buffer pending state selects G0", () => {
    const pending = screenWith("\x1b)", { cols: 10, rows: 2 }).snapshot()
    expect(pending.parser).toMatchObject({ state: "escape_charset", esc: ")" })
    const restored = createVtermScreen({ cols: 10, rows: 2 })
    restored.restore(JSON.parse(JSON.stringify(pending)) as Snapshot)
    restored.process(enc.encode("0\x0el"))
    expect(restored.getCell(0, 0).char).toBe("┌")
    expect(restored.snapshot().unicode).toMatchObject({ charsetG0: false, charsetG1: true, activeG1: true })

    const old = screenWith("\x1b(", { cols: 10, rows: 2 }).snapshot()
    old.parser.esc = ""
    const oldRestored = createVtermScreen({ cols: 10, rows: 2 })
    oldRestored.restore(old)
    oldRestored.process(enc.encode("0l"))
    expect(oldRestored.getCell(0, 0).char).toBe("┌")
    expect(oldRestored.snapshot().unicode).toMatchObject({ charsetG0: true, charsetG1: false, activeG1: false })
  })

  test("resumes CSI, OSC, DCS, and UTF-8 parser cut points", () => {
    const csi = createVtermScreen({ cols: 4, rows: 1 })
    csi.process(enc.encode("\x1b[31"))
    const csiRestored = createVtermScreen({ cols: 4, rows: 1 })
    csiRestored.restore(csi.snapshot())
    csiRestored.process(enc.encode("mR"))
    const csiFresh = screenWith("\x1b[31mR", { cols: 4, rows: 1 })
    expect(csiRestored.snapshot()).toEqual(csiFresh.snapshot())

    const osc = createVtermScreen()
    osc.process(enc.encode("\x1b]0;half"))
    const oscRestored = createVtermScreen()
    oscRestored.restore(osc.snapshot())
    oscRestored.process(enc.encode(" title\x07"))
    expect(oscRestored.getTitle()).toBe("half title")

    const responses: string[] = []
    const dcs = createVtermScreen()
    dcs.process(enc.encode("\x1bP+q54"))
    const dcsRestored = createVtermScreen({ onResponse: (r) => responses.push(r) })
    dcsRestored.restore(dcs.snapshot())
    dcsRestored.process(enc.encode("4e\x1b\\"))
    expect(responses).toEqual(["\x1bP1+r544e=767465726d\x1b\\"])

    const utf8 = createVtermScreen({ cols: 2, rows: 1 })
    utf8.process(new Uint8Array([0xe2]))
    const utf8Restored = createVtermScreen({ cols: 2, rows: 1 })
    utf8Restored.restore(utf8.snapshot())
    utf8Restored.process(new Uint8Array([0x82, 0xac]))
    expect(utf8Restored.getCell(0, 0).char).toBe("€")
  })

  test("restored snapshots resize deterministically", () => {
    const source = createVtermScreen({ cols: 5, rows: 5 })
    source.process(enc.encode("abcdefghijklmno"))
    source.resize(10, 5)

    const restored = createVtermScreen()
    restored.restore(source.snapshot())
    restored.resize(5, 5)

    const fresh = createVtermScreen({ cols: 5, rows: 5 })
    fresh.process(enc.encode("abcdefghijklmno"))
    fresh.resize(10, 5)
    fresh.resize(5, 5)

    expect(restored.snapshot()).toEqual(fresh.snapshot())
  })

  test("split feed through snapshot matches uninterrupted feed", () => {
    const chunks = [
      enc.encode("alpha\r\n"),
      enc.encode("\x1b[?25l\x1b[38;5;196m"),
      new Uint8Array([0xf0, 0x9f]),
      new Uint8Array([0x8c, 0x8a]),
      enc.encode("\x1b[?1049hALT\x1b[?1049lomega"),
    ]
    const split = createVtermScreen({ cols: 10, rows: 4, scrollbackLimit: 20 })
    const uninterrupted = createVtermScreen({ cols: 10, rows: 4, scrollbackLimit: 20 })

    for (const chunk of chunks) uninterrupted.process(chunk)
    split.process(chunks[0]!)
    split.process(chunks[1]!)
    split.process(chunks[2]!)

    const restored = createVtermScreen()
    restored.restore(split.snapshot())
    for (const chunk of chunks.slice(3)) restored.process(chunk)

    expect(restored.snapshot()).toEqual(uninterrupted.snapshot())
  })
})

describe("getScrollbackText", () => {
  test("returns scrolled-off rows oldest-first, rendered like getText", () => {
    const screen = screenWith("a\r\nb\r\nc\r\nd\r\ne", { cols: 10, rows: 3 })
    expect(screen.getScrollbackText()).toBe("a\nb")
    expect(screen.getText()).toBe("c\nd\ne")
  })

  test("is empty with no scrollback and survives snapshot round-trip", () => {
    const fresh = screenWith("only", { cols: 10, rows: 3 })
    expect(fresh.getScrollbackText()).toBe("")

    const scrolled = screenWith("1\r\n2\r\n3\r\n4\r\n5", { cols: 10, rows: 3 })
    const restored = createVtermScreen({ cols: 10, rows: 3 })
    restored.restore(scrolled.snapshot())
    expect(restored.getScrollbackText()).toBe(scrolled.getScrollbackText())
  })
})

describe("ECH background color erase", () => {
  test("ECH erases with the current background (BCE), matching EL/ED", () => {
    const screen = createVtermScreen({ cols: 10, rows: 2 })
    const feed = (s: string) => screen.process(new TextEncoder().encode(s))
    feed("abcdef")
    feed("\x1b[1;2H") // cursor over "b"
    feed("\x1b[48;2;10;20;30m\x1b[3X") // erase b,c,d with blue-ish bg
    for (const col of [1, 2, 3]) {
      const cell = screen.getCell(0, col)
      expect(cell.char).toBe("")
      expect(cell.bg).toEqual({ r: 10, g: 20, b: 30 })
    }
    expect(screen.getCell(0, 0).char).toBe("a")
    expect(screen.getCell(0, 4).char).toBe("e")
    expect(screen.getCell(0, 4).bg).toBeNull()
  })
})

describe("resize exchanges rows with scrollback", () => {
  const rowText = (cells: { char: string }[]): string =>
    cells
      .map((c) => c.char || " ")
      .join("")
      .trimEnd()

  test("shrinking banks the rows it pushes off the top instead of dropping them", () => {
    // These rows are history exactly as much as rows a linefeed scrolled away.
    // Discarding them meant making a pane shorter silently destroyed content.
    const screen = createVtermScreen({ cols: 80, rows: 25, scrollbackLimit: 1000 })
    screen.process(enc.encode(Array.from({ length: 25 }, (_, i) => `line ${String(i)}`).join("\r\n")))
    expect(screen.getScrollbackLength()).toBe(0)

    screen.resize(80, 10)

    expect(screen.getScrollbackLength()).toBe(15)
    const snap = screen.snapshot()
    expect(snap.scrollbackSoftWrapped).toHaveLength(snap.scrollback.length)
    // Oldest first, so history reads in the order it happened.
    expect(rowText(snap.scrollback[0]!)).toBe("line 0")
    expect(rowText(snap.scrollback[14]!)).toBe("line 14")
    // ...and the screen keeps the newest rows.
    // getRow is viewport-relative: row 0 is the top visible line.
    expect(rowText(screen.getRow(0))).toBe("line 15")
  })

  test("growing taller pops history back instead of leaving a blank band", () => {
    const screen = createVtermScreen({ cols: 80, rows: 10, scrollbackLimit: 1000 })
    screen.process(enc.encode(Array.from({ length: 20 }, (_, i) => `line ${String(i)}`).join("\r\n")))
    const banked = screen.getScrollbackLength()
    expect(banked).toBeGreaterThan(0)
    const cursorBefore = screen.getCursor().row

    screen.resize(80, 15)

    // Five rows of history came back, and the content moved DOWN to make room
    // rather than the new rows appearing empty underneath it.
    expect(screen.getScrollbackLength()).toBe(banked - 5)
    expect(screen.getCursor().row).toBe(cursorBefore + 5)
    expect(rowText(screen.getRow(0))).toBe("line 5")

    const snap = screen.snapshot()
    expect(snap.scrollbackSoftWrapped).toHaveLength(snap.scrollback.length)
  })

  test("widening alone does not unspool history", () => {
    // Re-joining wrapped lines frees rows; that is not room to restore into.
    // Treating it as room pushed a reflowed screen down by a row.
    const screen = createVtermScreen({ cols: 10, rows: 5, scrollbackLimit: 1000 })
    screen.process(enc.encode(Array.from({ length: 12 }, (_, i) => `${"w".repeat(9)}${String(i % 10)}`).join("\r\n")))
    const banked = screen.getScrollbackLength()
    expect(banked).toBeGreaterThan(0)

    screen.resize(40, 5)

    expect(screen.getScrollbackLength()).toBe(banked)
  })
})

// @failure An untracked mode is fabricated as reset, or tracked state stops following set/reset.
// @level l0
// @consumer Terminal mode readers, including Termless and Terminfo.
test("mode readback distinguishes tracked set/reset from an untracked mode", () => {
  const screen = createVtermScreen({ cols: 20, rows: 4 })
  const encoder = new TextEncoder()
  const modes = [
    ["applicationCursor", 1],
    ["autoWrap", 7],
    ["sgrMouse", 1006],
    ["leftRightMargin", 69],
    ["altScroll", 1007],
  ] as const
  for (const [name, number] of modes) {
    screen.process(encoder.encode(`\x1b[?${number}h`))
    expect(screen.getMode(name), `${name} set`).toBe(true)
    screen.process(encoder.encode(`\x1b[?${number}l`))
    expect(screen.getMode(name), `${name} reset`).toBe(false)
  }
  expect(screen.getMode("untracked-mode")).toBeNull()
})

// @failure XTSAVE (CSI ? Pm s), XTRESTORE (CSI ? Pm r), or another private CSI falls through to DECRST and resets the mode (#32481).
// @level l0
// @consumer Terminal mode readers and XTSAVE/XTRESTORE probes, including Termless and Terminfo.
describe("XTSAVE / XTRESTORE (CSI ? Pm s / CSI ? Pm r) and non-DECSET/DECRST private CSI (#32481)", () => {
  test("CSI ? 7 s (XTSAVE) does not reset DECAWM when autoWrap is on", () => {
    const screen = createVtermScreen({ cols: 20, rows: 4 })
    const encoder = new TextEncoder()
    screen.process(encoder.encode("\x1b[?7h"))
    expect(screen.getMode("autoWrap")).toBe(true)

    screen.process(encoder.encode("\x1b[?7s"))
    expect(screen.getMode("autoWrap")).toBe(true)
  })

  test("XTSAVE (CSI ? Pm s) and XTRESTORE (CSI ? Pm r) save, overwrite, and restore DEC private modes", () => {
    const screen = createVtermScreen({ cols: 20, rows: 4 })
    const encoder = new TextEncoder()

    // Save OFF, set ON, restore -> OFF
    screen.process(encoder.encode("\x1b[?7l\x1b[?7s\x1b[?7h\x1b[?7r"))
    expect(screen.getMode("autoWrap")).toBe(false)

    // Save ON, set OFF, restore -> ON
    screen.process(encoder.encode("\x1b[?7h\x1b[?7s\x1b[?7l\x1b[?7r"))
    expect(screen.getMode("autoWrap")).toBe(true)

    // Overwrite saved state: save ON, set OFF, save OFF, set ON, restore -> OFF
    screen.process(encoder.encode("\x1b[?7h\x1b[?7s\x1b[?7l\x1b[?7s\x1b[?7h\x1b[?7r"))
    expect(screen.getMode("autoWrap")).toBe(false)

    // Multi-parameter save/restore (DECCKM ?1 and DECAWM ?7)
    screen.process(encoder.encode("\x1b[?1h\x1b[?7h\x1b[?1;7s\x1b[?1l\x1b[?7l\x1b[?1;7r"))
    expect(screen.getMode("applicationCursor")).toBe(true)
    expect(screen.getMode("autoWrap")).toBe(true)
  })

  test("XTRESTORE skips unchanged modes: restoring ?3 (DECCOLM) at its current state does not wipe the screen", () => {
    const screen = createVtermScreen({ cols: 20, rows: 4 })
    const encoder = new TextEncoder()
    screen.process(encoder.encode("hello\x1b[?3s\x1b[?3r"))
    expect(screen.getText().split("\n")[0]).toBe("hello")
  })

  test("XTRESTORE skips unchanged mouse mode: ?1000 saved off, ?1002 set, ?1000r leaves ?1002 on", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ cols: 20, rows: 4, onResponse: (s) => responses.push(s) })
    const encoder = new TextEncoder()
    screen.process(encoder.encode("\x1b[?1000s\x1b[?1002h\x1b[?1000r\x1b[?1002$p"))
    expect(screen.getMode("mouseTracking")).toBe(true)
    expect(responses).toEqual(["\x1b[?1002;1$y"])
  })

  test("unrecognized mode ?9999s/?9999r is a no-op, ?1048 has no saved boolean state, and reset() clears saved modes", () => {
    const responses: string[] = []
    const screen = createVtermScreen({ cols: 20, rows: 4, onResponse: (s) => responses.push(s) })
    const encoder = new TextEncoder()

    // Unrecognized ?9999s then ?9999r saves nothing and is a no-op; ?1048$p still reports 2
    screen.process(encoder.encode("\x1b[?7h\x1b[?9999s\x1b[?9999r\x1b[?9999$p\x1b[?1048$p"))
    expect(screen.getMode("autoWrap")).toBe(true)
    expect(responses).toEqual(["\x1b[?9999;0$y", "\x1b[?1048;2$y"])

    // Save ?7l (off), reset screen (autoWrap returns to true and savedPrivateModes clears), then ?7r stays true
    screen.process(encoder.encode("\x1b[?7l\x1b[?7s"))
    screen.reset()
    expect(screen.getMode("autoWrap")).toBe(true)
    screen.process(encoder.encode("\x1b[?7r"))
    expect(screen.getMode("autoWrap")).toBe(true)
  })

  test("XTSAVE / XTRESTORE (?1049) saves and restores altScreen state and skips unchanged ?1049", () => {
    const screen = createVtermScreen({ cols: 20, rows: 4 })
    const encoder = new TextEncoder()

    // Save ?1049 off on main screen, switch to alt screen, restore -> back on main screen
    screen.process(encoder.encode("main\x1b[?1049s\x1b[?1049halt\x1b[?1049r"))
    expect(screen.getMode("altScreen")).toBe(false)
    expect(screen.getText().split("\n")[0]).toBe("main")

    // Save ?1049 on while in alt screen, restoring while already on alt screen does not clear alt buffer
    screen.process(encoder.encode("\x1b[?1049halt\x1b[?1049s\x1b[?1049r"))
    expect(screen.getMode("altScreen")).toBe(true)
    expect(screen.getText().split("\n")[0]).toBe("alt")

    // Leave alt screen (?1049l) then restore saved ?1049 on (?1049r) -> enters alt screen
    screen.process(encoder.encode("\x1b[?1049l\x1b[?1049r"))
    expect(screen.getMode("altScreen")).toBe(true)
  })

  test("unhandled private CSI final bytes or intermediates do not reset DEC private modes", () => {
    const screen = createVtermScreen({ cols: 20, rows: 4 })
    const encoder = new TextEncoder()
    screen.process(encoder.encode("\x1b[?1h\x1b[?7h"))
    expect(screen.getMode("applicationCursor")).toBe(true)
    expect(screen.getMode("autoWrap")).toBe(true)

    screen.process(encoder.encode("\x1b[?1$l\x1b[?7$h\x1b[?1;7S"))
    expect(screen.getMode("applicationCursor")).toBe(true)
    expect(screen.getMode("autoWrap")).toBe(true)
  })
})
