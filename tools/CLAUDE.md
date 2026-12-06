# tools/

Scripts that run on a computer, not on the guitar.

- `lgs.py`: reference encoder/decoder for the song blob
  (`docs/spec/note-events.md`). Standard library only.
  - `python3 tools/lgs.py encode song.json song.lgs`
  - `python3 tools/lgs.py dump song.lgs`
- Planned: sample recorder (bench audio into `samples/`), hardware-in-the-loop
  runner (flash, play a test song, read results over USB serial).

## Rules

- Python 3, standard library where possible. If a tool needs packages, give
  it its own `requirements.txt`.
- `lgs.py` must match the spec byte for byte. Change the spec in the same
  commit.
