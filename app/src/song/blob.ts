import { encodeSongBlob } from '../protocol/codec';
import type { Song } from './types';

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
