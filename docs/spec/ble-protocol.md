# BLE protocol

`PROTOCOL_VERSION = 1` (draft)

The guitar is a BLE peripheral with one custom GATT service. The app uploads a
whole song once ([note-events.md](note-events.md)), the guitar caches it in
flash and keeps its own clock, and after that the app sends only small
transport commands. Everything is little-endian.

## Service and characteristics

Base UUID `92b0xxxx-9e03-43da-a984-32d09c1ad4bf` (randomly generated for this
project).

| Name | UUID | Properties | Use |
| --- | --- | --- | --- |
| Service | `92b00001-9e03-43da-a984-32d09c1ad4bf` | | Advertised in the advertising packet |
| `control` | `92b00002-9e03-43da-a984-32d09c1ad4bf` | write (with response) | Commands, app to guitar |
| `song_data` | `92b00003-9e03-43da-a984-32d09c1ad4bf` | write without response | Song upload chunks |
| `events` | `92b00004-9e03-43da-a984-32d09c1ad4bf` | notify | Acks, status, note results, guitar to app |
| `info` | `92b00005-9e03-43da-a984-32d09c1ad4bf` | read | Versions and limits |

- Advertised name: `LED Guitar`.
- One connected central at a time.
- No pairing or encryption for the POC. Revisit before anyone else uses it.
- Every `events` notification is at most 20 bytes, so it fits the default
  ATT MTU of 23. The guitar should still request a larger MTU (247) to speed
  up uploads.

## `info` (read)

| Offset | Size | Field | Meaning |
| --- | --- | --- | --- |
| 0 | 1 | `protocol_version` | `1` |
| 1 | 3 | `fw_version` | major, minor, patch |
| 4 | 1 | `num_strings` | `6` |
| 5 | 1 | `num_frets` | Highest fret with an LED, 21 or 22 (not decided yet) |
| 6 | 2 | `max_chunk` | u16, largest data payload the guitar accepts in one `song_data` write on this connection (negotiated MTU − 3 − 4) |
| 8 | 4 | `max_song_bytes` | u32, largest song blob accepted |
| 12 | 4 | `free_bytes` | u32, free song storage |

The app reads `info` after connecting, and again after an upload if it wants
the new `free_bytes`. `max_chunk` exists because Web Bluetooth does not expose
the MTU to the app. *(Guess: this works as described; confirm on the bench.)*

## `control` (write): commands

A command is one opcode byte followed by its parameters. The guitar answers
every command with an `ACK` notification on `events`.

| Opcode | Name | Parameters | Effect |
| --- | --- | --- | --- |
| `0x01` | `UPLOAD_BEGIN` | `total_size` u32 | Start an upload of a song blob of this size. Stops playback |
| `0x02` | `UPLOAD_END` | | Validate the blob and commit it to flash |
| `0x03` | `UPLOAD_ABORT` | | Drop a partial upload |
| `0x04` | `LIST_SONGS` | | Guitar sends one `SONG_ENTRY` per cached song, then the `ACK` |
| `0x05` | `DELETE_SONG` | `song_id` u16 | Remove a cached song |
| `0x10` | `LOAD` | `song_id` u16 | Make a cached song current. Position 0, paused, loop off, loop count 0 |
| `0x11` | `PLAY` | | Start or resume the song clock (after the count-in, if set) |
| `0x12` | `PAUSE` | | Freeze the song clock |
| `0x13` | `SEEK` | `position_ms` u32 | Jump to a song time. Keeps play or pause state |
| `0x14` | `SET_TEMPO` | `percent` u8, 25 to 150 | Scale the song clock. Takes effect at once, no jump in position |
| `0x15` | `SET_LOOP` | `enabled` u8 (0 or 1), `start_ms` u32, `end_ms` u32 | Loop a section. Resets loop count to 0 |
| `0x16` | `SET_MODE` | `mode` u8 | `0` follow, `1` wait, `2` listen |
| `0x17` | `SET_COUNT_IN` | `beats` u8, `beat_ms` u16 | Count-in before each `PLAY`. `beats = 0` turns it off |
| `0x20` | `SET_BRIGHTNESS` | `level` u8 | 0 to 255, scaled under the firmware's brightness cap |
| `0x21` | `SET_PALETTE` | `palette_id` u8 | See [colors.md](colors.md) |
| `0x30` | `GET_STATUS` | | Guitar sends a `STATUS` now |

Defaults after power-up: no song loaded, tempo 100, loop off, mode follow,
count-in off, palette 0. Tempo, mode, count-in, brightness and palette persist
across `LOAD`.

### Transport behaviour

- **Song clock.** `position_ms` is song time. While playing it advances by
  `elapsed_real_ms × percent / 100`.
- **Loop.** With the loop on, when the position reaches `end_ms` it jumps to
  `start_ms` and `loop_count` goes up by one. `start_ms < end_ms` is required.
- **End of song.** At `duration_ms` (loop off) the guitar pauses and sends a
  `STATUS` with state `PAUSED` and `position_ms == duration_ms`.
  `PLAY` at the end of the song is acked `OK` and the guitar stays paused;
  the app seeks first.
- **Current song removed.** If `UPLOAD_END` replaces the current song or
  `DELETE_SONG` deletes it, the guitar unloads it (state `no song`,
  `song_id` 0). The app sends `LOAD` again.
- **Scoring in follow mode.** Each scored event ends with exactly one final
  `NOTE_RESULT`, hit or miss. A wrong fret on the right string inside the
  window is reported as `wrong note` but does not close the event: the player
  can still hit it before the window ends, otherwise a miss follows. The app
  decides how to score an event that had a wrong note first. *(Guess: chosen
  because wrong-note detection will be less reliable than confirming the
  expected note. Revisit after M1 measurements.)*
- **Modes.** *Follow*: the clock runs and notes are scored as they pass.
  *Wait*: the clock stops at each note's `start_ms` until the note (or every
  note of the chord) is confirmed; state shows `WAITING`. *Listen*: lights
  only, no scoring, no results.
- **Count-in.** `beat_ms` is real time; the app works it out from the tempo it
  wants. During the count-in the next note blinks once per beat and the state
  is `COUNT_IN`.
- The app converts bars to milliseconds for `SEEK` and `SET_LOOP`.

## `song_data` (write without response): upload

Each write is:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 4 | `offset` u32, byte offset of this chunk in the song blob |
| 4 | 1 to `max_chunk` | data |

Flow:

1. App writes `UPLOAD_BEGIN(total_size)`. Guitar acks `OK`, or `NO_SPACE`,
   `BAD_PARAM` (size too small or over `max_song_bytes`).
2. App writes chunks in order, starting at offset 0, each one starting where
   the last ended.
3. Guitar sends `UPLOAD_PROGRESS(bytes_received)` at least every 4 KB
   *(guess)* and after the final byte. The app should not run more than
   8 KB *(guess)* ahead of the last progress it saw.
4. If a chunk's `offset` is not the next expected byte, the guitar drops it
   and sends `UPLOAD_PROGRESS` with status `BAD_OFFSET` and the offset it
   expects. The app resumes from there.
5. App writes `UPLOAD_END`. Guitar validates (rules in
   [note-events.md](note-events.md)), stores the song under the `song_id` in
   its header, and acks `OK`, `CRC_MISMATCH`, `BAD_FORMAT`, or `BAD_STATE`
   (bytes missing). A song with the same `song_id` is replaced only on
   success.
6. A disconnect or `UPLOAD_ABORT` drops the partial upload.

An upload does not load the song. Send `LOAD` afterwards.

## `events` (notify): guitar to app

The first byte is the message type.

### `0x01 STATUS` (19 bytes)

| Offset | Size | Field | Meaning |
| --- | --- | --- | --- |
| 0 | 1 | type | `0x01` |
| 1 | 1 | `state` | `0` no song, `1` paused, `2` count-in, `3` playing, `4` waiting, `5` uploading |
| 2 | 1 | `mode` | `0` follow, `1` wait, `2` listen |
| 3 | 1 | `tempo_percent` | 25 to 150 |
| 4 | 1 | `flags` | bit 0: loop on |
| 5 | 2 | `song_id` | u16, `0` if none |
| 7 | 2 | `loop_count` | u16, completed passes of the current loop |
| 9 | 4 | `position_ms` | u32, song time |
| 13 | 2 | `next_event` | u16, index of the next event to be played |
| 15 | 4 | `device_ms` | u32, guitar uptime in ms when `position_ms` was sampled |

Sent on every state change (including each loop wrap), in reply to
`GET_STATUS`, and at about 10 Hz while playing, waiting or counting in.
`device_ms` lets the app measure clock drift without BLE jitter getting in the
way: compare how `position_ms` and `device_ms` move against the app's own
clock over a long window.

### `0x02 NOTE_RESULT` (1 + 6 × n bytes, n = 1 to 3)

One record per scored event. The guitar may pack up to three records into one
notification.

| Offset | Size | Field | Meaning |
| --- | --- | --- | --- |
| 0 | 2 | `event_index` | u16, index into the song's event list |
| 2 | 1 | `result` | `0` hit, `1` miss (window passed), `2` wrong note |
| 3 | 1 | `played_fret` | For a wrong note, the fret detected on that string; `0xFF` if unknown or not relevant |
| 4 | 2 | `offset_ms` | i16, real milliseconds, played minus expected. Negative is early. `0` for a miss |

In both follow and wait mode, `wrong note` records may come before an event's
final hit or miss, more than once.

### `0x03 ACK`

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | type `0x03` |
| 1 | 1 | `opcode` being answered |
| 2 | 1 | `status` |

### `0x04 UPLOAD_PROGRESS` (6 bytes)

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | type `0x04` |
| 1 | 1 | `status` (`OK` or `BAD_OFFSET`) |
| 2 | 4 | `bytes_received` u32, which is also the next expected offset |

### `0x05 SONG_ENTRY` (11 bytes)

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | type `0x05` |
| 1 | 2 | `song_id` u16 |
| 3 | 4 | `size` u32, blob size in bytes |
| 7 | 4 | `events_crc32` u32, from the song header, so the app can tell if its copy matches |

### Status codes

| Code | Name | Meaning |
| --- | --- | --- |
| `0x00` | `OK` | |
| `0x01` | `UNKNOWN_OPCODE` | |
| `0x02` | `BAD_PARAM` | Wrong length or value out of range |
| `0x03` | `BAD_STATE` | Not valid now, for example `PLAY` with no song loaded |
| `0x04` | `NOT_FOUND` | No cached song with that id |
| `0x05` | `NO_SPACE` | Not enough song storage |
| `0x06` | `CRC_MISMATCH` | |
| `0x07` | `BAD_FORMAT` | Song blob failed validation |
| `0x08` | `BAD_OFFSET` | Upload chunk out of order |

## Not in v1

- Battery level, firmware update over BLE, and bonding.
- A way to read a song back from the guitar.
- Any streaming of notes. Songs are always uploaded whole.
