# tools/

Scripts that run on a computer, not on the guitar.

- `lgs.py`: reference encoder/decoder for the song blob
  (`docs/spec/note-events.md`). Standard library only.
  - `python3 tools/lgs.py encode song.json song.lgs`
  - `python3 tools/lgs.py dump song.lgs`
- `m1_rig/record.py`: bench recorder for milestone M1. Talks to the capture
  firmware over USB serial, saves plucks into `samples/m1/` with a manifest,
  and runs the note checker on them. Needs `pyserial` for a real board
  (`m1_rig/requirements.txt`). Procedure: `docs/m1-bench.md`.
  - `python3 tools/m1_rig/record.py selftest` tests it against a simulated
    board (also `make -C firmware/test/host capture`).
- Planned: hardware-in-the-loop runner (flash, play a test song, read results
  over USB serial).

## Rules

- Python 3, standard library where possible. If a tool needs packages, give
  it its own `requirements.txt`.
- `lgs.py` must match the spec byte for byte. Change the spec in the same
  commit.
