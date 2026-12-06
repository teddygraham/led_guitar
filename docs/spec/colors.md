# Color scheme and feedback

Color says the state and motion says the technique. Every state also has a
motion or brightness cue so it reads without relying on red versus green.

All RGB values, brightness levels and times here are **starting points
(guess)**. M2 (LED visibility) sets the real numbers; update this file then.

## States

| Event | Color | Motion | Where |
| --- | --- | --- | --- |
| Next note to play | `NEXT` | Steady, full brightness | Target string and fret |
| Upcoming notes | `UPCOMING` | Dimmer the further away in time | Their positions |
| Correct note | `HIT` | 150 ms flash, then off | Target |
| Wrong note | `WRONG` | Quick double blink (2 × 80 ms on, 80 ms gap) | The fret actually played, while the target stays `NEXT` |
| Missed (window passed) | `WRONG` | Fade out over 400 ms | Target |
| Count-in | `NEXT` | One blink per beat | First target |

## Techniques (note flags)

The technique changes motion, not color. The LED keeps the color of its state.

| Flag | Motion | Where |
| --- | --- | --- |
| `TREMOLO` | Pulses for the note's duration, about 8 Hz | Target |
| `BEND` | Glides toward the fret above | Target and the fret above |
| `SLIDE` | Moving trail between the two frets | Path along the string |
| `LEGATO` | Linked pair, the second LED blinks on the beat | Both frets |
| `HARMONIC` | Shown in `HARMONIC` color, steady | Target |
| `PALM_MUTE` | Dimmed to 40% of the state's brightness | Target |
| `TIE` | Previous note's LED stays lit, no new cue | Target |
| `CHORD` | No change; all members light together | Each target |

Technique rendering is not needed before M5. Until then firmware may show
every note as a plain note.

## Palettes

Chosen with `SET_PALETTE`. RGB is 8 bits per channel before brightness
scaling.

| Role | Palette 0 (default) | Palette 1 (red-green safe) |
| --- | --- | --- |
| `NEXT` | Blue `(0, 60, 255)` | White `(200, 200, 200)` |
| `UPCOMING` | Yellow `(255, 180, 0)` | Yellow `(255, 180, 0)` |
| `HIT` | Green `(0, 255, 40)` | Blue `(0, 60, 255)` |
| `WRONG` | Red `(255, 0, 0)` | Orange `(255, 90, 0)` |
| `HARMONIC` | White `(200, 200, 200)` | Violet `(160, 0, 255)` |

Palette 1 follows the concept doc (blue for correct, orange for wrong). Its
`NEXT` and `HARMONIC` colors are my own picks to keep the roles distinct
*(guess)*.

## Timing *(all guess)*

| Parameter | Value | Notes |
| --- | --- | --- |
| Look-ahead for `UPCOMING` | 1500 ms of real time | Brightness ramps from 10% at the far edge to 60% just before the note becomes `NEXT` |
| Hit window, follow mode | ±120 ms real time around the note start | Depends on who the guitar is for; still an open question |
| Frame rate | 60 Hz | |

`NEXT` is the earliest unplayed event; for a chord, every member is `NEXT`.

## Brightness and power safety

- Firmware has a hard global brightness cap, **40% (guess)**, that no command
  can exceed. `SET_BRIGHTNESS` scales from 0 to that cap.
- Firmware also limits how many LEDs are lit at once or the estimated total
  current, so a bug cannot pull the full chain to white (roughly 7 A for 138
  LEDs at 50 mA each, both figures guesses from the concept doc).
- At startup the LEDs stay off until the firmware has set the cap.
