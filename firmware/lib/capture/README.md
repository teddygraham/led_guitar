# Capture (M1 bench tool)

Sends two channels of ADC audio to the computer over USB serial, so plucks can
be saved as WAV files for the note checker's recorded-audio tests. Used by
`firmware/src/main.cpp` and driven by `tools/m1_rig/record.py`.

Portable C++11 with no Arduino or ESP-IDF headers. The same code runs in
`firmware/test/host/capture_sim.cpp`, which is how the protocol and the host
tool are tested without a board (`make -C firmware/test/host capture`).

**Tested only against that simulator. The ESP32-S3 build has not been compiled
or run yet.**

## What it does

- The audio task pushes 16-bit frames into a FIFO made of separately allocated
  chunks (PSRAM on the N16R8 board, about 43 s at 48 kHz).
- A recording can start at once, or wait for a level trigger on either channel
  and keep some audio from before it (pre-roll). The trigger and the level
  meter look at the signal with its DC removed. Stored samples are untouched.
- The control loop drains the FIFO to the serial port. If the link is slower
  than the audio and the FIFO fills, the recording stops and the host is told.
  It is never silently cut.

## Serial protocol, version 1

Text commands, one per line, ending in `\n`. Audio is 16-bit signed
little-endian, interleaved, channel 0 first.

| Host sends | Board answers |
| --- | --- |
| `INFO` | `LGCAP 1 rate=48000 channels=2 bits=16 buffer_frames=N board=esp32s3` |
| `REC <frames> <pre_frames> <trigger>` | `OK`, then data blocks, then a status line |
| `LEVEL` | `OK`, then about ten times a second `LVL <peak0> <rms0> <peak1> <rms1>` until `STOP` |
| `STOP` | Ends a level stream (`OK`) or aborts a recording (terminator block, then `ERR stopped`) |

`trigger` is a sample level from 1 to 32767; 0 records at once and ignores
`pre_frames`. Nothing is sent while the board waits for the trigger.

A data block is the bytes `A5 5A`, a 16-bit little-endian frame count `n`, then
`n` frames. A block with `n = 0` ends the data. The status line after it is one
of:

- `END frames=<n> crc=<hex>`: complete. The CRC is CRC-32 (as `zlib.crc32`)
  over all sample bytes.
- `ERR overflow frames=<n> crc=<hex>`: the FIFO filled; only `n` frames came.
- `ERR stopped`: aborted by `STOP`.

Other errors: `ERR busy`, `ERR bad arguments`, `ERR unknown command`.
