# M1 bench procedure: two DIY coils to a pass or fail

From bare wire to the M1 checks: wind two coils, meter them, build the preamp,
record plucks on a real guitar, and replay them through the note checker.

Nothing here has been run on hardware yet. Numbers marked *(guess)* are
starting points, and this file should be corrected as the bench says
otherwise.

The test guitar is Eric's Fender American Ultra Telecaster. Nothing is stuck
to it, cut or wired into it. The holder rests on felt.

## What M1 has to show

From the build plan, on recordings of two neighbouring strings:

| Target *(the plan's own guesses)* | How it is checked |
| --- | --- |
| At least 95 % of correctly played notes confirmed | `record.py check`, asserted |
| Under 5 % false hits from the neighbouring string | `record.py check`, asserted |
| Confirmation within 40 ms on low E, 15 ms on high E | `record.py check` prints the 95th percentile; signal time only |

## 1. Print

Parts and print notes are in `hardware/cad/m1_coils/README.md`.

1. Print two `bobbin_body`, three or four `bobbin_top_flange` and one
   `winding_arbor`. Fine layers (0.12 to 0.16 mm) help the thin core.
2. Check that a magnet slides into the bore with light pressure. Adjust
   `BORE_CLEARANCE` and reprint if not. Take the magnet out again.
3. Glue a top flange onto each core with a small drop of thin CA. Keep glue
   out of the bore and off the inside faces of the flanges.
4. Hold off on the `coil_holder` until step 5.

## 2. Wind

Target: **1300 turns of 43 AWG on each coil, both wound in the same
direction.** Expect roughly 180 Ω *(estimate)*.

1. Fix the arbor to the winder. Put a 1/8 in drill bit shank through the
   arbor and the bobbin as a centre pin, with the bobbin's tab in the arbor's
   recess. A wrap of tape over the tab keeps it seated.
2. Lay the first 10 cm of wire in the start slot of the bottom flange, lead it
   out past the tab and tape it to the arbor. This is the start lead.
3. Zero the counter. Wind slowly with very light tension, guiding the wire
   back and forth across the 3.5 mm between the flanges so it builds evenly.
   43 AWG snaps easily; if it breaks, start again rather than splicing.
4. Stop at 1300. The winding should stay about half a millimetre inside the
   flange edge. If it reaches the edge early, stop and note the count.
5. Hold the last turn with a small piece of tape or a touch of CA, and leave
   10 cm of finish lead.
6. Thread a 26 AWG hookup wire through each tab hole and bend it back so the
   hole grips it. Clean 5 mm of enamel off each coil lead (fine sandpaper, or
   a hot iron if the wire is the solderable kind), wrap it around the hookup
   wire and solder. Start lead on one wire, finish lead on the other. Mark the
   start wire. A dab of glue over each joint stops the fine wire flexing.
7. Twist each coil's two hookup wires together along their length, 30 to
   50 cm long. Twisting matters: untwisted leads pick up hum.

## 3. Meter check

With a multimeter across each coil's two hookup wires:

| Reading | Meaning |
| --- | --- |
| About 150 to 220 Ω *(guess at the range)* | Good. Write both values down |
| Open circuit | Broken wire or a bad joint. Check the joints first |
| Far below the other coil | Shorted turns. Rewind |

The two coils should be within about 10 % of each other *(guess)*.

## 4. Magnets

1. Before pulling two magnets off the stack, mark the same end of each with a
   marker, so both go in the same way up.
2. Push one magnet into each bobbin from the top, marked end up. Do not glue
   it yet: how far down it sits is set by the holder in step 5.
3. Keep loose magnets away from the guitar. They are small but will jump onto
   pickup pole pieces and bridge parts. Glued into the coils they are easy to
   control.

## 5. Measure the guitar and print the holder

Decide where the coils sit. The plan is between the bridge pickup and the
saddles. On a Telecaster the pickup is slanted, so there is the most room
there under the low E and A strings and the least under the high E and B. If
the holder does not fit there, the other spot is on the neck side of the
bridge pickup.

At the chosen spot measure:

- **String spacing:** centre of string 1 to centre of string 6, divided by 5.
- **String gap:** from the surface up to the underside of the strings. The
  largest drill bit shank that slides under the string is a good gauge.
- **Room along the strings:** the holder is 13.1 mm long in that direction.

Put the first two numbers into `STRING_SPACING` and `STRING_GAP` at the top of
`hardware/cad/m1_coils/m1_coils.py`, run it, read the fit report, and have
Eric look over the model before printing `coil_holder.stl`. Stick felt to the
underside of the print. Press the coils into their pockets with the tabs
pointing outwards. With the holder on a flat table, push each magnet down
until it stops (on the holder's floor, or on the felt if the fit report says
it passes through the floor), then fix it with a drop of CA at the top of the
bore.

## 6. Build the preamp

Follow `hardware/preamp/README.md`: breadboard, the four checks with the
meter before the chip goes in, then the PCM1808 board and the ESP32-S3.
Start with the 22k resistors (gain 23).

Coil A (holes a12 and i20) is the higher-pitched string of the pair and
becomes audio channel 0.

## 7. Flash and talk to the board

```
cd firmware
pio run -e m1-capture -t upload        # board plugged in by its "USB" port
pip install -r ../tools/m1_rig/requirements.txt
python3 ../tools/m1_rig/record.py --port /dev/cu.usbmodemXXXX info
```

If the upload cannot find the board, hold BOOT, tap RESET, release BOOT, and
try again. If only the port marked UART or COM works on these clone boards,
use `-e m1-capture-uart` instead; the port then looks like
`/dev/cu.usbserial-XXXX` or `/dev/cu.wchusbserialXXXX`.

`info` should report 48000 Hz, 2 channels and a buffer of about 43 s. The
firmware has not been compiled yet, so expect to fix small things here.

## 8. Tap test and gain

```
python3 tools/m1_rig/record.py --port PORT level
```

1. With the coils on the desk, tap the top of coil A's magnet with a
   screwdriver tip. The `ch0` bar should jump. If `ch1` jumps instead, add
   `--swap` to every command from here on.
2. Put the holder on the guitar under the two strings. Check that neither
   string touches a magnet when fretted at the highest fret and plucked hard.
3. Pluck each string hard. Peaks should land between about −12 and −3 dBFS.
   Mostly under −20: fit the 47k resistors (gain 48). Hitting 0: go down to
   gain 16 (22k and 47k in parallel) or raise the string gap.
4. With the strings muted, read the idle level. That is the noise and hum
   floor. Note it, and note what makes it worse (laptop charger, lamp, the
   way the leads lie).

## 9. Bleed, unshielded first

```
python3 tools/m1_rig/record.py --port PORT bleed
```

Pluck one string at a time with the other muted, several times each, at a few
frets. The tool prints how much of each pluck appears on the other coil.

- The note checker currently assumes a bleed gain of at most 0.35 (about
  −9 dB), which is a guess. Write down the worst value measured.
- Only if bleed is close to or above that: try a strip of mu-metal foil
  standing between the two coils, measure again, and note the difference.
  Mu-metal is optional and may also change the signal level, so compare both.

## 10. Record the session and run the checks

```
python3 tools/m1_rig/record.py --port PORT session --strings 5,6 --gain 23
python3 tools/m1_rig/record.py check
```

- `--strings` names the two strings under the coils, higher-pitched first:
  `1,2` for high E and B (the default), `5,6` for A and low E.
- The tool waits for each pluck, so no keys are needed while playing. Mute
  the other string with a finger. It asks for a retake if a pluck clipped,
  was too quiet, came from the wrong string, or was not the expected fret.
- The default plan is 8 frets × 3 takes × 2 strings = 48 plucks. Stop with
  Ctrl-C at any time; running it again carries on.
- Files go to `samples/m1/`: one WAV per pluck, `manifest.csv`, `takes.csv`
  (level and bleed per take) and a short `README.md`. Recordings are never
  overwritten or edited.
- Every pluck is also used as a bleed case: the manifest says the muted
  neighbour must not confirm a note of the same pitch.
- `check` prints the bleed summary and replays everything through the note
  checker with the 95 % and 5 % targets.

A fail is useful. The checker's thresholds are all guesses tuned on
synthesized audio, and these recordings are what they get re-tuned against.
Commit `samples/m1/` on a branch either way.

## Not covered yet

- A neighbour that is still ringing while the expected note is played, and
  re-picking a ringing note. Both need a recording mode with two plucks per
  take.
- Latency on the device itself. The check measures signal time only.
