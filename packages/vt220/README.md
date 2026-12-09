# vt220.js

Pure TypeScript VT220 terminal emulator with zero runtime dependencies.

Part of the [vterm](https://github.com/beorn/vterm) monorepo.

```typescript
import { createVt220Screen } from "vt220.js"

const screen = createVt220Screen({ cols: 80, rows: 24 })
screen.process(new TextEncoder().encode("Hello"))
const pasteBytes = screen.encodePaste("pasted text\n")
```

`process(data)` feeds terminal output to the screen. `encodePaste(text)`
returns a `Uint8Array` for the caller to deliver to the application. Encoding
does not process text, change screen state, or call `onResponse`.

Mode 2004 is not implemented: paste is never framed, including after
`CSI ? 2004 h`. `getMode("bracketedPaste")` returns `false`. All text is
preserved as UTF-8, including embedded escape sequences and framing markers.
LF, CR and CRLF pass through unchanged; LNM never changes paste bytes.

Printable output is the DEC repertoire only, EK-VT220-RM-001 §2.4, pages 2-7 to
2-12: 0x20-0x7E and 0xA0-0xFF (the DEC Multinational right half). DEL, the C1
range and any character above 0xFF (an emoji, U+25CF) are ignored and move the
cursor nowhere.

Rendition is monochrome. SGR is EK-VT220-RM-001 §4.9.1, pages 4-28, and accepts exactly Ps 0, 1, 4, 5, 7, 22, 24, 25 and 27. That list has no Ps 8 and no colour parameters. Other semicolon parameters are ignored independently: `CSI 1;31m` sets
bold without color; `CSI 38;2;1;4;5m` sets bold, underline and blink. A colon
parameter such as `38:2::1:2:3` is ignored as a whole.

CHA, VPA, CNL, CPL, CSI s/u, SU/SD and ED 3 are ignored. XTWINOPS 18 sends
no reply. OSC strings retain their existing consumption behavior but do not
set a title. DEC cursor save and restore (ESC 7/8) are §4.7, pages 4-26 and 4-27. IND, NEL and RI are §4.7, page 4-26. DECTCEM is §4.6.7, page 4-20. Insert lines are §4.11, page 4-30.

Snapshots retain the historical mode set; paste encoding adds no stored state.

`getUnhandledSequences()` returns copied, ordered reports from the engine's
existing ignore paths: `{ kind: "osc", code: "777" }` for a completed OSC command,
or `{ kind: "csi", code: "3m" }` for each ignored numeric SGR operand. Ignored
DECSET/DECRST parameters add one entry each (`?1000h`/`?1000l`); ignored CSI #P/#Q
add `#P`/`#Q`. Handled mode parameters and other private/intermediate commands
add no entry. Numeric command values are non-negative safe integers, normalized without leading zeros, never payloads
or reconstructed input. Colon groups have already lost their numeric identity
and produce no report. Incomplete, malformed or overflowing OSC input also
produces none. An empty report makes no support decision.

History retains at least the most recent 1000 reports, dropping the oldest in
bulk after it grows past 2000. Public reset and a full terminal reset clear it. SGR 0 and
resize preserve it. History belongs to this instance and is not serialized in
snapshots: restore preserves the destination's existing history. Completing a
restored pending OSC records a new observation when its terminator arrives.
