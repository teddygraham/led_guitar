import type { NoteEvent } from '../protocol/codec';

/** One bar in playback order (repeats are unrolled, so a bar can appear twice). */
export interface Bar {
  /** Bar number as printed in the tab, starting at 1. */
  number: number;
  startMs: number;
  endMs: number;
}

/** A song ready to upload: the event list plus what only the app needs. */
export interface Song {
  /** 16-bit id the guitar caches the song under. */
  id: number;
  title: string;
  artist: string;
  trackName: string;
  bpm: number;
  capo: number;
  /** MIDI note of each open string, string 1 (high E) first. */
  tuning: number[];
  durationMs: number;
  events: NoteEvent[];
  bars: Bar[];
  /** Things the importer dropped or changed, shown to the user. */
  warnings: string[];
}
