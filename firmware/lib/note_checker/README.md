# Note checker

Confirms that the expected note was played on the expected string, and rejects
bleed from the neighbouring strings. This is the M1 core from the build plan.

It verifies a note it has been told to expect. It does not detect arbitrary
pitches. That keeps the window short: about 2.5 periods of the expected note.

## Use

```cpp
#include "note_checker.h"

static notecheck::NoteChecker checker;   // ~70 kB, keep it static

notecheck::Config cfg;                   // channel 0 = high E ... 5 = low E
checker.init(cfg);

checker.expect(5, 0);                    // open low E on channel 5
// audio task, for every I2S block (interleaved float, -1..1):
checker.process(frames, num_frames);
if (checker.result().verdict == notecheck::Verdict::Hit) { /* green LED */ }
```

`expect()` returns false if the note cannot be checked with the compiled
buffer sizes. `result().last_reject` says why the latest attempt was not
confirmed (no onset, bleed, wrong pitch, and so on), which is what to log on
the bench.

## How it decides

Once per hop (64 samples), on the expected string's channel:

1. **Onset.** The hop RMS must jump above a held envelope of the channel.
2. **Bleed.** Over a window starting at the onset, each neighbouring channel
   is fitted to this channel by least squares and subtracted, with the gain
   clamped to `xtalk_max_gain`. Bleed is explained by a small gain and
   vanishes. A note really played here needs an impossible gain, so it stays.
   At least `min_own_fraction` of the RMS must survive, and the remainder must
   be louder than the channel was before the onset.
3. **Pitch.** The remainder is low-passed and a normalised autocorrelation
   (NSDF) is searched within ±100 cents of the expected period. The peak must
   lie inside that range, within ±40 cents of the expected note, with
   clarity of at least 0.8.
4. **Octave guard.** If the signal is about as periodic at 1/2 or 1/3 of the
   expected period, it is an octave or twelfth too high and is rejected.

If a window fails, the checker slides forward and tries again each hop until
`evaluate_timeout_ms`, then waits for the next onset.

## What is not proven yet

- **Every threshold in `Config` is a guess**, tuned only on synthesized
  signals. `xtalk_max_gain` in particular must be measured on the real pickup.
- **Re-picking a note that is still ringing** on the same string is often
  missed, because the onset detector needs the level to double. The host tests
  report this case separately. Fix it against real recordings, where the pick
  briefly damps the string.
- **One expected note at a time.** Chords, bends, hammer-ons, slides and
  tremolo are milestone M5.
- **A soft pluck under a loud neighbour** can be missed when the neighbour's
  bleed is as loud as the pluck.
- **Not yet run on the ESP32-S3.** CPU cost is unmeasured. Worst case is about
  70 lags times 900 samples per hop on low E while a rejected onset is being
  retried. If that is too slow, evaluate every second hop or decimate the low
  strings.
- No I2S capture or board code here. `lib/` stays free of Arduino and ESP-IDF
  headers.

## Rules for changes

- No heap, no blocking calls, no doubles (`-Wdouble-promotion` is an error in
  the host build).
- Run `make -C firmware/test/host` before committing.
