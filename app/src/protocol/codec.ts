// Encoders and decoders for the song blob and every BLE message, as laid out
// in docs/spec/note-events.md and docs/spec/ble-protocol.md. All multi-byte
// integers are little-endian. The app and the simulated guitar both use this
// file, but each side only ever hands the other raw bytes.

import {
  EVENT_SIZE,
  FORMAT_VERSION,
  HEADER_SIZE,
  MAX_EVENTS,
  MAX_FRET,
  MAX_RESULTS_PER_MSG,
  Msg,
  NO_FRET,
  Op,
  STRING_COUNT,
  type ModeId,
  type ResultId,
  type StateId,
  type StatusId,
} from './constants';
import { crc32 } from './crc32';

/** One note to play. `string` is 1 (high E) to 6 (low E); `fret` counts from the nut. */
export interface NoteEvent {
  /** Song time in ms at 100% tempo, with tempo changes and repeats baked in. */
  startMs: number;
  durationMs: number;
  string: number;
  fret: number;
  flags: number;
}

export interface SongHeader {
  songId: number;
  eventCount: number;
  /** Nominal tempo, for display and the default count-in only. */
  bpm: number;
  durationMs: number;
  /** MIDI note of each open string, string 1 (high E) first. */
  tuning: number[];
  /** Informational: frets in the events already include the capo offset. */
  capo: number;
  eventsCrc: number;
}

export class FormatError extends Error {
  constructor(
    message: string,
    public readonly kind: 'format' | 'crc' = 'format',
  ) {
    super(message);
  }
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export function packPos(string: number, fret: number): number {
  if (!Number.isInteger(string) || string < 1 || string > STRING_COUNT) {
    throw new RangeError(`string ${string} out of range 1-${STRING_COUNT}`);
  }
  if (!Number.isInteger(fret) || fret < 0 || fret > MAX_FRET) {
    throw new RangeError(`fret ${fret} out of range 0-${MAX_FRET}`);
  }
  return ((string - 1) << 5) | fret;
}

export function encodeEvents(events: NoteEvent[]): Uint8Array {
  const out = new Uint8Array(events.length * EVENT_SIZE);
  const v = view(out);
  events.forEach((e, i) => {
    const o = i * EVENT_SIZE;
    v.setUint32(o, e.startMs, true);
    v.setUint16(o + 4, Math.min(0xffff, e.durationMs), true);
    v.setUint8(o + 6, packPos(e.string, e.fret));
    v.setUint8(o + 7, e.flags & 0xff);
  });
  return out;
}

export interface SongBlobInput {
  songId: number;
  bpm: number;
  durationMs: number;
  tuning: number[];
  capo: number;
  events: NoteEvent[];
}

/** Builds the blob the guitar stores: 32-byte header followed by the events. */
export function encodeSongBlob(song: SongBlobInput): Uint8Array {
  if (song.songId < 1 || song.songId > 0xffff) throw new RangeError('song id must be 1 to 65535');
  if (song.events.length < 1 || song.events.length > MAX_EVENTS) throw new RangeError('song needs 1 to 65535 notes');
  if (song.tuning.length !== STRING_COUNT) throw new RangeError('tuning needs six strings');
  const body = encodeEvents(song.events);
  const out = new Uint8Array(HEADER_SIZE + body.length);
  const v = view(out);
  out.set([0x4c, 0x47, 0x53, 0x31], 0); // "LGS1"
  v.setUint8(4, FORMAT_VERSION);
  v.setUint8(5, HEADER_SIZE);
  v.setUint16(6, song.songId, true);
  v.setUint16(8, song.events.length, true);
  v.setUint16(10, Math.min(0xffff, Math.round(song.bpm * 100)), true);
  v.setUint32(12, song.durationMs, true);
  out.set(song.tuning, 16);
  v.setUint8(22, song.capo);
  v.setUint32(28, crc32(body), true);
  out.set(body, HEADER_SIZE);
  return out;
}

/**
 * Validates and decodes a song blob with the checks the spec asks of the
 * guitar. `numFrets` is the guitar's highest fret, if it should be enforced.
 */
export function decodeSongBlob(blob: Uint8Array, numFrets = MAX_FRET): { header: SongHeader; events: NoteEvent[] } {
  if (blob.length < HEADER_SIZE) throw new FormatError('blob shorter than the header');
  const v = view(blob);
  if (blob[0] !== 0x4c || blob[1] !== 0x47 || blob[2] !== 0x53 || blob[3] !== 0x31) throw new FormatError('bad magic');
  if (v.getUint8(4) !== FORMAT_VERSION) throw new FormatError('unsupported format version');
  const headerSize = v.getUint8(5);
  if (headerSize !== HEADER_SIZE) throw new FormatError('unexpected header size');
  const header: SongHeader = {
    songId: v.getUint16(6, true),
    eventCount: v.getUint16(8, true),
    bpm: v.getUint16(10, true) / 100,
    durationMs: v.getUint32(12, true),
    tuning: [...blob.subarray(16, 22)],
    capo: v.getUint8(22),
    eventsCrc: v.getUint32(28, true),
  };
  if (header.songId === 0) throw new FormatError('song id 0 is reserved');
  if (header.eventCount === 0) throw new FormatError('song has no events');
  if (blob.length !== headerSize + header.eventCount * EVENT_SIZE) {
    throw new FormatError('size does not match event count');
  }
  const body = blob.subarray(headerSize);
  if (crc32(body) !== header.eventsCrc) throw new FormatError('events CRC mismatch', 'crc');

  const events: NoteEvent[] = [];
  let prevStart = -1;
  let prevString = 0;
  for (let i = 0; i < header.eventCount; i++) {
    const o = headerSize + i * EVENT_SIZE;
    const pos = v.getUint8(o + 6);
    const e: NoteEvent = {
      startMs: v.getUint32(o, true),
      durationMs: v.getUint16(o + 4, true),
      string: (pos >> 5) + 1,
      fret: pos & 0x1f,
      flags: v.getUint8(o + 7),
    };
    if (e.string > STRING_COUNT || e.fret > numFrets) throw new FormatError(`event ${i}: position out of range`);
    if (e.startMs < prevStart || (e.startMs === prevStart && e.string <= prevString)) {
      throw new FormatError(`event ${i}: out of order`);
    }
    prevStart = e.startMs;
    prevString = e.string;
    events.push(e);
  }
  return { header, events };
}

// ---------------------------------------------------------------------------
// Control commands (app to guitar)

function bytes(size: number, fill: (v: DataView) => void): Uint8Array {
  const out = new Uint8Array(size);
  fill(view(out));
  return out;
}

export const encode = {
  uploadBegin: (totalSize: number) =>
    bytes(5, (v) => {
      v.setUint8(0, Op.UploadBegin);
      v.setUint32(1, totalSize, true);
    }),
  uploadEnd: () => Uint8Array.of(Op.UploadEnd),
  uploadAbort: () => Uint8Array.of(Op.UploadAbort),
  listSongs: () => Uint8Array.of(Op.ListSongs),
  deleteSong: (songId: number) =>
    bytes(3, (v) => {
      v.setUint8(0, Op.DeleteSong);
      v.setUint16(1, songId, true);
    }),
  load: (songId: number) =>
    bytes(3, (v) => {
      v.setUint8(0, Op.Load);
      v.setUint16(1, songId, true);
    }),
  play: () => Uint8Array.of(Op.Play),
  pause: () => Uint8Array.of(Op.Pause),
  seek: (ms: number) =>
    bytes(5, (v) => {
      v.setUint8(0, Op.Seek);
      v.setUint32(1, Math.max(0, Math.round(ms)), true);
    }),
  setTempo: (percent: number) => Uint8Array.of(Op.SetTempo, percent),
  setLoop: (enabled: boolean, startMs: number, endMs: number) =>
    bytes(10, (v) => {
      v.setUint8(0, Op.SetLoop);
      v.setUint8(1, enabled ? 1 : 0);
      v.setUint32(2, Math.max(0, Math.round(startMs)), true);
      v.setUint32(6, Math.max(0, Math.round(endMs)), true);
    }),
  setMode: (mode: ModeId) => Uint8Array.of(Op.SetMode, mode),
  setCountIn: (beats: number, beatMs: number) =>
    bytes(4, (v) => {
      v.setUint8(0, Op.SetCountIn);
      v.setUint8(1, beats);
      v.setUint16(2, Math.max(0, Math.min(0xffff, Math.round(beatMs))), true);
    }),
  setBrightness: (level: number) => Uint8Array.of(Op.SetBrightness, level),
  setPalette: (id: number) => Uint8Array.of(Op.SetPalette, id),
  getStatus: () => Uint8Array.of(Op.GetStatus),
  /** One write to the song_data characteristic. */
  dataChunk: (offset: number, data: Uint8Array) => {
    const out = new Uint8Array(4 + data.length);
    view(out).setUint32(0, offset, true);
    out.set(data, 4);
    return out;
  },
};

export type Command =
  | { op: typeof Op.UploadBegin; totalSize: number }
  | { op: typeof Op.UploadEnd | typeof Op.UploadAbort | typeof Op.ListSongs }
  | { op: typeof Op.DeleteSong | typeof Op.Load; songId: number }
  | { op: typeof Op.Play | typeof Op.Pause | typeof Op.GetStatus }
  | { op: typeof Op.Seek; positionMs: number }
  | { op: typeof Op.SetTempo; percent: number }
  | { op: typeof Op.SetLoop; enabled: boolean; startMs: number; endMs: number }
  | { op: typeof Op.SetMode; mode: number }
  | { op: typeof Op.SetCountIn; beats: number; beatMs: number }
  | { op: typeof Op.SetBrightness; level: number }
  | { op: typeof Op.SetPalette; paletteId: number };

export class CommandError extends Error {
  constructor(public readonly reason: 'unknown-opcode' | 'bad-length') {
    super(reason);
  }
}

const COMMAND_SIZE: Record<number, number> = {
  [Op.UploadBegin]: 5,
  [Op.UploadEnd]: 1,
  [Op.UploadAbort]: 1,
  [Op.ListSongs]: 1,
  [Op.DeleteSong]: 3,
  [Op.Load]: 3,
  [Op.Play]: 1,
  [Op.Pause]: 1,
  [Op.Seek]: 5,
  [Op.SetTempo]: 2,
  [Op.SetLoop]: 10,
  [Op.SetMode]: 2,
  [Op.SetCountIn]: 4,
  [Op.SetBrightness]: 2,
  [Op.SetPalette]: 2,
  [Op.GetStatus]: 1,
};

/** Decodes a control write. This is the guitar's side of the protocol. */
export function decodeCommand(b: Uint8Array): Command {
  const size = b.length ? COMMAND_SIZE[b[0]] : undefined;
  if (size === undefined) throw new CommandError('unknown-opcode');
  if (b.length !== size) throw new CommandError('bad-length');
  const v = view(b);
  const op = b[0];
  switch (op) {
    case Op.UploadBegin:
      return { op, totalSize: v.getUint32(1, true) };
    case Op.DeleteSong:
    case Op.Load:
      return { op, songId: v.getUint16(1, true) };
    case Op.Seek:
      return { op, positionMs: v.getUint32(1, true) };
    case Op.SetTempo:
      return { op, percent: b[1] };
    case Op.SetLoop:
      return { op, enabled: b[1] !== 0, startMs: v.getUint32(2, true), endMs: v.getUint32(6, true) };
    case Op.SetMode:
      return { op, mode: b[1] };
    case Op.SetCountIn:
      return { op, beats: b[1], beatMs: v.getUint16(2, true) };
    case Op.SetBrightness:
      return { op, level: b[1] };
    case Op.SetPalette:
      return { op, paletteId: b[1] };
    default:
      return { op } as Command;
  }
}

export function decodeDataChunk(b: Uint8Array): { offset: number; data: Uint8Array } | null {
  if (b.length < 5) return null;
  return { offset: view(b).getUint32(0, true), data: b.subarray(4) };
}

// ---------------------------------------------------------------------------
// `events` notifications (guitar to app)

export interface StatusMsg {
  type: 'status';
  state: StateId;
  mode: ModeId;
  tempo: number;
  flags: number;
  songId: number;
  loopCount: number;
  positionMs: number;
  nextEvent: number;
  /** Guitar uptime in ms when positionMs was sampled. */
  deviceMs: number;
}

export interface NoteResult {
  eventIndex: number;
  result: ResultId;
  /** Fret detected for a wrong note, else null. */
  playedFret: number | null;
  /** Real ms, played minus expected. Negative is early. */
  offsetMs: number;
}

export interface NoteResultMsg {
  type: 'results';
  results: NoteResult[];
}

export interface AckMsg {
  type: 'ack';
  opcode: number;
  status: StatusId;
}

export interface UploadProgressMsg {
  type: 'progress';
  status: StatusId;
  bytesReceived: number;
}

export interface SongEntryMsg {
  type: 'song';
  songId: number;
  size: number;
  eventsCrc: number;
}

export type Notification = StatusMsg | NoteResultMsg | AckMsg | UploadProgressMsg | SongEntryMsg;

export function encodeStatus(s: Omit<StatusMsg, 'type'>): Uint8Array {
  return bytes(19, (v) => {
    v.setUint8(0, Msg.Status);
    v.setUint8(1, s.state);
    v.setUint8(2, s.mode);
    v.setUint8(3, s.tempo);
    v.setUint8(4, s.flags);
    v.setUint16(5, s.songId, true);
    v.setUint16(7, s.loopCount & 0xffff, true);
    v.setUint32(9, Math.max(0, Math.round(s.positionMs)), true);
    v.setUint16(13, s.nextEvent, true);
    v.setUint32(15, Math.round(s.deviceMs) >>> 0, true);
  });
}

export function encodeNoteResults(results: NoteResult[]): Uint8Array {
  if (results.length < 1 || results.length > MAX_RESULTS_PER_MSG) throw new RangeError('1 to 3 results per message');
  return bytes(1 + 6 * results.length, (v) => {
    v.setUint8(0, Msg.NoteResult);
    results.forEach((r, i) => {
      const o = 1 + i * 6;
      v.setUint16(o, r.eventIndex, true);
      v.setUint8(o + 2, r.result);
      v.setUint8(o + 3, r.playedFret ?? NO_FRET);
      v.setInt16(o + 4, Math.max(-32768, Math.min(32767, Math.round(r.offsetMs))), true);
    });
  });
}

export const encodeAck = (opcode: number, status: StatusId) => Uint8Array.of(Msg.Ack, opcode, status);

export const encodeUploadProgress = (status: StatusId, bytesReceived: number) =>
  bytes(6, (v) => {
    v.setUint8(0, Msg.UploadProgress);
    v.setUint8(1, status);
    v.setUint32(2, bytesReceived, true);
  });

export const encodeSongEntry = (songId: number, size: number, eventsCrc: number) =>
  bytes(11, (v) => {
    v.setUint8(0, Msg.SongEntry);
    v.setUint16(1, songId, true);
    v.setUint32(3, size, true);
    v.setUint32(7, eventsCrc, true);
  });

/** Decodes a notification. Returns null for a type or length it does not know. */
export function decodeNotification(b: Uint8Array): Notification | null {
  const v = view(b);
  switch (b[0]) {
    case Msg.Status:
      if (b.length < 19) return null;
      return {
        type: 'status',
        state: b[1] as StateId,
        mode: b[2] as ModeId,
        tempo: b[3],
        flags: b[4],
        songId: v.getUint16(5, true),
        loopCount: v.getUint16(7, true),
        positionMs: v.getUint32(9, true),
        nextEvent: v.getUint16(13, true),
        deviceMs: v.getUint32(15, true),
      };
    case Msg.NoteResult: {
      const n = (b.length - 1) / 6;
      if (!Number.isInteger(n) || n < 1) return null;
      const results: NoteResult[] = [];
      for (let i = 0; i < n; i++) {
        const o = 1 + i * 6;
        const fret = b[o + 3];
        results.push({
          eventIndex: v.getUint16(o, true),
          result: b[o + 2] as ResultId,
          playedFret: fret === NO_FRET ? null : fret,
          offsetMs: v.getInt16(o + 4, true),
        });
      }
      return { type: 'results', results };
    }
    case Msg.Ack:
      return b.length === 3 ? { type: 'ack', opcode: b[1], status: b[2] as StatusId } : null;
    case Msg.UploadProgress:
      return b.length === 6
        ? { type: 'progress', status: b[1] as StatusId, bytesReceived: v.getUint32(2, true) }
        : null;
    case Msg.SongEntry:
      return b.length === 11
        ? { type: 'song', songId: v.getUint16(1, true), size: v.getUint32(3, true), eventsCrc: v.getUint32(7, true) }
        : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// `info` characteristic

export interface DeviceInfo {
  protocolVersion: number;
  fwVersion: [number, number, number];
  numStrings: number;
  /** Highest fret with an LED. */
  numFrets: number;
  /** Largest data payload per song_data write on this connection. */
  maxChunk: number;
  maxSongBytes: number;
  freeBytes: number;
}

export function encodeInfo(info: DeviceInfo): Uint8Array {
  return bytes(16, (v) => {
    v.setUint8(0, info.protocolVersion);
    info.fwVersion.forEach((n, i) => v.setUint8(1 + i, n));
    v.setUint8(4, info.numStrings);
    v.setUint8(5, info.numFrets);
    v.setUint16(6, info.maxChunk, true);
    v.setUint32(8, info.maxSongBytes, true);
    v.setUint32(12, info.freeBytes, true);
  });
}

export function decodeInfo(b: Uint8Array): DeviceInfo {
  if (b.length < 16) throw new FormatError('info characteristic too short');
  const v = view(b);
  return {
    protocolVersion: b[0],
    fwVersion: [b[1], b[2], b[3]],
    numStrings: b[4],
    numFrets: b[5],
    maxChunk: v.getUint16(6, true),
    maxSongBytes: v.getUint32(8, true),
    freeBytes: v.getUint32(12, true),
  };
}
