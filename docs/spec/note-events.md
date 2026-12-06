# Song file and note events

The companion app parses the tab (Guitar Pro, MusicXML) and produces one flat
binary blob per song. The guitar stores the blob as-is and never sees the
original tab. Everything is little-endian.

```
song blob = header (32 bytes) + event_count × note event (8 bytes)
```

A 1,000-note song is 8,032 bytes.

## Header (32 bytes)

| Offset | Size | Field | Meaning |
| --- | --- | --- | --- |
| 0 | 4 | `magic` | ASCII `LGS1` (`4C 47 53 31`) |
| 4 | 1 | `format_version` | `1` |
| 5 | 1 | `header_size` | `32`. Events start at this offset, so later versions can grow the header |
| 6 | 2 | `song_id` | u16 chosen by the app, unique per song on one guitar. `0` is reserved for "no song" |
| 8 | 2 | `event_count` | u16, number of note events (1 to 65535) |
| 10 | 2 | `bpm_x100` | u16, nominal tempo × 100 (120 bpm = 12000). For display and the default count-in only; timing never depends on it |
| 12 | 4 | `duration_ms` | u32, song length in song time. At least the end of the last note |
| 16 | 6 | `tuning` | u8 × 6, MIDI note of each open string, string 1 first. Standard tuning is `64 59 55 50 45 40` |
| 22 | 1 | `capo` | u8, capo fret, 0 for none. Informational (see below) |
| 23 | 1 | reserved | `0` |
| 24 | 4 | `flags` | u32, reserved, `0` |
| 28 | 4 | `events_crc32` | CRC-32 (IEEE 802.3, the zlib `crc32`) over the event bytes only |

## Note event (8 bytes)

| Offset | Size | Field | Meaning |
| --- | --- | --- | --- |
| 0 | 4 | `start_ms` | u32, note start in song time |
| 4 | 2 | `duration_ms` | u16, note length in song time (max 65.5 s) |
| 6 | 1 | `pos` | `(string - 1) << 5 \| fret`. String 1 to 6 in the top 3 bits (stored 0 to 5), fret 0 to 24 in the low 5 bits |
| 7 | 1 | `flags` | Technique bits, below |

### Flags

| Bit | Name | Meaning |
| --- | --- | --- |
| 0 | `TREMOLO` | Tremolo picking for the note's duration |
| 1 | `BEND` | The note is bent. Bend amount is not encoded in v1 |
| 2 | `SLIDE` | Slide from this note into the next note on the same string |
| 3 | `LEGATO` | Hammer-on or pull-off: this note is sounded without a new pick stroke |
| 4 | `PALM_MUTE` | Palm muted |
| 5 | `HARMONIC` | Natural harmonic at this fret |
| 6 | `TIE` | Continues the previous note on the same string. No new pick, not scored on its own |
| 7 | `CHORD` | Shares its `start_ms` with at least one other event |

## Rules

1. **Order.** Events are sorted by `start_ms`, then by string number (1 first).
   The guitar may reject a song that is out of order.
2. **Time base.** `start_ms` and `duration_ms` are song time at 100% tempo.
   The app bakes tempo changes and repeats into the times, so the guitar has
   no tempo map. The tempo command scales the guitar's clock; the song is
   never re-sent.
3. **Chords.** A chord is several events with the same `start_ms`, one per
   string, each with `CHORD` set. At most one event per string per `start_ms`.
4. **Expected pitch.** For note checking the expected MIDI note is
   `tuning[string - 1] + fret`. This is why `fret` is always counted from the
   nut: the app adds the capo offset when it converts a tab, and an "open"
   string under a capo at fret 2 is sent as fret 2. The `capo` header field is
   only there so the app can show the song as written.
5. **Fret range.** Fret 0 to 24 is encodable. The guitar rejects a song whose
   highest fret exceeds its own fret count (see `num_frets` in the BLE info
   characteristic).
6. **Bars stay in the app.** The guitar only knows milliseconds. The app
   converts bar numbers to song time for seek and loop.
7. **Validation on the guitar.** Check `magic`, `format_version`,
   `header_size`, total size `== header_size + 8 × event_count`,
   `events_crc32`, string 0 to 5 and fret range. Reject anything else with
   `BAD_FORMAT` or `CRC_MISMATCH`.

8. **Ties.** An encoder may merge tied notes into one longer event instead
   of using `TIE`. The guitar accepts both.

## Known limits of v1 (to revisit at M5, techniques)

- Bend amount, slide direction for slides in from nowhere, vibrato and
  artificial harmonics are not encoded. If M5 needs them, bump
  `format_version` and either widen the event or add a side table.
- Whether a chord is scored as one event or per note is a scoring decision,
  not a format one. The format keeps one event per string either way.

## Example

[examples/sample-song.json](examples/sample-song.json) is a short scale and a
chord in readable form, and
[examples/sample-song.lgs](examples/sample-song.lgs) is the same song as the
binary blob. Regenerate or inspect with:

```
python3 tools/lgs.py encode docs/spec/examples/sample-song.json docs/spec/examples/sample-song.lgs
python3 tools/lgs.py dump docs/spec/examples/sample-song.lgs
```

The first event of the sample (string 5, fret 3, start 0 ms, 500 ms long, no
flags) is the bytes `00 00 00 00 F4 01 83 00`.
