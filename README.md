# vterm

VT terminal emulator monorepo. Pure TypeScript, zero dependencies.

## Packages

| Package                     | npm                                                  | Description                                                                      |
| --------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------- |
| [vt100.js](packages/vt100/) | [`vt100.js`](https://www.npmjs.com/package/vt100.js) | Strict VT100 — monochrome. SGR pages 3-14 and 3-27; cursor page 3-14             |
| [vt220.js](packages/vt220/) | [`vt220.js`](https://www.npmjs.com/package/vt220.js) | VT220 — monochrome. SGR §4.9.1 pages 4-28; insert lines §4.11 page 4-30          |
| [vterm.js](packages/vterm/) | [`vterm.js`](https://www.npmjs.com/package/vterm.js) | Modern terminal emulator — 100% of [terminfo.dev](https://terminfo.dev) features |

## Why three packages?

**vt100.js** is the strict baseline — a monochrome DEC VT100 (EK-VT100-UG-001, August 1978). SGR on pages 3-27 and 3-14 is reset, bold, underline, blink and inverse (Ps 0, 1, 4, 5 and 7). Any other parameter value is ignored, so there is no colour.

**vt220.js** stays monochrome. VT220 SGR is EK-VT220-RM-001 §4.9.1, pages 4-28: Ps 0, 1, 4, 5, 7, 22, 24, 25 and 27. That list has no Ps 8 and no colour parameters, so there is no conceal and no eight-colour SGR. Insert lines are §4.11, page 4-30. Cursor save and restore are §4.7, pages 4-26 and 4-27. IND, NEL and RI are §4.7, page 4-26. DECTCEM is §4.6.7, page 4-20.

**vterm.js** is comprehensive — it targets 100% coverage of the [terminfo.dev feature matrix](https://terminfo.dev): every SGR attribute, every cursor mode, every DEC private mode, every OSC/DCS sequence, device attribute responses, mouse tracking, synchronized output, text reflow, and Unicode rendering (emoji ZWJ, regional indicators, variation selectors).

Use vt100.js for strict VT100 conformance. Use vt220.js for most terminal testing. Use vterm.js when you need everything.

## Install

```bash
npm install vt100.js    # Strict VT100 emulator (monochrome)
npm install vt220.js    # VT220 emulator (monochrome)
npm install vterm.js    # Modern full-featured emulator
```

## Quick Start

```typescript
import { createVt100Screen } from "vt100.js"

const screen = createVt100Screen({ cols: 80, rows: 24 })
screen.process(new TextEncoder().encode("Hello, \x1b[1mBold\x1b[0m World!"))
console.log(screen.getText()) // "Hello, Bold World!"
```

```typescript
import { createVtermScreen } from "vterm.js"

const screen = createVtermScreen({ cols: 80, rows: 24 })
screen.process(new TextEncoder().encode("\x1b[1;4:3;38;2;255;100;0mStyled\x1b[0m"))
const cell = screen.getCell(0, 0)
// cell.bold === true, cell.underline === "curly", cell.fg === { r: 255, g: 100, b: 0 }
```

## Development

```bash
npm install
npm test          # Run all tests
npm run typecheck # TypeScript check
```

## How it connects

These are libraries, not applications: bytes in, a queryable screen out. Nothing here opens a PTY, keeps a clock, or writes a file. Everything downstream is a different **read** of the same screen.

```text
bytes            a live PTY, a test fixture, or a stored session
  ↓
vterm.js         the screen model — parse, cells, cursor, modes
  ↓
snapshot()       a serializable value: the whole screen at one instant
  ↓
consumers        assert on it · render it · store it as a restore keyframe
```

Read each arrow as _hands a value to_, not as _depends on_. The emulator never learns which of the three byte sources it is being fed, and that is the property the layers above are built on.

**A test harness wraps a screen as a backend.** [Termless](https://termless.dev) implements its `TerminalBackend` interface over `createVtermScreen`, which is what lets its region selectors and matchers query a vterm.js screen the same way they query xterm.js, Ghostty, or Alacritty. See the [backend guide](https://termless.dev/guide/backends).

**A session recorder wraps a snapshot as a checkpoint.** `screen.snapshot()` returns a plain serializable value, so a recorder can persist one periodically and replay only the bytes appended since — reconstructing any earlier instant without keeping every byte of the session. `screen.restore(snapshot)` is the way back in, `encodeScreenSnapshotBinary` / `decodeScreenSnapshotBinary` the compact on-disk form, and `serializeSnapshot` (state → minimal ANSI) the same seam for consumers that want text rather than cells.

That makes the snapshot shape a **durable format, not just an in-memory type**. Snapshots are written to disk by callers this repo never sees. A field whose meaning changes silently invalidates every checkpoint already on disk, so a snapshot change is a compatibility decision — introduce a new field, never redefine an existing one.

**Independent icon and window labels in v1 snapshots.** `title` remains the window title; optional `iconLabel` stores the independent icon label. New snapshots always include it, including an empty string. The v1 binary codec preserves the field's presence or absence without supplying a default. Only `restore()` maps legacy absence to `title`, preserving those checkpoints' former CSI20 reply; it cannot recover whether that title originally came from OSC0 or OSC2. Supplied `undefined`, `null` and other non-string values are invalid. Older readers ignore the added header key and lose independent icon semantics. Live OSC0 sets both labels, OSC1 sets only the icon and OSC2 sets only the window title. `getTitle()` and `title$` remain window-only.

ANSI `includeTitle` still means the nonempty window title, now emitted as OSC2. It no longer overwrites the receiver's icon label through the former OSC0 side effect. Its default is false, and an empty title remains omitted; ANSI serialization does not transfer independent icon state. Use the binary snapshot for exact state transfer.

**Character sets in v1 snapshots.** `unicode` and `savedState` now carry optional `charsetG1` and `activeG1` booleans alongside the unchanged `charsetG0` bit. New snapshots always write both fields; old snapshots without them restore with ASCII designated as G1 and G0 invoked into GL. An old reader ignores these fields in a new snapshot: its painted cells still restore, but subsequent text written while G1 should be invoked may render as ordinary letters until the application designates or shifts again. An old snapshot whose `charsetG0` bit came from the former mistaken handling of `ESC ) 0` cannot be recognized as such by any reader, so its original G1 intent cannot be recovered.

The supported character-set scope is ASCII and DEC Special Graphics designated independently as G0 or G1, with SO invoking G1 and SI returning to G0. G2, G3, other designations, and single shifts need additional state and are not represented by these three booleans.

**Scrubbing to a past instant asks this library for nothing new.** "What did that screen look like at 14:02" decomposes into exactly two calls a caller already has: `restore()` the nearest checkpoint, then `process()` the bytes recorded between then and 14:02. There is no history mode, no seek, and no clock here — the timeline belongs to the caller. That is deliberate: a live read and a historical read are the same call sequence, so they cannot drift apart, and a bug in one is a bug in both.

**One engine, many oracles.** vt100.js and vt220.js are conformance tiers of one lineage, not alternatives to run in production — they exist so a strict-VT100 or VT220 claim can be tested against an emulator that genuinely refuses everything newer. Downstream, only vterm.js is meant to be the screen model an application actually runs. Other emulators stay reachable through Termless as **differential oracles** — a second opinion when a case disagrees — never as a second engine to maintain. Two screen models mean two sets of bugs and two places to fix each one.

**How the engine is graded.** The differential conformance corpus lives in Termless: cases mined from other emulators' own MIT-licensed test suites — [Ghostty](https://github.com/ghostty-org/ghostty)'s inline Zig unit tests, [neovim's libvterm](https://github.com/neovim/libvterm) reference suite — run against every registered backend, and the resulting terminal states are diffed. A divergence is either a bug here or an entry in a `known-gaps.json` ledger that ratchets both ways: an un-ledgered failure fails the build, and a ledgered gap that starts passing fails too, until someone removes the entry. Grading goes through the ordinary `TerminalBackend` seam, so there is no test-only door into this emulator — a passing grade is evidence about the code that ships. Details: [conformance corpus](https://termless.dev/advanced/conformance-corpus).

## Ecosystem

- [Termless](https://termless.dev) — headless terminal testing (uses vt100.js as default backend)
- [Terminfo.dev](https://terminfo.dev) — terminal feature support tables (tests both packages)
- [Silvery](https://silvery.dev) — React TUI framework

## License

MIT
