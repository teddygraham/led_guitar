// A simulated guitar: a stand-in for the firmware that speaks the byte
// protocol in docs/spec/ble-protocol.md. It caches uploaded songs, keeps its
// own song clock, checks "plucked" notes against the expected ones, and
// computes the LED frame the neck would show (docs/spec/colors.md). It knows
// nothing about the app; bytes in, bytes out.
//
// Windows, colours and limits are the spec's starting GUESSES. Nothing here
// has been compared with real firmware yet.

import {
  CommandError,
  decodeCommand,
  decodeDataChunk,
  decodeSongBlob,
  encodeAck,
  encodeInfo,
  encodeNoteResults,
  encodeSongEntry,
  encodeStatus,
  encodeUploadProgress,
  FormatError,
  type NoteEvent,
  type NoteResult,
  type SongHeader,
} from '../protocol/codec';
import {
  Flag,
  HEADER_SIZE,
  MAX_RESULTS_PER_MSG,
  Mode,
  Op,
  PROTOCOL_VERSION,
  Result,
  State,
  Status,
  StatusFlag,
  STRING_COUNT,
  TEMPO_MAX,
  TEMPO_MIN,
  type ModeId,
  type ResultId,
  type StateId,
  type StatusId,
} from '../protocol/constants';

/** Follow mode: a note is on time within this many real ms either side (spec guess). */
export const HIT_WINDOW_MS = 120;
/** How far ahead upcoming notes are shown, in real ms (spec guess). */
export const LOOKAHEAD_MS = 1500;
const STATUS_INTERVAL_MS = 100;
const PROGRESS_EVERY_BYTES = 4096;

export interface SimulatorOptions {
  /** Highest fret with an LED. The plan has not settled 21 versus 22. */
  numFrets?: number;
  maxChunk?: number;
  /** Song storage, standing in for the flash partition (guess). */
  storageBytes?: number;
}

const Pending = 0xff;
const Skipped = 0xfe;

type Rgb = readonly [number, number, number];
interface Palette {
  next: Rgb;
  upcoming: Rgb;
  hit: Rgb;
  wrong: Rgb;
  harmonic: Rgb;
}
const PALETTES: Palette[] = [
  { next: [0, 60, 255], upcoming: [255, 180, 0], hit: [0, 255, 40], wrong: [255, 0, 0], harmonic: [200, 200, 200] },
  { next: [200, 200, 200], upcoming: [255, 180, 0], hit: [0, 60, 255], wrong: [255, 90, 0], harmonic: [160, 0, 255] },
];

interface CachedSong {
  header: SongHeader;
  events: NoteEvent[];
  size: number;
}

interface Flash {
  string: number;
  fret: number;
  kind: 'hit' | 'miss' | 'wrong';
  startedAt: number;
}

export class SimulatedGuitar {
  /** Set by the link: receives every `events` notification the guitar sends. */
  notify: (bytes: Uint8Array) => void = () => {};

  readonly numFrets: number;
  private readonly maxChunk: number;
  private readonly storageBytes: number;

  private songs = new Map<number, CachedSong>();
  private song: CachedSong | null = null;
  private upload: { data: Uint8Array; received: number; lastProgress: number } | null = null;

  private state: StateId = State.NoSong;
  private mode: ModeId = Mode.Follow;
  private tempo = 100;
  private positionMs = 0;
  private loop = { on: false, startMs: 0, endMs: 0 };
  private loopCount = 0;
  private countIn = { beats: 0, beatMs: 0 };
  private countInLeftMs = 0;
  private brightness = 255;
  private palette = 0;

  /** Per event: Pending, Skipped, or its final Result (hit or miss). */
  private outcome = new Uint8Array(0);
  /** First event that might still be pending. */
  private cursor = 0;
  private flashes: Flash[] = [];
  private resultQueue: NoteResult[] = [];
  /** Guitar uptime in ms, advanced only by advance(). */
  private clockMs = 0;
  private lastStatusAt = 0;

  constructor(options: SimulatorOptions = {}) {
    this.numFrets = options.numFrets ?? 22;
    this.maxChunk = options.maxChunk ?? 240;
    this.storageBytes = options.storageBytes ?? 1024 * 1024;
  }

  // -- Bluetooth side -------------------------------------------------------

  readInfo(): Uint8Array {
    const used = [...this.songs.values()].reduce((sum, s) => sum + s.size, 0);
    return encodeInfo({
      protocolVersion: PROTOCOL_VERSION,
      fwVersion: [0, 0, 0],
      numStrings: STRING_COUNT,
      numFrets: this.numFrets,
      maxChunk: this.maxChunk,
      maxSongBytes: Math.min(this.storageBytes, HEADER_SIZE + 8 * 0xffff),
      freeBytes: this.storageBytes - used,
    });
  }

  writeControl(bytes: Uint8Array): void {
    let status: StatusId;
    try {
      status = this.execute(bytes);
    } catch (err) {
      if (!(err instanceof CommandError)) throw err;
      status = err.reason === 'bad-length' ? Status.BadParam : Status.UnknownOpcode;
    }
    this.notify(encodeAck(bytes[0] ?? 0, status));
    if (status === Status.Ok) this.sendStatus();
  }

  writeSongData(bytes: Uint8Array): void {
    const up = this.upload;
    const chunk = decodeDataChunk(bytes);
    if (!up || !chunk) return;
    if (chunk.offset !== up.received || chunk.data.length > this.maxChunk) {
      this.notify(encodeUploadProgress(Status.BadOffset, up.received));
      return;
    }
    if (up.received + chunk.data.length > up.data.length) {
      this.notify(encodeUploadProgress(Status.BadOffset, up.received));
      return;
    }
    up.data.set(chunk.data, up.received);
    up.received += chunk.data.length;
    if (up.received === up.data.length || up.received - up.lastProgress >= PROGRESS_EVERY_BYTES) {
      up.lastProgress = up.received;
      this.notify(encodeUploadProgress(Status.Ok, up.received));
    }
  }

  private execute(bytes: Uint8Array): StatusId {
    const cmd = decodeCommand(bytes);
    switch (cmd.op) {
      case Op.UploadBegin: {
        const free = new DataView(this.readInfo().buffer).getUint32(12, true);
        if (cmd.totalSize < HEADER_SIZE + 8 || cmd.totalSize > HEADER_SIZE + 8 * 0xffff) return Status.BadParam;
        if (cmd.totalSize > free) return Status.NoSpace;
        this.upload = { data: new Uint8Array(cmd.totalSize), received: 0, lastProgress: 0 };
        this.state = State.Uploading;
        return Status.Ok;
      }
      case Op.UploadEnd: {
        const up = this.upload;
        if (!up) return Status.BadState;
        this.upload = null;
        this.state = this.song ? State.Paused : State.NoSong;
        if (up.received !== up.data.length) return Status.BadState;
        try {
          const { header, events } = decodeSongBlob(up.data, this.numFrets);
          if (this.song?.header.songId === header.songId) this.unload();
          this.songs.set(header.songId, { header, events, size: up.data.length });
        } catch (err) {
          if (!(err instanceof FormatError)) throw err;
          return err.kind === 'crc' ? Status.CrcMismatch : Status.BadFormat;
        }
        return Status.Ok;
      }
      case Op.UploadAbort:
        if (this.upload) {
          this.upload = null;
          this.state = this.song ? State.Paused : State.NoSong;
        }
        return Status.Ok;
      case Op.ListSongs:
        for (const s of this.songs.values()) {
          this.notify(encodeSongEntry(s.header.songId, s.size, s.header.eventsCrc));
        }
        return Status.Ok;
      case Op.DeleteSong:
        if (!this.songs.delete(cmd.songId)) return Status.NotFound;
        if (this.song?.header.songId === cmd.songId) this.unload();
        return Status.Ok;
      case Op.Load: {
        if (this.upload) return Status.BadState;
        const cached = this.songs.get(cmd.songId);
        if (!cached) return Status.NotFound;
        this.song = cached;
        this.outcome = new Uint8Array(cached.events.length);
        this.loop = { on: false, startMs: 0, endMs: 0 };
        this.loopCount = 0;
        this.state = State.Paused;
        this.seekTo(0);
        return Status.Ok;
      }
      case Op.Play:
        if (!this.song || this.upload) return Status.BadState;
        if (this.state !== State.Paused) return Status.Ok;
        if (this.countIn.beats > 0) {
          this.countInLeftMs = this.countIn.beats * this.countIn.beatMs;
          this.state = State.CountIn;
        } else {
          this.state = State.Playing;
        }
        return Status.Ok;
      case Op.Pause:
        if (!this.song || this.upload) return Status.BadState;
        this.state = State.Paused;
        return Status.Ok;
      case Op.Seek:
        if (!this.song || this.upload) return Status.BadState;
        this.seekTo(Math.min(cmd.positionMs, this.song.header.durationMs));
        if (this.state === State.Waiting) this.state = State.Playing;
        return Status.Ok;
      case Op.SetTempo:
        if (cmd.percent < TEMPO_MIN || cmd.percent > TEMPO_MAX) return Status.BadParam;
        this.tempo = cmd.percent;
        return Status.Ok;
      case Op.SetLoop:
        if (cmd.enabled && cmd.startMs >= cmd.endMs) return Status.BadParam;
        this.loop = { on: cmd.enabled, startMs: cmd.startMs, endMs: cmd.endMs };
        this.loopCount = 0;
        return Status.Ok;
      case Op.SetMode:
        if (cmd.mode > Mode.Listen) return Status.BadParam;
        this.mode = cmd.mode as ModeId;
        if (this.state === State.Waiting) this.state = State.Playing;
        return Status.Ok;
      case Op.SetCountIn:
        if (cmd.beats > 0 && cmd.beatMs === 0) return Status.BadParam;
        this.countIn = { beats: cmd.beats, beatMs: cmd.beatMs };
        return Status.Ok;
      case Op.SetBrightness:
        this.brightness = cmd.level;
        return Status.Ok;
      case Op.SetPalette:
        if (cmd.paletteId >= PALETTES.length) return Status.BadParam;
        this.palette = cmd.paletteId;
        return Status.Ok;
      default:
        return Status.Ok; // GET_STATUS: the status follows every OK ack.
    }
  }

  private unload(): void {
    this.song = null;
    this.outcome = new Uint8Array(0);
    this.state = State.NoSong;
    this.positionMs = 0;
    this.flashes = [];
  }

  /** Moves the clock. Notes before the new position are no longer expected. */
  private seekTo(ms: number): void {
    const events = this.song!.events;
    this.positionMs = ms;
    this.flashes = [];
    this.cursor = events.length;
    events.forEach((e, i) => {
      const ahead = e.startMs >= ms;
      this.outcome[i] = ahead ? Pending : Skipped;
      if (ahead && i < this.cursor) this.cursor = i;
    });
  }

  private sendStatus(): void {
    this.lastStatusAt = this.clockMs;
    const next = this.song ? this.firstPending() : -1;
    this.notify(
      encodeStatus({
        state: this.state,
        mode: this.mode,
        tempo: this.tempo,
        flags: this.loop.on ? StatusFlag.LoopOn : 0,
        songId: this.song?.header.songId ?? 0,
        loopCount: this.loopCount,
        positionMs: this.positionMs,
        nextEvent: next >= 0 ? next : (this.song?.events.length ?? 0),
        deviceMs: this.clockMs,
      }),
    );
  }

  private flushResults(): void {
    while (this.resultQueue.length) {
      this.notify(encodeNoteResults(this.resultQueue.splice(0, MAX_RESULTS_PER_MSG)));
    }
  }

  // -- Song clock -----------------------------------------------------------

  /** Advances real time by `dtMs`. Call it from a timer or an animation frame. */
  advance(dtMs: number): void {
    // Take long gaps (a background tab, a test jumping ahead) in small steps
    // so that no note window or loop end is stepped over.
    while (dtMs > 0) {
      const step = Math.min(dtMs, 10);
      this.step(step);
      dtMs -= step;
    }
  }

  private step(dtMs: number): void {
    this.clockMs += dtMs;
    if (this.flashes.length) this.flashes = this.flashes.filter((f) => this.clockMs - f.startedAt < 400);
    const song = this.song;
    if (!song) return;
    const before = this.state;

    if (this.state === State.CountIn) {
      this.countInLeftMs -= dtMs;
      if (this.countInLeftMs <= 0) this.state = State.Playing;
    } else if (this.state === State.Playing || this.state === State.Waiting) {
      const rate = this.tempo / 100;
      let next = this.positionMs + dtMs * rate;
      this.state = State.Playing;

      if (this.mode === Mode.Wait) {
        const gate = this.firstPending();
        if (gate >= 0 && song.events[gate].startMs <= next) {
          next = song.events[gate].startMs;
          this.state = State.Waiting;
        }
      }
      this.positionMs = next;

      if (this.mode === Mode.Follow) {
        const window = HIT_WINDOW_MS * rate;
        this.expire((e) => e.startMs + window < this.positionMs);
      }

      if (this.loop.on && this.positionMs >= this.loop.endMs) {
        this.wrapLoop();
      } else if (this.positionMs >= song.header.durationMs) {
        this.positionMs = song.header.durationMs;
        if (this.mode === Mode.Follow) this.expire(() => true);
        this.state = State.Paused;
      }
    }

    this.flushResults();
    const running = this.state === State.Playing || this.state === State.Waiting || this.state === State.CountIn;
    if (this.state !== before || (running && this.clockMs - this.lastStatusAt >= STATUS_INTERVAL_MS)) {
      this.sendStatus();
    }
  }

  private wrapLoop(): void {
    const events = this.song!.events;
    const { startMs, endMs } = this.loop;
    if (this.mode === Mode.Follow) this.expire((e) => e.startMs < endMs);
    this.flushResults();
    this.loopCount++;
    this.positionMs = startMs;
    this.state = State.Playing;
    this.cursor = events.length;
    events.forEach((e, i) => {
      if (e.startMs >= startMs && e.startMs < endMs) {
        this.outcome[i] = Pending;
        if (i < this.cursor) this.cursor = i;
      }
    });
    this.sendStatus();
  }

  private firstPending(): number {
    const events = this.song!.events;
    while (this.cursor < events.length && this.outcome[this.cursor] !== Pending) this.cursor++;
    return this.cursor < events.length ? this.cursor : -1;
  }

  /** Marks pending notes from the cursor on as missed while `due` holds. */
  private expire(due: (e: NoteEvent) => boolean): void {
    const events = this.song!.events;
    for (let i = this.cursor; i < events.length && due(events[i]); i++) {
      if (this.outcome[i] === Pending) this.resolve(i, Result.Miss, 0, null);
    }
  }

  private resolve(index: number, result: ResultId, offsetMs: number, playedFret: number | null): void {
    const e = this.song!.events[index];
    this.outcome[index] = result;
    if (result !== Result.Wrong) {
      this.flashes.push({
        string: e.string,
        fret: e.fret,
        kind: result === Result.Hit ? 'hit' : 'miss',
        startedAt: this.clockMs,
      });
    }
    this.resultQueue.push({ eventIndex: index, result, playedFret, offsetMs });
  }

  // -- Player side ----------------------------------------------------------

  /**
   * A string was picked at a fret. On the real guitar this is the hex pickup
   * confirming a pitch on one string.
   */
  pluck(string: number, fret: number): void {
    const song = this.song;
    if (!song || this.mode === Mode.Listen) return;
    if (this.state !== State.Playing && this.state !== State.Waiting) return;
    const rate = this.tempo / 100;
    const window = HIT_WINDOW_MS * rate;
    const first = this.firstPending();
    if (first < 0) return;

    // Candidates are the pending notes close enough in time. In wait mode the
    // clock is held at the gate, so those are the notes of the current chord
    // (or the next note, picked just before the clock reaches it).
    let exact = -1;
    let sameString = -1;
    for (let i = first; i < song.events.length; i++) {
      const e = song.events[i];
      if (e.startMs - this.positionMs > window) break;
      if (this.outcome[i] !== Pending || e.string !== string) continue;
      if (e.fret === fret) {
        exact = i;
        break;
      }
      if (sameString < 0) sameString = i;
    }

    if (exact >= 0) {
      const offset = this.mode === Mode.Wait ? 0 : (this.positionMs - song.events[exact].startMs) / rate;
      this.resolve(exact, Result.Hit, offset, null);
    } else if (sameString >= 0) {
      // A wrong fret is reported but never closes the event: the note stays
      // expected until it is hit or (in follow mode) its window passes.
      this.flashes.push({ string, fret, kind: 'wrong', startedAt: this.clockMs });
      const offset = this.mode === Mode.Wait ? 0 : (this.positionMs - song.events[sameString].startMs) / rate;
      this.resultQueue.push({ eventIndex: sameString, result: Result.Wrong, playedFret: fret, offsetMs: offset });
    }
    this.flushResults();
  }

  // -- LEDs -----------------------------------------------------------------

  /** Logical LED index from docs/spec/pin-map.md, or -1 if that fret has no LED. */
  ledIndex(string: number, fret: number): number {
    return fret > this.numFrets ? -1 : (string - 1) * (this.numFrets + 1) + fret;
  }

  /**
   * The current LED frame as RGB triples in logical index order. Values are
   * scaled by SET_BRIGHTNESS only; the firmware's hard brightness cap is a
   * power-safety limit and is not applied to this on-screen copy.
   */
  ledFrame(): Uint8Array {
    const frame = new Uint8Array(STRING_COUNT * (this.numFrets + 1) * 3);
    const song = this.song;
    if (!song || this.state === State.NoSong || this.state === State.Uploading) return frame;
    const pal = PALETTES[this.palette];
    const gain = this.brightness / 255;
    const put = (string: number, fret: number, color: Rgb, level: number, replace = false) => {
      const led = this.ledIndex(string, fret);
      if (led < 0) return;
      const scale = Math.max(0, Math.min(1, level)) * gain;
      for (let c = 0; c < 3; c++) {
        const value = Math.round(color[c] * scale);
        frame[led * 3 + c] = replace ? value : Math.max(frame[led * 3 + c], value);
      }
    };
    const pos = this.positionMs;
    const events = song.events;
    const horizon = pos + LOOKAHEAD_MS * (this.tempo / 100);
    const limit = this.loop.on ? this.loop.endMs : Infinity;
    const upcomingLevel = (startMs: number) => 0.6 - 0.5 * Math.min(1, (startMs - pos) / (horizon - pos));

    if (this.mode === Mode.Listen) {
      // Demo: light each note for as long as it sounds, with the next ones dimmed.
      for (const e of events) {
        if (e.startMs > horizon || e.startMs >= limit) break;
        if (e.startMs <= pos) {
          if (pos < e.startMs + Math.max(e.durationMs, 120)) put(e.string, e.fret, this.noteColor(e, pal), this.motion(e));
        } else {
          put(e.string, e.fret, pal.upcoming, upcomingLevel(e.startMs));
        }
      }
    } else {
      const first = this.firstPending();
      const nextStart = first >= 0 && events[first].startMs < limit ? events[first].startMs : -1;
      // During the count-in the first target blinks once per beat.
      const blinkOff =
        this.state === State.CountIn && this.countInLeftMs % this.countIn.beatMs < this.countIn.beatMs / 2;
      for (let i = first; i >= 0 && i < events.length; i++) {
        const e = events[i];
        if (e.startMs > Math.max(horizon, nextStart) || e.startMs >= limit) break;
        if (this.outcome[i] !== Pending) continue;
        if (e.startMs === nextStart) put(e.string, e.fret, this.noteColor(e, pal), blinkOff ? 0 : this.motion(e));
        else put(e.string, e.fret, pal.upcoming, upcomingLevel(e.startMs));
      }
    }

    for (const f of this.flashes) {
      const age = this.clockMs - f.startedAt;
      if (f.kind === 'hit') {
        if (age < 150) put(f.string, f.fret, pal.hit, 1, true);
      } else if (f.kind === 'miss') {
        put(f.string, f.fret, pal.wrong, 1 - age / 400, true);
      } else if (age < 80 || (age >= 160 && age < 240)) {
        put(f.string, f.fret, pal.wrong, 1, true);
      }
    }
    return frame;
  }

  private noteColor(e: NoteEvent, pal: Palette): Rgb {
    return e.flags & Flag.Harmonic ? pal.harmonic : pal.next;
  }

  /** Tremolo pulses at about 8 Hz and palm mutes are dimmed. Other techniques wait for M5. */
  private motion(e: NoteEvent): number {
    const level = e.flags & Flag.PalmMute ? 0.4 : 1;
    if (!(e.flags & Flag.Tremolo)) return level;
    return level * (0.55 + 0.45 * Math.sin((this.clockMs / 1000) * 2 * Math.PI * 8));
  }

  // -- For tests and the simulated player (not part of the protocol) --------

  get debug() {
    return {
      state: this.state,
      mode: this.mode,
      positionMs: this.positionMs,
      tempo: this.tempo,
      loopCount: this.loopCount,
      clockMs: this.clockMs,
      events: this.song?.events ?? [],
      outcome: this.outcome,
      cachedSongIds: [...this.songs.keys()],
    };
  }

  /** True while event `index` is still expected. */
  isPending(index: number): boolean {
    return this.outcome[index] === Pending;
  }
}
