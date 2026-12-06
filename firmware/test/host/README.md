# Host tests

Builds the firmware libraries with the host compiler and replays audio through
them. No PlatformIO or board needed.

```
make -C firmware/test/host                      # build and run
make -C firmware/test/host ARGS=--cases=200     # bigger Monte Carlo run
make -C firmware/test/host wavs                 # write example WAVs to build/
make -C firmware/test/host capture              # capture protocol and recorder tool
```

The `capture` target builds `capture_sim`, a simulated capture board that runs
the real `firmware/lib/capture` code with stdin and stdout as its serial port
and synthesized placeholder audio as its ADC. `tools/m1_rig/record.py selftest`
then records from it, writes a manifest, and replays the result through the
note checker. It needs Python 3 and takes about 20 seconds because the
simulator runs in real time.

## The audio is synthesized placeholder data

No bench recordings exist yet. `synth.cpp` models plucked strings seen by a
hex pickup: modal synthesis with pick and pickup position, faster decay of
high partials, string stiffness, a pick-noise burst, crosstalk into the
neighbouring channel, hum, noise, DC offset and 16-bit quantisation.

Its numbers are guesses, not measurements. Crosstalk is drawn from -30 to
-14 dB with a slightly duller tone than the direct signal. Passing these tests
shows the algorithm is sound. It does not show M1 passes; that needs
recordings from the real pickup.

Known sensitivity of the model (one-off runs, not part of the suite): with
crosstalk raised to between -14 and -8 dB, false hits stayed at 0% but
confirmed notes fell to about 90%. With bleed made mostly low-passed (70%),
false hits rose to about 1.5%.

## What is checked

Two two-string rigs (B + high E, low E + A), frets 0 to 15, random level, pick
position, tuning error up to ±10 cents, noise and crosstalk.

| Plan target (a guess) | How it is measured here |
| --- | --- |
| at least 95% of correct notes confirmed | neighbour silent, ringing another note, or ringing the same pitch |
| under 5% false hits from the neighbour | neighbour plays the same pitch, another note, or is hit while the expected note still rings |
| 40 ms on low E, 15 ms on high E | 95th percentile from the true pluck time to confirmation, over all frets and on the open string |

Also asserted: wrong fret on the right string, an octave up, and noise only
must each stay under 5% false hits. Re-picking a still-ringing note is
reported but not asserted; it is a known gap.

Latency here is signal time only. It leaves out ADC and I2S buffering and the
CPU time of the check itself.

## Replaying real recordings

When `samples/m1/manifest.csv` exists, the same binary replays it and applies
the 95% and 5% targets. Use `ARGS=--recordings=<dir>` for another folder.

```
# open_hz=329.63,246.94
wav,expect_channel,expect_fret,should_confirm,pluck_ms
high_e_open_01.wav,0,0,1,512.0
b_fret5_bleed_01.wav,0,0,0,498.0
```

- WAV files: integer PCM (16, 24 or 32 bit), one channel per pickup coil, in
  spec order (lower channel number is the higher string).
- `# open_hz=` gives each channel's open-string pitch.
- `should_confirm` is 1 when the expected note really was played on the
  expected string, 0 when it was not (bleed, wrong fret).
- `pluck_ms` is the pluck time in the file. The checker is armed 50 ms before.
