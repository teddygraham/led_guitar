// The app's side of the protocol: turns method calls into command bytes,
// waits for each ACK, uploads songs with flow control, and decodes what the
// guitar reports. Works the same over the simulator and Web Bluetooth.

import {
  decodeInfo,
  decodeNotification,
  encode,
  type DeviceInfo,
  type NoteResult,
  type SongEntryMsg,
  type StatusMsg,
  type UploadProgressMsg,
} from '../protocol/codec';
import {
  PROTOCOL_VERSION,
  State,
  Status,
  STATUS_NAMES,
  TEMPO_MAX,
  TEMPO_MIN,
  type ModeId,
} from '../protocol/constants';
import type { GuitarLink } from './link';

const ACK_TIMEOUT_MS = 3000;
const PROGRESS_TIMEOUT_MS = 5000;
/** Never run further than this ahead of the guitar's last progress report (spec guess). */
const MAX_UNACKED_BYTES = 8192;

export class GuitarError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

interface Listeners {
  status: (status: StatusMsg) => void;
  results: (results: NoteResult[]) => void;
  disconnect: () => void;
}

export class GuitarClient {
  info: DeviceInfo | null = null;
  status: StatusMsg | null = null;
  /** performance.now() when `status` arrived. */
  private statusAt = 0;
  /** First status of this connection, the baseline for the drift readout. */
  private clockBase: { deviceMs: number; appMs: number } | null = null;

  private listeners: { [K in keyof Listeners]: Set<Listeners[K]> } = {
    status: new Set(),
    results: new Set(),
    disconnect: new Set(),
  };
  private ackWaiter: { opcode: number; resolve: (status: number) => void } | null = null;
  private progressWaiter: ((msg: UploadProgressMsg) => void) | null = null;
  private lastProgress: UploadProgressMsg | null = null;
  private songEntries: SongEntryMsg[] = [];
  /** Commands go out one at a time, each after the previous ACK. */
  private queue: Promise<unknown> = Promise.resolve();
  private unsubscribe: (() => void)[] = [];

  constructor(readonly link: GuitarLink) {}

  async connect(): Promise<void> {
    await this.link.connect();
    this.unsubscribe = [
      this.link.onNotification((bytes) => this.handle(bytes)),
      this.link.onDisconnect(() => this.listeners.disconnect.forEach((l) => l())),
    ];
    this.info = decodeInfo(await this.link.readInfo());
    if (this.info.protocolVersion !== PROTOCOL_VERSION) {
      throw new GuitarError(
        `The guitar speaks protocol version ${this.info.protocolVersion}, and this app speaks ${PROTOCOL_VERSION}.`,
      );
    }
    await this.command(encode.getStatus());
  }

  async disconnect(): Promise<void> {
    this.unsubscribe.forEach((u) => u());
    await this.link.disconnect();
  }

  on<K extends keyof Listeners>(event: K, listener: Listeners[K]): () => void {
    this.listeners[event].add(listener);
    return () => this.listeners[event].delete(listener);
  }

  private handle(bytes: Uint8Array): void {
    const msg = decodeNotification(bytes);
    if (!msg) return;
    switch (msg.type) {
      case 'status':
        this.status = msg;
        this.statusAt = performance.now();
        this.clockBase ??= { deviceMs: msg.deviceMs, appMs: this.statusAt };
        this.listeners.status.forEach((l) => l(msg));
        break;
      case 'results':
        this.listeners.results.forEach((l) => l(msg.results));
        break;
      case 'ack':
        if (this.ackWaiter?.opcode === msg.opcode) {
          const waiter = this.ackWaiter;
          this.ackWaiter = null;
          waiter.resolve(msg.status);
        }
        break;
      case 'progress':
        this.lastProgress = msg;
        this.progressWaiter?.(msg);
        break;
      case 'song':
        this.songEntries.push(msg);
        break;
    }
  }

  /** Sends one command and resolves on its OK ack; rejects on any other status. */
  private command(bytes: Uint8Array): Promise<void> {
    const run = async () => {
      const status = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.ackWaiter = null;
          reject(new GuitarError('The guitar did not answer.'));
        }, ACK_TIMEOUT_MS);
        this.ackWaiter = {
          opcode: bytes[0],
          resolve: (s) => {
            clearTimeout(timer);
            resolve(s);
          },
        };
        this.link.writeControl(bytes).catch((err) => {
          clearTimeout(timer);
          this.ackWaiter = null;
          reject(err);
        });
      });
      if (status !== Status.Ok) {
        throw new GuitarError(`The guitar refused the command: ${STATUS_NAMES[status] ?? `status ${status}`}.`, status);
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  // -- Songs ----------------------------------------------------------------

  async listSongs(): Promise<SongEntryMsg[]> {
    this.songEntries = [];
    await this.command(encode.listSongs());
    return this.songEntries;
  }

  deleteSong(songId: number): Promise<void> {
    return this.command(encode.deleteSong(songId));
  }

  /** Uploads a whole song blob. `onProgress` gets a fraction from 0 to 1. */
  async uploadSong(blob: Uint8Array, onProgress: (fraction: number) => void = () => {}): Promise<void> {
    const info = this.requireInfo();
    if (blob.length > info.maxSongBytes) throw new GuitarError('That song is too big for the guitar.');
    this.lastProgress = null;
    await this.command(encode.uploadBegin(blob.length));
    try {
      let offset = 0;
      let confirmed = 0;
      while (confirmed < blob.length) {
        const report = this.lastProgress as UploadProgressMsg | null;
        this.lastProgress = null;
        if (report) {
          confirmed = report.bytesReceived;
          onProgress(confirmed / blob.length);
          // BAD_OFFSET means a chunk was lost: resume from where the guitar is.
          if (report.status !== Status.Ok) offset = confirmed;
          continue;
        }
        if (offset < blob.length && offset - confirmed < MAX_UNACKED_BYTES) {
          const end = Math.min(blob.length, offset + info.maxChunk);
          await this.link.writeSongData(encode.dataChunk(offset, blob.subarray(offset, end)));
          offset = end;
        } else {
          await this.waitForProgress();
        }
      }
      await this.command(encode.uploadEnd());
    } catch (err) {
      await this.command(encode.uploadAbort()).catch(() => {});
      throw err;
    }
  }

  private waitForProgress(): Promise<void> {
    if (this.lastProgress) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.progressWaiter = null;
        reject(new GuitarError('The upload stalled.'));
      }, PROGRESS_TIMEOUT_MS);
      this.progressWaiter = () => {
        clearTimeout(timer);
        this.progressWaiter = null;
        resolve();
      };
    });
  }

  /**
   * Makes `blob` the current song, uploading it only if the guitar does not
   * already hold the same bytes under that id.
   */
  async openSong(
    songId: number,
    blob: Uint8Array,
    eventsCrc: number,
    onProgress?: (fraction: number) => void,
  ): Promise<{ uploaded: boolean }> {
    const cached = (await this.listSongs()).find((s) => s.songId === songId);
    const uploaded = !cached || cached.size !== blob.length || cached.eventsCrc !== eventsCrc;
    if (uploaded) await this.uploadSong(blob, onProgress);
    await this.command(encode.load(songId));
    return { uploaded };
  }

  // -- Transport ------------------------------------------------------------

  play = () => this.command(encode.play());
  pause = () => this.command(encode.pause());
  seek = (ms: number) => this.command(encode.seek(ms));
  setTempo = (percent: number) =>
    this.command(encode.setTempo(Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(percent)))));
  setLoop = (startMs: number, endMs: number) => this.command(encode.setLoop(true, startMs, endMs));
  clearLoop = () => this.command(encode.setLoop(false, 0, 0));
  setMode = (mode: ModeId) => this.command(encode.setMode(mode));
  setCountIn = (beats: number, beatMs: number) => this.command(encode.setCountIn(beats, beatMs));
  setBrightness = (level: number) => this.command(encode.setBrightness(level));
  setPalette = (id: number) => this.command(encode.setPalette(id));

  /** Song position right now, extrapolated from the last status report. */
  positionMs(now = performance.now()): number {
    const s = this.status;
    if (!s) return 0;
    if (s.state !== State.Playing) return s.positionMs;
    return s.positionMs + (now - this.statusAt) * (s.tempo / 100);
  }

  /**
   * How far the guitar's clock has moved against the app's since connecting,
   * in ms (positive: guitar fast). Each reading includes Bluetooth delivery
   * jitter, so only the trend over minutes means anything.
   */
  clockDrift(): { driftMs: number; overMs: number } | null {
    if (!this.status || !this.clockBase) return null;
    const overMs = this.statusAt - this.clockBase.appMs;
    return { driftMs: this.status.deviceMs - this.clockBase.deviceMs - overMs, overMs };
  }

  private requireInfo(): DeviceInfo {
    if (!this.info) throw new GuitarError('Not connected to the guitar.');
    return this.info;
  }
}
