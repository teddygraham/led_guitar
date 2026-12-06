#!/usr/bin/env python3
"""Reference encoder/decoder for the LED guitar song blob (.lgs).

Format: docs/spec/note-events.md. Standard library only.

  lgs.py encode song.json song.lgs
  lgs.py dump song.lgs
"""
import json
import struct
import sys
import zlib

MAGIC = b"LGS1"
FORMAT_VERSION = 1
HEADER = struct.Struct("<4sBBHHHI6sBBII")  # 32 bytes
EVENT = struct.Struct("<IHBB")  # 8 bytes
FLAG_NAMES = ["tremolo", "bend", "slide", "legato", "palm_mute", "harmonic", "tie", "chord"]
STANDARD_TUNING = [64, 59, 55, 50, 45, 40]
MAX_FRET = 24

assert HEADER.size == 32 and EVENT.size == 8


def encode(song):
    notes = sorted(song["notes"], key=lambda n: (n["start_ms"], n["string"]))
    starts = {}
    for n in notes:
        starts.setdefault(n["start_ms"], []).append(n["string"])
    body = bytearray()
    for n in notes:
        string, fret = n["string"], n["fret"]
        if not 1 <= string <= 6 or not 0 <= fret <= MAX_FRET:
            raise ValueError(f"bad position: {n}")
        strings = starts[n["start_ms"]]
        if len(strings) != len(set(strings)):
            raise ValueError(f"two notes on one string at {n['start_ms']} ms")
        flags = 0
        for name in n.get("flags", []):
            flags |= 1 << FLAG_NAMES.index(name)
        if len(strings) > 1:
            flags |= 1 << FLAG_NAMES.index("chord")
        body += EVENT.pack(n["start_ms"], n["duration_ms"], (string - 1) << 5 | fret, flags)
    if not 1 <= len(notes) <= 0xFFFF:
        raise ValueError("event count must be 1..65535")
    end = max(n["start_ms"] + n["duration_ms"] for n in notes)
    header = HEADER.pack(
        MAGIC, FORMAT_VERSION, HEADER.size, song["song_id"], len(notes),
        round(song.get("bpm", 120) * 100), song.get("duration_ms", end),
        bytes(song.get("tuning", STANDARD_TUNING)), song.get("capo", 0), 0, 0,
        zlib.crc32(bytes(body)),
    )
    return header + bytes(body)


def decode(blob):
    if len(blob) < HEADER.size:
        raise ValueError("too short")
    (magic, version, header_size, song_id, count, bpm_x100, duration_ms,
     tuning, capo, _reserved, _flags, crc) = HEADER.unpack_from(blob)
    if magic != MAGIC or version != FORMAT_VERSION or header_size != HEADER.size:
        raise ValueError("bad header")
    body = blob[header_size:]
    if len(body) != count * EVENT.size:
        raise ValueError("size does not match event_count")
    if zlib.crc32(body) != crc:
        raise ValueError("events_crc32 mismatch")
    notes, prev = [], (-1, 0)
    for i in range(count):
        start, dur, pos, flags = EVENT.unpack_from(body, i * EVENT.size)
        string, fret = (pos >> 5) + 1, pos & 0x1F
        if string > 6 or fret > MAX_FRET:
            raise ValueError(f"event {i}: bad position")
        if (start, string) <= prev:
            raise ValueError(f"event {i}: out of order")
        prev = (start, string)
        notes.append({
            "start_ms": start, "duration_ms": dur, "string": string, "fret": fret,
            "flags": [name for b, name in enumerate(FLAG_NAMES) if flags >> b & 1],
        })
    return {"song_id": song_id, "bpm": bpm_x100 / 100, "duration_ms": duration_ms,
            "tuning": list(tuning), "capo": capo, "notes": notes}


def main(argv):
    if len(argv) == 4 and argv[1] == "encode":
        with open(argv[2]) as f:
            blob = encode(json.load(f))
        with open(argv[3], "wb") as f:
            f.write(blob)
        print(f"wrote {argv[3]}: {len(blob)} bytes")
    elif len(argv) == 3 and argv[1] == "dump":
        with open(argv[2], "rb") as f:
            song = decode(f.read())
        notes = song.pop("notes")
        print(json.dumps(song))
        for i, n in enumerate(notes):
            print(f"{i:5d}  {n['start_ms']:8d} ms  +{n['duration_ms']:5d}  "
                  f"string {n['string']} fret {n['fret']:2d}  {' '.join(n['flags'])}")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
