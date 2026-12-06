import { readFileSync } from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import { describe, expect, test } from 'vitest';
import { decodeSongBlob } from '../src/protocol/codec';
import { Flag } from '../src/protocol/constants';
import {
  defaultTrack,
  listTracks,
  parseAlphaTex,
  parseTabFile,
  scoreToSong,
  songToBlob,
} from '../src/song/convert';
import { DEMO_TEX } from '../src/song/demo';

const tex = (body: string, meta = '\\tempo 120') => parseAlphaTex(`${meta}\n.\n${body}`);
const song = (body: string, meta?: string) => scoreToSong(tex(body, meta), 0, 1);
const brief = (s: { events: { startMs: number; durationMs: number; string: number; fret: number }[] }) =>
  s.events.map((e) => [e.startMs, e.durationMs, e.string, e.fret]);

describe('tab to note events', () => {
  test('string 1 is the high E, times are ms', () => {
    // alphaTex is fret.string.duration; at 120 bpm a quarter note is 500 ms.
    const s = song('3.6.4 0.1.4 5.3.8 7.3.8 r.4');
    expect(brief(s)).toEqual([
      [0, 500, 6, 3],
      [500, 500, 1, 0],
      [1000, 250, 3, 5],
      [1250, 250, 3, 7],
    ]);
    expect(s.tuning).toEqual([64, 59, 55, 50, 45, 40]);
    expect(s.bpm).toBe(120);
    expect(s.durationMs).toBe(2000);
    expect(s.bars).toEqual([{ number: 1, startMs: 0, endMs: 2000 }]);
  });

  test('chords become one event per string, flagged and sorted by string', () => {
    const s = song('(0.6 2.5 2.4).2 3.1.2');
    expect(brief(s)).toEqual([
      [0, 1000, 4, 2],
      [0, 1000, 5, 2],
      [0, 1000, 6, 0],
      [1000, 1000, 1, 3],
    ]);
    expect(s.events.map((e) => e.flags)).toEqual([Flag.Chord, Flag.Chord, Flag.Chord, 0]);
  });

  test('repeats are unrolled in playback order', () => {
    const s = song('\\ro 1.1.1 | \\rc 2 2.1.1 | 3.1.1');
    expect(s.events.map((e) => [e.startMs, e.fret])).toEqual([
      [0, 1],
      [2000, 2],
      [4000, 1],
      [6000, 2],
      [8000, 3],
    ]);
    expect(s.bars.map((b) => b.number)).toEqual([1, 2, 1, 2, 3]);
    expect(s.durationMs).toBe(10000);
  });

  test('tempo changes are baked into the times', () => {
    const s = song('1.1.1 | \\tempo 60 2.1.1 | 3.1.1');
    // Bar 1 at 120 bpm is 2 s; bars 2 and 3 at 60 bpm are 4 s each.
    expect(s.events.map((e) => e.startMs)).toEqual([0, 2000, 6000]);
    expect(s.events[1].durationMs).toBe(4000);
    expect(s.durationMs).toBe(10000);
  });

  test('a tied note extends the note before it instead of adding an event', () => {
    const s = song('5.3.2 -.3.2 | -.3.1');
    expect(brief(s)).toEqual([[0, 4000, 3, 5]]);
  });

  test('frets are counted from the nut when there is a capo', () => {
    const s = song('0.1.4 3.6.4', '\\tempo 120 \\capo 2');
    expect(s.capo).toBe(2);
    expect(s.events.map((e) => e.fret)).toEqual([2, 5]);
    expect(s.tuning[0]).toBe(64);
  });

  test('technique flags', () => {
    const s = song('5.3{h}.4 7.3.4 5.3{pm}.4 12.3{nh}.4 | 5.3{b (0 4)}.4 5.3{tp 16}.4 5.3{sl}.4 7.3.4');
    const flags = s.events.map((e) => e.flags);
    expect(flags[0]).toBe(0);
    expect(flags[1]).toBe(Flag.Legato); // the hammered note, not the picked one
    expect(flags[2]).toBe(Flag.PalmMute);
    expect(flags[3]).toBe(Flag.Harmonic);
    expect(flags[4]).toBe(Flag.Bend);
    expect(flags[5]).toBe(Flag.Tremolo);
    expect(flags[6] & Flag.Slide).toBe(Flag.Slide);
  });

  test('dead notes and frets past the neck are dropped with a warning', () => {
    const s = song('x.3.4 24.1.4 5.3.2');
    expect(brief(s)).toEqual([[1000, 1000, 3, 5]]);
    expect(s.warnings).toHaveLength(2);
    expect(scoreToSong(tex('24.1.4 5.3.2'), 0, 1, 24).events).toHaveLength(2);
  });

  test('the demo song converts and encodes to a blob the guitar accepts', () => {
    const s = scoreToSong(parseAlphaTex(DEMO_TEX), 0, 7);
    expect(s.title).toBe('First Light');
    expect(s.events.length).toBeGreaterThan(60);
    const { header, events } = decodeSongBlob(songToBlob(s), 22);
    expect(header.songId).toBe(7);
    expect(events).toEqual(s.events);
  });
});

describe('file import', () => {
  test('Guitar Pro (.gp) file round-trips through the importer', () => {
    const score = parseAlphaTex(DEMO_TEX);
    const gp = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
    const loaded = parseTabFile(gp);
    expect(loaded.title).toBe('First Light');
    expect(brief(scoreToSong(loaded, 0, 1))).toEqual(brief(scoreToSong(score, 0, 1)));
  });

  test('MusicXML with a tab staff', () => {
    const bytes = new Uint8Array(readFileSync(new URL('./fixtures/tab.musicxml', import.meta.url)));
    const score = parseTabFile(bytes);
    expect(defaultTrack(score)).toBe(0);
    expect(brief(scoreToSong(score, 0, 1))).toEqual([
      [0, 500, 6, 0],
      [500, 500, 5, 3],
      [1000, 500, 3, 0],
      [1500, 500, 1, 3],
    ]);
  });

  test('tracks that are not six-string tab are marked unusable', () => {
    const score = parseAlphaTex(
      '\\tempo 120\n.\n\\track "Lead" \\staff{tabs} 3.3.1 | \\track "Bass" \\staff{tabs} \\tuning (G2 D2 A1 E1) 3.3.1',
    );
    const tracks = listTracks(score);
    expect(tracks.map((t) => [t.name, t.strings, t.usable])).toEqual([
      ['Lead', 6, true],
      ['Bass', 4, false],
    ]);
    expect(() => scoreToSong(score, 1, 1)).toThrow(/six-string/);
  });

  test('rubbish is refused', () => {
    expect(() => parseTabFile(Uint8Array.of(1, 2, 3, 4, 5))).toThrow();
  });
});
