# Changelog

## 0.17.0

### Breaking

- vt100.js and vt220.js keep no host history, as DEC terminals did: a line
  that scrolls off the top is gone. getScrollbackLength() and
  getViewportOffset() are always 0, scrollViewport() does nothing, getText()
  returns the screen, and scrollbackLimit is accepted with no effect. The
  vt220.js snapshot always carries an empty scrollback and viewportOffset 0,
  and restore() refuses one that carries history, naming it. vterm.js keeps
  its scrollback.
- vt100.js and vt220.js print only the DEC repertoire, as DEC terminals did:
  vt100.js keeps 0x20-0x7E, and vt220.js keeps 0x20-0x7E and 0xA0-0xFF (the DEC
  Multinational right half). DEL, the C1 range and any other character, such
  as an emoji or U+25CF, are ignored and move the cursor nowhere; a scalar
  split across process() calls is still decoded whole first. vterm.js is
  unchanged.

### Changes

- vterm.js behaviour is unchanged. Its version advances with the shared release.

## 0.16.0

### Breaking

- vt220.js ScreenSnapshot (an exported type) is now version 2 with a required
  tabStops field: the tab stops as ascending 0-based columns inside the screen.
  snapshot() emits version 2. restore() still accepts version 1, which means
  the default stop every 8 columns, the only stops that engine could hold; any
  other version, and a stop that is not a unique column inside the screen,
  refuses by name.

### Changes

- vt100.js and vt220.js honour HTS (ESC H) and TBC (CSI g / CSI 0 g clears the
  stop at the cursor, CSI 3 g clears every stop; other parameters do nothing),
  both genuine DEC controls. TAB moves to the next stop or the right margin;
  power-up, RIS and new columns after a wider resize get a stop every 8
  columns, and custom stops inside the old width are kept. Before, both
  engines had a fixed stop every 8 columns.
- vterm.js behaviour is unchanged: its tab-stop code moved to a module the
  three engines share. Its version advances with the shared release.

## 0.15.0

- vterm.js adds the optional onClipboardWrite(selector, base64) setting. It is
  called once for each OSC 52 clipboard set, with the selector and base64
  payload exactly as received, before decoding; a query never calls it.
- vterm.js no longer answers an OSC 52 set with an ESC]52 reply. No terminal
  echoes a clipboard write, and the echo looked like a read-back that never
  happened. Queries are answered as before.
- vt100.js and vt220.js behavior is unchanged; their versions advance with the
  shared release.
- Published from a maintainer host, not GitHub Actions, so the 0.15.0 packages
  carry no npm provenance attestation. GitHub Actions are switched off on the
  beorn repositories for a billing stop. The tarballs are the ones
  verify-publishable checked, and their npm integrity matches its receipt.

## 0.14.0

- vterm.js adds the optional pixelGeometry setting for embedders to supply
  cell dimensions used by pixel-size query replies. Without it, those replies
  retain their existing zero dimensions.
- vt100.js and vt220.js behavior is unchanged; their versions advance with the
  shared release.

- DECCOLM now switches the actual grid to 80 or 132 columns, so embedders observe
  a size change. It honours the ?40 column-switching gate. The gate starts open for
  compatibility with existing callers; a real terminal may start it closed.
  A closed gate leaves the screen untouched. Snapshots preserve the gate.
- Application text in query replies omits C0, DEL and C1 control characters;
  notification and graphics identifiers use Kitty's restricted character set.
  Clean values keep their existing reply bytes. Invalid XTGETXRES names receive
  a refusal without echoing the name.
- OSC payloads accept up to 8192 code units. Longer sequences stay consumed
  through their terminator instead of becoming screen text; the earlier parser
  dropped to ground after 4096 code units.
- OSC 99 delivers completed title/body notifications through getNotifications.
  OSC 5522 implements text/plain transfers using the same clipboard as OSC 52.
  With mode 5522 set, encodePaste(text) updates that clipboard and returns a
  MIME-list paste event; it takes priority over bracketed-paste mode 2004.
  Mode-off paste bytes retain their existing encoding.
- vterm.js implements reverse wraparound, smooth-scroll mode readback, SGR
  push/pop and the non-indexed CSI color stack using its existing palette store.
  New mode and SGR stack snapshot fields are optional version-1 header members;
  older snapshots restore their reset defaults.
- DECSACE now defaults to stream extent (0), so multi-row DECCARA/DECRARA
  affect the cells from start to end. Send CSI 2 * x for rectangular extent.
  Indexed palette slots remain unimplemented; color stack reports active depth.

## 0.13.2

- vterm.js now implements `XTSAVE` (`CSI ? Pm s`) and `XTRESTORE` (`CSI ? Pm r`)
  for its supported boolean DEC private modes (`1`, `2`, `3`, `4`, `5`, `6`,
  `7`, `12`, `25`, `45`, `47`, `66`, `67`, `69`, `1000`, `1002`, `1003`, `1004`,
  `1005`, `1006`, `1007`, `1015`, `1016`, `1047`, `1049`, `2004`, `2026`, `2027`),
  saving and restoring per-mode state, skipping modes already at their saved
  state on restore, clearing saved state on reset, and ignoring unhandled
  private CSI sequences instead of treating non-`h` final bytes as `DECRST`.
- vt100.js and vt220.js behavior is unchanged; their versions advance with the
  shared release.

## 0.13.1

- vt100.js and vt220.js now report each ignored DECSET/DECRST parameter
  through the existing `getUnhandledSequences()` reader, with codes such as
  `?1000h` and `?1000l`. Ignored CSI #P/#Q report `#P`/`#Q` separately.
- Handled modes, other private/intermediate commands and existing SGR/OSC
  behavior are unchanged. A missing report still makes no support decision.
- vterm.js behavior is unchanged; its version advances with the shared release.

## 0.13.0

- vt100.js and vt220.js add `Screen.getUnhandledSequences()`: copied, ordered
  identifiers for completed ignored OSC commands and native ignored SGR operands.
  Reports contain no OSC payload, accept only non-negative safe integers and
  retain at least the newest 1000 entries. Reset and RIS clear the history.
- Preserve existing terminal handling. Colon SGR groups, malformed or incomplete
  OSC input, buffer overflow and unsafe numeric identifiers produce no report;
  an empty report does not establish feature support.
- vterm.js behavior is unchanged; its version advances with the shared release.

## 0.12.0

- Breaking, vt100.js and vt220.js: ignore CHA, VPA, CNL, CPL, CSI s/u,
  SU/SD and ED 3. OSC 0/2 no longer set a title; existing OSC string
  consumption is unchanged. XTWINOPS 18 produces no reply.
- Breaking, vt100.js: ignore DECTCEM and SGR 22/24/25/27. The accepted
  SGR set is exactly 0, 1, 4, 5 and 7; use SGR 0 to reset attributes.
- Breaking, vt220.js: remove standard foreground/background colors
  (SGR 30–37/40–47), default-color operands (39/49), and conceal/reveal
  (8/28). The accepted SGR set is exactly 0, 1, 4, 5, 7, 22, 24, 25 and 27.
  DECTCEM and genuine VT220 insert/delete/selective-erase controls remain.
- Breaking from 0.11.0, both classic engines: semicolon SGR parameters
  apply independently rather than consuming later color groups. For example,
  CSI 38;2;1;4;5m sets bold, underline and blink. Unknown operands are
  ignored; colon operands remain ignored as a whole.
- vterm.js behavior is unchanged; its version advances with the shared release.

## 0.11.0

- Add `Screen.encodePaste(text): Uint8Array` to all three engines using one
  private native encoder. Encoding does not mutate the screen or deliver a
  protocol reply. LF, CR and CRLF are preserved unchanged regardless of LNM.
- vt100.js and vt220.js always return raw UTF-8: mode 2004 is not implemented
  and paste is never framed. `getMode("bracketedPaste")` now returns `false`
  instead of `null`; historical parser and DECRPM reply behavior is unchanged.
- vterm.js uses its existing native mode 2004. When enabled, all embedded
  start/end framing markers are removed before wrapping the payload in one
  bracketed-paste frame. Unbracketed text remains byte-for-byte UTF-8.

- vterm.js `process()` now rejects strings at its byte-only boundary. Pass a
  `Uint8Array`, encoding text with `TextEncoder` before calling it.
- Isolate unsupported classic SGR parameters and control strings so vt100.js
  and vt220.js preserve their existing attributes and parser state.
- Keep vterm.js mouse tracking and mouse encoding state independent.
- Keep DEC private mode 4 separate from ANSI insert mode in all three engines.
- Answer the official vterm.js Capabilities query.
- Advance tabs to the right margin after all tab stops have been cleared.
- Strip embedded paste markers in one linear pass.

## 0.10.1

- Expose vterm.js alternate-scroll mode through getMode("altScroll"), following the engine's existing DECSET/DECRST 1007 state.
- vt100.js and vt220.js are unchanged; their versions advance with the shared release.

## 0.10.0

- Breaking: getMode returns null for modes the engine does not track; was false. Callers must handle the nullable return in vt100.js, vt220.js and vterm.js.
- Keep viewed scrollback rows anchored while new output adds history in all three engines.
- Ignore unsupported colon SGR groups as a whole in vt100.js and vt220.js, preserving existing attributes.

## 0.9.0

- Save and restore window titles and icon labels with XTWINOPS 22/23, including the `iconLabel` exposed by snapshots. Reset clears both stacks.
- Keep the ten most recent saved titles and icon labels, discarding the oldest entry when a stack reaches its cap to match xterm.js.
- vt100.js and vt220.js are unchanged; their versions advance with the shared release.

## 0.8.0

- Refuse Kitty graphics queries with `ENOTSUP` by default. The `kittyGraphics` mode now reports the embedder's declared image-rendering capability.
- Add the `kittyGraphicsImages` screen option so embedders that render images can opt in, and add `iconLabel` to snapshots to preserve icon and window labels independently.
- `serializeSnapshot(..., { includeTitle: true })` now emits OSC 2 (window title only); the receiver's icon label is no longer overwritten.
- Report unknown physical window and cell pixel dimensions as zero instead of inventing dimensions from the cell grid.
- Preserve decoded supplementary Unicode characters in vt100.js and vt220.js.
- Ignore unsupported private CSI sequences in vt100.js and vt220.js instead of applying them as mode resets.
- Consume character-set designation bytes in vt100.js and vt220.js, including sequences split across input chunks, instead of printing them.

## 0.7.1

- Publish compiled JavaScript and TypeScript declarations for vt100.js, vt220.js and vterm.js, so Node imports use the built package.
- Preserve independent G0 and G1 character sets through vterm.js snapshots, saved state and ANSI replay.
