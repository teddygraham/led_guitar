// The app's song library and score history, kept in the browser's local
// storage. Songs are stored already converted, so the original tab file is
// not needed again.

import { decodeSongBlob } from '../protocol/codec';
import { songToBlob } from '../song/blob';
import type { Song } from '../song/types';

const LIBRARY_KEY = 'ledguitar.library.v1';
const HISTORY_KEY = 'ledguitar.history.v1';
const MAX_HISTORY = 30;

interface StoredSong extends Omit<Song, 'events'> {
  /** The song blob, base64. */
  blob: string;
}

export interface RunRecord {
  at: number;
  mode: number;
  tempo: number;
  hits: number;
  wrong: number;
  misses: number;
}

interface LibraryData {
  nextId: number;
  lastOpened: number;
  songs: StoredSong[];
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the app still works for this session.
  }
}

const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export class Library {
  private data: LibraryData = read(LIBRARY_KEY, { nextId: 1, lastOpened: 0, songs: [] });
  private history: Record<string, RunRecord[]> = read(HISTORY_KEY, {});

  get songs(): Song[] {
    return this.data.songs.map(({ blob, ...meta }) => ({ ...meta, events: decodeSongBlob(fromBase64(blob)).events }));
  }

  get lastOpened(): number {
    return this.data.lastOpened;
  }

  /** Reserves the next song id. Ids are 1 to 65535; 0 means "no song" on the guitar. */
  newId(): number {
    const id = this.data.nextId;
    this.data.nextId = id >= 0xffff ? 1 : id + 1;
    return id;
  }

  add(song: Song): void {
    const { events: _events, ...meta } = song;
    this.data.songs = this.data.songs.filter((s) => s.id !== song.id);
    this.data.songs.push({ ...meta, blob: toBase64(songToBlob(song)) });
    write(LIBRARY_KEY, this.data);
  }

  remove(id: number): void {
    this.data.songs = this.data.songs.filter((s) => s.id !== id);
    delete this.history[id];
    write(LIBRARY_KEY, this.data);
    write(HISTORY_KEY, this.history);
  }

  markOpened(id: number): void {
    this.data.lastOpened = id;
    write(LIBRARY_KEY, this.data);
  }

  runs(songId: number): RunRecord[] {
    return this.history[songId] ?? [];
  }

  addRun(songId: number, run: RunRecord): void {
    this.history[songId] = [run, ...this.runs(songId)].slice(0, MAX_HISTORY);
    write(HISTORY_KEY, this.history);
  }
}
