# samples/

Recorded string audio used by tests, so most DSP work needs no guitar in
hand. Empty until the M1 bench rig exists.

## Layout

One folder per recording session, for example `samples/m1/`:

- Multi-channel 16-bit WAV files, one audio channel per pickup channel, in
  the channel order from `docs/spec/pin-map.md` (lower channel number is the
  higher-pitched string).
- `manifest.csv` with columns
  `wav, expect_channel, expect_fret, should_confirm, pluck_ms`.
- A short `README.md`: date, pickup, preamp gain, which strings, sample rate,
  and anything odd about the setup.

## Rules

- Recordings are test fixtures. Never edit or re-export one; add a new file.
- Keep files short (a few seconds). If the folder grows past about 50 MB,
  stop and ask before adding more *(guess at a sensible limit)*.
