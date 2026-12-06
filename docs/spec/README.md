# Spec (source of truth)

Firmware, the companion app and the device simulator all build against these
files. If code and spec disagree, fix one of them in the same change.

| File | What it defines |
| --- | --- |
| [note-events.md](note-events.md) | Song file: header and the 8-byte note event |
| [ble-protocol.md](ble-protocol.md) | GATT service, song upload, transport commands, status and results |
| [colors.md](colors.md) | LED colors, motion cues, palettes, feedback timing |
| [pin-map.md](pin-map.md) | ESP32-S3 pin assignments (draft) and LED addressing |
| [examples/](examples/) | A sample song as JSON and as the binary the guitar receives |

Status: **v1 draft, written at M0.** Nothing here has been run on hardware yet.

## Conventions

- All multi-byte integers are **little-endian**. No padding beyond what the
  tables show.
- **String 1 is the high E string, string 6 is the low E**, as in tablature.
  On the wire strings are stored zero-based (0 to 5).
- **Fret 0 is the open string.** Frets are always counted from the nut, even
  with a capo.
- Times are milliseconds. "Song time" means time at 100% tempo.
- Values marked *(guess)* are starting points that have not been measured.
  Tune them on the bench and update this spec in the same change.

## Changing the spec

Until M1 passes, the protocol is hand-written on both sides (no schema, no
generated code). A protocol change is one commit that touches the spec, the
firmware and the app together. Bump `PROTOCOL_VERSION` in
[ble-protocol.md](ble-protocol.md) or `format_version` in
[note-events.md](note-events.md) when a change breaks old peers.

After M1, the tables in these files move into one schema file in `protocol/`
that generates the C header and the app's types.

`tools/lgs.py` is the reference encoder and decoder for the song file. If an
implementation and that script disagree about bytes, check the spec text and
fix whichever is wrong.
