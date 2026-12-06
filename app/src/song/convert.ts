// Converts a parsed tab (an alphaTab Score) into the flat note-event list
// the guitar plays from. alphaTab does the file parsing and works out the
// playback order (repeats, alternate endings) and tempo changes; this file
// walks that order and turns ticks into milliseconds.

import * as alphaTab from '@coderline/alphatab';
import { Flag, MAX_EVENTS, MAX_FRET, STRING_COUNT } from '../protocol/constants';
import { encodeSongBlob, type NoteEvent } from '../protocol/codec';
import type { Bar, Song } from './types';

type Score = alphaTab.model.Score;
type Note = alphaTab.model.Note;

const TICKS_PER_QUARTER = 960;

export interface TrackInfo {
  index: number;
  name: string;
  strings: number;
  /** False for drums and for anything that is not a six-string tab. */
  usable: boolean;
}

/** Parses Guitar Pro (.gp3 to .gp, .gpx), MusicXML (.xml, .musicxml, .mxl) or alphaTex bytes. */
export function parseTabFile(bytes: Uint8Array): Score {
  return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());
}

export function parseAlphaTex(tex: string): Score {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  return importer.readScore();
}

export function listTracks(score: Score): TrackInfo[] {
  return score.tracks.map((track, index) => {
    const staff = track.staves[0];
    const strings = staff?.tuning.length ?? 0;
    return {
      index,
      name: track.name || `Track ${index + 1}`,
      strings,
      usable: !!staff && !staff.isPercussion && strings === STRING_COUNT,
    };
  });
}

/** Picks the first six-string track, or -1 if the file has none. */
export function defaultTrack(score: Score): number {
  return listTracks(score).find((t) => t.usable)?.index ?? -1;
}

interface TempoPoint {
  tick: number;
  bpm: number;
}

/**
 * @param maxFret Highest fret to keep. Use the guitar's `num_frets`, because
 * the guitar rejects a song with a note it has no LED for.
 */
export function scoreToSong(score: Score, trackIndex: number, songId: number, maxFret = 22): Song {
  maxFret = Math.min(maxFret, MAX_FRET);
  const track = score.tracks[trackIndex];
  const staff = track?.staves[0];
  if (!staff || staff.isPercussion) throw new Error('That track has no guitar tab.');
  if (staff.tuning.length !== STRING_COUNT) {
    throw new Error(`That track has ${staff.tuning.length} strings. Only six-string tabs are supported so far.`);
  }
  const stringCount = staff.tuning.length;
  const capo = staff.capo;

  // alphaTab unrolls repeats while generating MIDI. The MIDI itself is thrown
  // away; only the playback-order bar list with its tempo changes is used.
  const settings = new alphaTab.Settings();
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(new alphaTab.midi.MidiFile());
  const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
  generator.generate();
  const playedBars = generator.tickLookup.masterBars;

  // Build one tempo map over absolute ticks, then a tick-to-ms function.
  const tempoPoints: TempoPoint[] = [{ tick: 0, bpm: score.tempo }];
  for (const mb of playedBars) {
    for (const change of mb.tempoChanges) {
      const last = tempoPoints[tempoPoints.length - 1];
      if (change.tick <= last.tick) last.bpm = change.tempo;
      else if (change.tempo !== last.bpm) tempoPoints.push({ tick: change.tick, bpm: change.tempo });
    }
  }
  const segmentStartMs: number[] = [0];
  for (let i = 1; i < tempoPoints.length; i++) {
    const prev = tempoPoints[i - 1];
    segmentStartMs.push(segmentStartMs[i - 1] + ticksToMs(tempoPoints[i].tick - prev.tick, prev.bpm));
  }
  const tickToMs = (tick: number): number => {
    let i = tempoPoints.length - 1;
    while (i > 0 && tempoPoints[i].tick > tick) i--;
    return segmentStartMs[i] + ticksToMs(tick - tempoPoints[i].tick, tempoPoints[i].bpm);
  };

  const warnings = new Set<string>();
  const collected: NoteEvent[] = [];
  const bars: Bar[] = [];
  // Last event sounded on each string, so a tied note can extend it.
  const lastOnString: (NoteEvent | undefined)[] = [];

  for (const played of playedBars) {
    const barStartTick = played.start;
    bars.push({
      number: played.masterBar.index + 1,
      startMs: Math.round(tickToMs(played.start)),
      endMs: Math.round(tickToMs(played.end)),
    });
    const bar = staff.bars[played.masterBar.index];
    if (!bar) continue;
    for (const voice of bar.voices) {
      for (const beat of voice.beats) {
        if (beat.isRest || beat.isEmpty) continue;
        const startTick = barStartTick + beat.playbackStart;
        const startMs = Math.round(tickToMs(startTick));
        const endMs = Math.round(tickToMs(startTick + beat.playbackDuration));
        const beatEvents: NoteEvent[] = [];
        for (const note of beat.notes) {
          // alphaTab counts strings from the lowest; guitar numbering is 1 = high E.
          const string = stringCount - note.string + 1;
          if (note.isTieDestination) {
            const origin = lastOnString[string];
            if (origin) origin.durationMs = Math.min(0xffff, endMs - origin.startMs);
            continue;
          }
          if (note.isDead) {
            warnings.add('Muted (x) notes were left out, because they have no pitch to check.');
            continue;
          }
          // The tab counts frets from the capo; the guitar counts from the nut.
          const fret = note.fret + capo;
          if (fret < 0 || fret > maxFret) {
            warnings.add(`Notes above fret ${maxFret} were left out, because the neck has no LED there.`);
            continue;
          }
          if (beatEvents.some((e) => e.string === string)) continue; // one note per string per beat
          const event: NoteEvent = {
            startMs,
            durationMs: Math.max(1, Math.min(0xffff, endMs - startMs)),
            string,
            fret,
            flags: noteFlags(note),
          };
          lastOnString[string] = event;
          beatEvents.push(event);
        }
        collected.push(...beatEvents);
      }
    }
  }

  const events = dedupe(collected.sort((a, b) => a.startMs - b.startMs || a.string - b.string));
  // A chord is every event sharing a start time, across voices too.
  events.forEach((e, i) => {
    if (events[i - 1]?.startMs === e.startMs || events[i + 1]?.startMs === e.startMs) e.flags |= Flag.Chord;
  });
  if (events.length === 0) throw new Error('That track has no notes.');
  if (events.length > MAX_EVENTS) throw new Error(`That track has more than ${MAX_EVENTS} notes.`);

  const lastBarEnd = bars.length ? bars[bars.length - 1].endMs : 0;
  const lastNoteEnd = events.reduce((max, e) => Math.max(max, e.startMs + e.durationMs), 0);

  return {
    id: songId,
    title: score.title || 'Untitled',
    artist: score.artist || '',
    trackName: track.name || `Track ${trackIndex + 1}`,
    bpm: score.tempo,
    capo,
    tuning: [...staff.tuning],
    durationMs: Math.max(lastBarEnd, lastNoteEnd),
    events,
    bars,
    warnings: [...warnings],
  };
}

/** The format allows one event per string per start time; two voices can collide. */
function dedupe(sorted: NoteEvent[]): NoteEvent[] {
  return sorted.filter((e, i) => {
    const prev = sorted[i - 1];
    return !(prev && prev.startMs === e.startMs && prev.string === e.string);
  });
}

function ticksToMs(ticks: number, bpm: number): number {
  return (ticks * 60000) / (bpm * TICKS_PER_QUARTER);
}

function noteFlags(note: Note): number {
  const { SlideInType, SlideOutType, HarmonicType } = alphaTab.model;
  let flags = 0;
  if (note.beat.isTremolo) flags |= Flag.Tremolo;
  if (note.hasBend) flags |= Flag.Bend;
  if (note.slideInType !== SlideInType.None || note.slideOutType !== SlideOutType.None) flags |= Flag.Slide;
  if (note.isHammerPullDestination) flags |= Flag.Legato;
  if (note.isPalmMute) flags |= Flag.PalmMute;
  if (note.harmonicType !== HarmonicType.None) flags |= Flag.Harmonic;
  return flags;
}

/** The bytes the guitar stores for this song (docs/spec/note-events.md). */
export function songToBlob(song: Song): Uint8Array {
  return encodeSongBlob({
    songId: song.id,
    bpm: song.bpm,
    durationMs: song.durationMs,
    tuning: song.tuning,
    capo: song.capo,
    events: song.events,
  });
}
