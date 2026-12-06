import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  CommandError,
  decodeCommand,
  decodeInfo,
  decodeNotification,
  decodeSongBlob,
  encode,
  encodeAck,
  encodeInfo,
  encodeNoteResults,
  encodeSongBlob,
  encodeSongEntry,
  encodeStatus,
  encodeUploadProgress,
  FormatError,
  type NoteEvent,
} from '../src/protocol/codec';
import { Flag, Mode, Op, Result, State, Status } from '../src/protocol/constants';
import { crc32 } from '../src/protocol/crc32';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

// The spec's sample song, copied from docs/spec/examples/.
const sampleJson = JSON.parse(new TextDecoder().decode(fixture('sample-song.json')));
const sampleBlob = fixture('sample-song.lgs');
const FLAG_BY_NAME: Record<string, number> = { tremolo: Flag.Tremolo, legato: Flag.Legato };

function sampleEvents(): NoteEvent[] {
  const notes = sampleJson.notes as { start_ms: number; duration_ms: number; string: number; fret: number; flags?: string[] }[];
  const events = notes.map((n) => ({
    startMs: n.start_ms,
    durationMs: n.duration_ms,
    string: n.string,
    fret: n.fret,
    flags: (n.flags ?? []).reduce((f, name) => f | FLAG_BY_NAME[name], 0),
  }));
  events.sort((a, b) => a.startMs - b.startMs || a.string - b.string);
  events.forEach((e, i) => {
    if (events[i - 1]?.startMs === e.startMs || events[i + 1]?.startMs === e.startMs) e.flags |= Flag.Chord;
  });
  return events;
}

describe('song blob', () => {
  test('crc32 matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  test('encoder reproduces the spec sample byte for byte', () => {
    const blob = encodeSongBlob({
      songId: sampleJson.song_id,
      bpm: sampleJson.bpm,
      durationMs: 6000,
      tuning: sampleJson.tuning,
      capo: sampleJson.capo,
      events: sampleEvents(),
    });
    expect([...blob]).toEqual([...sampleBlob]);
  });

  test('decoder reads the spec sample', () => {
    const { header, events } = decodeSongBlob(sampleBlob);
    expect(header).toMatchObject({ songId: 1, eventCount: 14, bpm: 120, durationMs: 6000, capo: 0 });
    expect(header.tuning).toEqual([64, 59, 55, 50, 45, 40]);
    expect(events[0]).toEqual({ startMs: 0, durationMs: 500, string: 5, fret: 3, flags: 0 });
    expect([...sampleBlob.subarray(32, 40)]).toEqual([0x00, 0x00, 0x00, 0x00, 0xf4, 0x01, 0x83, 0x00]);
    expect(events).toEqual(sampleEvents());
  });

  test('decoder rejects damaged blobs', () => {
    const flipped = sampleBlob.slice();
    flipped[40] ^= 0xff;
    expect(() => decodeSongBlob(flipped)).toThrowError(expect.objectContaining({ kind: 'crc' }));
    const badMagic = sampleBlob.slice();
    badMagic[0] = 0;
    expect(() => decodeSongBlob(badMagic)).toThrow(FormatError);
    expect(() => decodeSongBlob(sampleBlob.subarray(0, sampleBlob.length - 8))).toThrow(FormatError);
    expect(() => decodeSongBlob(sampleBlob, 2)).toThrow(/position out of range/);
  });

  test('decoder rejects events out of order', () => {
    const events = sampleEvents();
    [events[0], events[1]] = [events[1], events[0]];
    const blob = encodeSongBlob({ songId: 1, bpm: 120, durationMs: 6000, tuning: sampleJson.tuning, capo: 0, events });
    expect(() => decodeSongBlob(blob)).toThrow(/out of order/);
  });
});

describe('commands', () => {
  test('byte layouts match the spec tables', () => {
    expect([...encode.uploadBegin(0x01020304)]).toEqual([0x01, 4, 3, 2, 1]);
    expect([...encode.load(0x1234)]).toEqual([0x10, 0x34, 0x12]);
    expect([...encode.play()]).toEqual([0x11]);
    expect([...encode.pause()]).toEqual([0x12]);
    expect([...encode.seek(1000)]).toEqual([0x13, 0xe8, 0x03, 0, 0]);
    expect([...encode.setTempo(75)]).toEqual([0x14, 75]);
    expect([...encode.setLoop(true, 1000, 2000)]).toEqual([0x15, 1, 0xe8, 0x03, 0, 0, 0xd0, 0x07, 0, 0]);
    expect([...encode.setMode(Mode.Wait)]).toEqual([0x16, 1]);
    expect([...encode.setCountIn(4, 500)]).toEqual([0x17, 4, 0xf4, 0x01]);
    expect([...encode.setBrightness(128)]).toEqual([0x20, 128]);
    expect([...encode.setPalette(1)]).toEqual([0x21, 1]);
    expect([...encode.getStatus()]).toEqual([0x30]);
    expect([...encode.dataChunk(0x100, Uint8Array.of(9, 8))]).toEqual([0, 1, 0, 0, 9, 8]);
  });

  test('every command round-trips', () => {
    expect(decodeCommand(encode.uploadBegin(8032))).toEqual({ op: Op.UploadBegin, totalSize: 8032 });
    expect(decodeCommand(encode.deleteSong(7))).toEqual({ op: Op.DeleteSong, songId: 7 });
    expect(decodeCommand(encode.seek(123456))).toEqual({ op: Op.Seek, positionMs: 123456 });
    expect(decodeCommand(encode.setLoop(true, 5, 9))).toEqual({ op: Op.SetLoop, enabled: true, startMs: 5, endMs: 9 });
    expect(decodeCommand(encode.setCountIn(4, 625))).toEqual({ op: Op.SetCountIn, beats: 4, beatMs: 625 });
    expect(decodeCommand(encode.listSongs())).toEqual({ op: Op.ListSongs });
  });

  test('bad commands are refused', () => {
    expect(() => decodeCommand(Uint8Array.of(0x7f))).toThrow(CommandError);
    expect(() => decodeCommand(Uint8Array.of(Op.Seek, 1))).toThrowError(expect.objectContaining({ reason: 'bad-length' }));
    expect(() => decodeCommand(new Uint8Array(0))).toThrow(CommandError);
  });
});

describe('notifications', () => {
  test('status is 19 bytes and round-trips', () => {
    const status = {
      state: State.Playing,
      mode: Mode.Follow,
      tempo: 80,
      flags: 1,
      songId: 3,
      loopCount: 2,
      positionMs: 70000,
      nextEvent: 41,
      deviceMs: 123456789,
    };
    const bytes = encodeStatus(status);
    expect(bytes.length).toBe(19);
    expect(decodeNotification(bytes)).toEqual({ type: 'status', ...status });
  });

  test('note results pack up to three records and keep the sign of the offset', () => {
    const results = [
      { eventIndex: 300, result: Result.Hit, playedFret: null, offsetMs: -35 },
      { eventIndex: 301, result: Result.Wrong, playedFret: 4, offsetMs: 12 },
      { eventIndex: 302, result: Result.Miss, playedFret: null, offsetMs: 0 },
    ];
    const bytes = encodeNoteResults(results);
    expect(bytes.length).toBe(19);
    expect([...bytes.subarray(0, 7)]).toEqual([0x02, 0x2c, 0x01, 0, 0xff, 0xdd, 0xff]);
    expect(decodeNotification(bytes)).toEqual({ type: 'results', results });
    expect(() => encodeNoteResults([...results, results[0]])).toThrow(RangeError);
  });

  test('ack, upload progress and song entry round-trip', () => {
    expect(decodeNotification(encodeAck(Op.Play, Status.BadState))).toEqual({ type: 'ack', opcode: 0x11, status: 3 });
    expect(decodeNotification(encodeUploadProgress(Status.BadOffset, 4096))).toEqual({
      type: 'progress',
      status: Status.BadOffset,
      bytesReceived: 4096,
    });
    expect(decodeNotification(encodeSongEntry(9, 8032, 0xdeadbeef))).toEqual({
      type: 'song',
      songId: 9,
      size: 8032,
      eventsCrc: 0xdeadbeef,
    });
    expect(decodeNotification(Uint8Array.of(0x99, 1, 2))).toBeNull();
  });

  test('info round-trips', () => {
    const info = {
      protocolVersion: 1,
      fwVersion: [0, 3, 1] as [number, number, number],
      numStrings: 6,
      numFrets: 22,
      maxChunk: 240,
      maxSongBytes: 500000,
      freeBytes: 900000,
    };
    expect(decodeInfo(encodeInfo(info))).toEqual(info);
  });
});
