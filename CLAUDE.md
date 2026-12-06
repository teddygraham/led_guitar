# LED guitar: project rules

LED fretboard guitar proof of concept. ESP32-S3 in the guitar (no Pi), hex
pickup for per-string note confirmation, companion app that parses tabs and
uploads whole songs over BLE. The guitar caches songs and keeps its own
timing; the app sends only transport commands.

## Source of truth

- Build plan and milestones (M0 to M7): https://claude.ai/artifact/BDWxQV11Q5JEx6rvvhwxpc
- Concept and architecture: https://claude.ai/artifact/7U7wYDgAuvLDMXQXf2PtXc
- `docs/spec/` for the song format, BLE protocol, colors and pin map.

If work conflicts with the plan or the spec, say so and update the plan or
spec in the same change. Do not drift.

## Rules

- **Spec first.** Firmware, app and simulator implement `docs/spec/`. A
  protocol or format change edits the spec and both sides in one commit.
- **Light process until M1 passes.** No CI, no generated protocol code, no
  schema in `protocol/` yet. Short specs and recorded-audio tests.
- **Bench before spend.** Nothing is fabricated, ordered or cut until it is
  proven on the bench. Call out any step that costs money or is hard to undo
  and ask Eric first.
- **Mark guesses.** Unmeasured numbers are written as *(guess)*. Check part
  specs against datasheets before relying on them, and say what was checked.
- **Eric reviews** PCB layouts and CAD models himself before anything is
  ordered.
- **Buy standard parts.** Do not design what can be bought.
- **Ask Eric** before pushing to `main`, merging, or changing repo settings.
- One thread per milestone task, ending in a pull request.

## Conventions

- Little-endian on the wire. String 1 is high E, string 6 is low E; stored
  zero-based. Fret 0 is the open string, counted from the nut.
- Times in milliseconds. Song time is time at 100% tempo.

## Layout and commands

Each folder has its own `CLAUDE.md` with build and test commands.

| Folder | What | Notes |
| --- | --- | --- |
| `docs/spec/` | Spec | Markdown only |
| `protocol/` | Schema, after M1 | Empty for now |
| `firmware/` | ESP32-S3 firmware | PlatformIO; host tests need only g++ and make |
| `app/` | Companion app and simulator | See `app/CLAUDE.md` |
| `hardware/pcb/` | KiCad | Nothing ordered without Eric's review |
| `hardware/cad/` | CAD | Nothing cut or printed for the guitar without Eric's review |
| `tools/` | Scripts | Python 3, standard library where possible |
| `samples/` | Recorded audio | Test fixtures; do not edit recordings |

Check the song format reference tool still round-trips the sample:

```
python3 tools/lgs.py dump docs/spec/examples/sample-song.lgs
```
