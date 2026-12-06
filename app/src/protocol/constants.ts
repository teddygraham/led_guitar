// Wire protocol constants shared by the app and the simulated guitar.
// Source of truth: docs/spec/ble-protocol.md and docs/spec/note-events.md
// (v1 draft). Hand-written on purpose until M1 passes; change the spec and
// this folder in the same commit.

export const PROTOCOL_VERSION = 1;
export const FORMAT_VERSION = 1;

export const ADVERTISED_NAME = 'LED Guitar';
export const SERVICE_UUID = '92b00001-9e03-43da-a984-32d09c1ad4bf';
export const CONTROL_CHAR_UUID = '92b00002-9e03-43da-a984-32d09c1ad4bf';
export const SONG_DATA_CHAR_UUID = '92b00003-9e03-43da-a984-32d09c1ad4bf';
export const EVENTS_CHAR_UUID = '92b00004-9e03-43da-a984-32d09c1ad4bf';
export const INFO_CHAR_UUID = '92b00005-9e03-43da-a984-32d09c1ad4bf';

export const STRING_COUNT = 6;
/** Highest fret the 5-bit field may carry. */
export const MAX_FRET = 24;

export const HEADER_SIZE = 32;
export const EVENT_SIZE = 8;
export const MAX_EVENTS = 0xffff;
export const TEMPO_MIN = 25;
export const TEMPO_MAX = 150;

/** Bits of the note event flags byte. */
export const Flag = {
  Tremolo: 1 << 0,
  Bend: 1 << 1,
  Slide: 1 << 2,
  /** Hammer-on or pull-off: sounded without a new pick stroke. */
  Legato: 1 << 3,
  PalmMute: 1 << 4,
  Harmonic: 1 << 5,
  /** Continues the previous note on the string. Not scored on its own. */
  Tie: 1 << 6,
  Chord: 1 << 7,
} as const;

/** Control characteristic opcodes (first byte of each write). */
export const Op = {
  UploadBegin: 0x01,
  UploadEnd: 0x02,
  UploadAbort: 0x03,
  ListSongs: 0x04,
  DeleteSong: 0x05,
  Load: 0x10,
  Play: 0x11,
  Pause: 0x12,
  Seek: 0x13,
  SetTempo: 0x14,
  SetLoop: 0x15,
  SetMode: 0x16,
  SetCountIn: 0x17,
  SetBrightness: 0x20,
  SetPalette: 0x21,
  GetStatus: 0x30,
} as const;

/** `events` characteristic message types (first byte of each notification). */
export const Msg = {
  Status: 0x01,
  NoteResult: 0x02,
  Ack: 0x03,
  UploadProgress: 0x04,
  SongEntry: 0x05,
} as const;

export const Mode = { Follow: 0, Wait: 1, Listen: 2 } as const;
export type ModeId = (typeof Mode)[keyof typeof Mode];

export const State = {
  NoSong: 0,
  Paused: 1,
  CountIn: 2,
  Playing: 3,
  /** Wait mode is holding the clock on a note that has not been played yet. */
  Waiting: 4,
  Uploading: 5,
} as const;
export type StateId = (typeof State)[keyof typeof State];

export const Result = { Hit: 0, Miss: 1, Wrong: 2 } as const;
export type ResultId = (typeof Result)[keyof typeof Result];

export const Status = {
  Ok: 0x00,
  UnknownOpcode: 0x01,
  BadParam: 0x02,
  BadState: 0x03,
  NotFound: 0x04,
  NoSpace: 0x05,
  CrcMismatch: 0x06,
  BadFormat: 0x07,
  BadOffset: 0x08,
} as const;
export type StatusId = (typeof Status)[keyof typeof Status];

export const STATUS_NAMES: Record<number, string> = {
  0x00: 'OK',
  0x01: 'unknown command',
  0x02: 'bad parameter',
  0x03: 'not valid right now',
  0x04: 'song not found on the guitar',
  0x05: 'not enough song storage',
  0x06: 'checksum mismatch',
  0x07: 'bad song format',
  0x08: 'upload chunk out of order',
};

export const StatusFlag = { LoopOn: 1 << 0 } as const;

/** `played_fret` value for "unknown or not relevant". */
export const NO_FRET = 0xff;
/** Most note-result records in one notification. */
export const MAX_RESULTS_PER_MSG = 3;
