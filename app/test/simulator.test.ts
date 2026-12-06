import { beforeEach, describe, expect, test } from 'vitest';
import { GuitarClient, GuitarError } from '../src/device/client';
import { SimulatedPlayer } from '../src/device/simulatedPlayer';
import { HIT_WINDOW_MS, SimulatedGuitar } from '../src/device/simulator';
import { SimulatorLink } from '../src/device/simulatorLink';
import { encode, encodeSongBlob, type NoteEvent, type NoteResult, type StatusMsg } from '../src/protocol/codec';
import { Mode, Result, State, Status } from '../src/protocol/constants';
import { crc32 } from '../src/protocol/crc32';

const TUNING = [64, 59, 55, 50, 45, 40];
const note = (startMs: number, string: number, fret: number, durationMs = 400): NoteEvent => ({
  startMs,
  durationMs,
  string,
  fret,
  flags: 0,
});

// Four single notes one second apart, then a two-note chord.
const EVENTS = [note(1000, 6, 3), note(2000, 5, 2), note(3000, 4, 0), note(4000, 3, 2), note(5000, 2, 1), note(5000, 3, 0)];
const blobOf = (events: NoteEvent[], songId = 1, durationMs = 6000) =>
  encodeSongBlob({ songId, bpm: 120, durationMs, tuning: TUNING, capo: 0, events });
const BLOB = blobOf(EVENTS);

let guitar: SimulatedGuitar;
let client: GuitarClient;
let results: NoteResult[];
let statuses: StatusMsg[];

beforeEach(async () => {
  guitar = new SimulatedGuitar();
  client = new GuitarClient(new SimulatorLink(guitar, false));
  results = [];
  statuses = [];
  client.on('results', (r) => results.push(...r));
  client.on('status', (s) => statuses.push(s));
  await client.connect();
});

const open = async (blob = BLOB, id = 1) => client.openSong(id, blob, crc32(blob.subarray(32)));
const outcomes = () => results.map((r) => [r.eventIndex, r.result]);

describe('connection and upload', () => {
  test('connect reads info and the first status', () => {
    expect(client.info).toMatchObject({ protocolVersion: 1, numStrings: 6, numFrets: 22, maxChunk: 240 });
    expect(client.status).toMatchObject({ state: State.NoSong, songId: 0, tempo: 100 });
  });

  test('a song uploads in chunks, then loads paused at zero', async () => {
    const big = blobOf(Array.from({ length: 3000 }, (_, i) => note(i * 100, (i % 6) + 1, i % 20)), 2, 400000);
    const progress: number[] = [];
    expect(await client.openSong(2, big, crc32(big.subarray(32)), (f) => progress.push(f))).toEqual({ uploaded: true });
    expect(progress.length).toBeGreaterThan(3); // a 24 KB song reports every 4 KB
    expect(progress.at(-1)).toBe(1);
    expect(client.status).toMatchObject({ state: State.Paused, songId: 2, positionMs: 0, nextEvent: 0 });
    expect(guitar.debug.events).toHaveLength(3000);
  });

  test('a cached song is not uploaded twice, and a changed one is', async () => {
    expect((await open()).uploaded).toBe(true);
    expect((await open()).uploaded).toBe(false);
    const changed = blobOf([...EVENTS, note(5500, 1, 0)]);
    expect((await open(changed)).uploaded).toBe(true);
    expect(await client.listSongs()).toEqual([
      { type: 'song', songId: 1, size: changed.length, eventsCrc: crc32(changed.subarray(32)) },
    ]);
  });

  test('a corrupted upload is rejected and nothing is stored', async () => {
    const bad = BLOB.slice();
    bad[40] ^= 1;
    await expect(client.uploadSong(bad)).rejects.toMatchObject({ status: Status.CrcMismatch });
    expect(await client.listSongs()).toEqual([]);
    expect(client.status?.state).toBe(State.NoSong);
  });

  test('a song with a fret the neck does not have is rejected', async () => {
    await expect(client.uploadSong(blobOf([note(0, 1, 24)]))).rejects.toMatchObject({ status: Status.BadFormat });
  });

  test('a lost chunk makes the guitar report where to resume', () => {
    const notes: Uint8Array[] = [];
    guitar.notify = (b) => notes.push(b);
    guitar.writeControl(encode.uploadBegin(BLOB.length));
    guitar.writeSongData(encode.dataChunk(0, BLOB.subarray(0, 40)));
    guitar.writeSongData(encode.dataChunk(60, BLOB.subarray(60))); // bytes 40-59 went missing
    expect([...notes.at(-1)!]).toEqual([0x04, Status.BadOffset, 40, 0, 0, 0]);
    guitar.writeSongData(encode.dataChunk(40, BLOB.subarray(40)));
    expect([...notes.at(-1)!]).toEqual([0x04, Status.Ok, BLOB.length, 0, 0, 0]);
    guitar.writeControl(encode.uploadEnd());
    expect(guitar.debug.cachedSongIds).toEqual([1]);
  });

  test('commands that make no sense are refused', async () => {
    await expect(client.play()).rejects.toBeInstanceOf(GuitarError);
    await expect(client.play()).rejects.toMatchObject({ status: Status.BadState });
    await open();
    await expect(client.link.writeControl(Uint8Array.of(0x14, 200)).then(() => client.setLoop(500, 500))).rejects.toMatchObject({
      status: Status.BadParam,
    });
    expect(client.status?.tempo).toBe(100);
  });
});

describe('song clock', () => {
  beforeEach(async () => {
    await open();
    await client.setMode(Mode.Listen);
  });

  test('plays at the set tempo and pauses at the end', async () => {
    await client.play();
    guitar.advance(1000);
    expect(guitar.debug.positionMs).toBeCloseTo(1000);
    await client.setTempo(50);
    guitar.advance(1000);
    expect(guitar.debug.positionMs).toBeCloseTo(1500); // no jump, half speed from here
    await client.setTempo(150);
    guitar.advance(10000);
    expect(client.status).toMatchObject({ state: State.Paused, positionMs: 6000 });
    expect(results).toEqual([]); // listen mode never scores
  });

  test('status arrives about ten times a second with the guitar uptime', async () => {
    await client.play();
    statuses.length = 0;
    guitar.advance(1000);
    expect(statuses.length).toBeGreaterThanOrEqual(9);
    expect(statuses.length).toBeLessThanOrEqual(11);
    const [a, b] = [statuses[0], statuses.at(-1)!];
    expect(b.positionMs - a.positionMs).toBe(b.deviceMs - a.deviceMs);
  });

  test('pause freezes the clock and seek keeps the play state', async () => {
    await client.play();
    guitar.advance(500);
    await client.pause();
    guitar.advance(500);
    expect(guitar.debug.positionMs).toBeCloseTo(500);
    await client.seek(3500);
    expect(client.status).toMatchObject({ state: State.Paused, positionMs: 3500, nextEvent: 3 });
    await client.play();
    await client.seek(100);
    expect(client.status).toMatchObject({ state: State.Playing, positionMs: 100, nextEvent: 0 });
  });

  test('a loop wraps at its end and counts passes', async () => {
    await client.setLoop(1500, 3500);
    await client.seek(1500);
    await client.play();
    guitar.advance(2000 * 3 + 500);
    expect(client.status).toMatchObject({ loopCount: 3, flags: 1 });
    expect(guitar.debug.positionMs).toBeCloseTo(2000);
    await client.clearLoop();
    guitar.advance(6000);
    expect(client.status).toMatchObject({ state: State.Paused, positionMs: 6000, flags: 0, loopCount: 0 });
  });

  test('count-in delays the start by beats times beat length', async () => {
    await client.setCountIn(4, 500);
    await client.play();
    expect(client.status?.state).toBe(State.CountIn);
    guitar.advance(1990);
    expect(guitar.debug.positionMs).toBe(0);
    guitar.advance(20);
    expect(client.status?.state).toBe(State.Playing);
  });
});

describe('follow mode scoring', () => {
  beforeEach(async () => {
    await open();
    await client.play();
  });

  test('right note in the window is a hit with a signed offset', () => {
    guitar.advance(960);
    guitar.pluck(6, 3);
    guitar.advance(1100);
    guitar.pluck(5, 2);
    expect(results).toEqual([
      { eventIndex: 0, result: Result.Hit, playedFret: null, offsetMs: -40 },
      { eventIndex: 1, result: Result.Hit, playedFret: null, offsetMs: 60 },
    ]);
  });

  test('offsets are real milliseconds at any tempo', async () => {
    await client.setTempo(50);
    guitar.advance(2000 + 80); // song time 1040, 80 real ms late
    guitar.pluck(6, 3);
    expect(results[0]).toMatchObject({ result: Result.Hit, offsetMs: 80 });
  });

  test('a note nobody plays is a miss once the window has passed', () => {
    guitar.advance(1000 + HIT_WINDOW_MS - 5);
    expect(results).toEqual([]);
    guitar.advance(20);
    expect(outcomes()).toEqual([[0, Result.Miss]]);
    guitar.pluck(6, 3); // too late now
    expect(results).toHaveLength(1);
  });

  test('a wrong fret is reported but the note stays open until hit or missed', () => {
    guitar.advance(990);
    guitar.pluck(6, 5);
    expect(results).toEqual([{ eventIndex: 0, result: Result.Wrong, playedFret: 5, offsetMs: -10 }]);
    guitar.advance(40);
    guitar.pluck(6, 3); // corrected in time
    guitar.advance(970);
    guitar.pluck(5, 4);
    guitar.pluck(5, 1);
    guitar.advance(500); // never corrected
    expect(outcomes()).toEqual([
      [0, Result.Wrong],
      [0, Result.Hit],
      [1, Result.Wrong],
      [1, Result.Wrong],
      [1, Result.Miss],
    ]);
  });

  test('picking another string, or picking far from any note, reports nothing', () => {
    guitar.advance(500);
    guitar.pluck(6, 3); // 500 ms early
    guitar.advance(500);
    guitar.pluck(1, 3); // nothing expected on string 1
    expect(results).toEqual([]);
  });

  test('chord members are scored one by one', () => {
    guitar.advance(5000);
    guitar.pluck(3, 0);
    guitar.advance(6000);
    expect(outcomes()).toEqual([
      [0, Result.Miss],
      [1, Result.Miss],
      [2, Result.Miss],
      [3, Result.Miss],
      [5, Result.Hit],
      [4, Result.Miss],
    ]);
    expect(client.status).toMatchObject({ state: State.Paused, nextEvent: 6 });
  });

  test('each loop pass is scored afresh', async () => {
    await client.setLoop(500, 1500);
    await client.seek(500);
    for (let pass = 0; pass < 3; pass++) {
      guitar.advance(500);
      if (pass !== 1) guitar.pluck(6, 3);
      guitar.advance(500);
    }
    expect(outcomes()).toEqual([
      [0, Result.Hit],
      [0, Result.Miss],
      [0, Result.Hit],
    ]);
    expect(client.status?.loopCount).toBe(3);
  });
});

describe('wait mode', () => {
  beforeEach(async () => {
    await open();
    await client.setMode(Mode.Wait);
    await client.play();
  });

  test('the clock stops on each note until it is played', () => {
    guitar.advance(5000);
    expect(client.status).toMatchObject({ state: State.Waiting, positionMs: 1000, nextEvent: 0 });
    guitar.pluck(6, 9);
    guitar.pluck(6, 9);
    expect(guitar.debug.state).toBe(State.Waiting); // wrong notes do not release it
    guitar.pluck(6, 3);
    guitar.advance(500);
    expect(client.status?.state).toBe(State.Playing);
    expect(guitar.debug.positionMs).toBeCloseTo(1500);
    expect(outcomes()).toEqual([
      [0, Result.Wrong],
      [0, Result.Wrong],
      [0, Result.Hit],
    ]);
    expect(results.every((r) => r.offsetMs === 0)).toBe(true);
  });

  test('a chord needs every member before the clock moves on', async () => {
    await client.seek(4500);
    guitar.advance(2000);
    expect(guitar.debug.positionMs).toBe(5000);
    guitar.pluck(2, 1);
    guitar.advance(1000);
    expect(guitar.debug.positionMs).toBe(5000);
    guitar.pluck(3, 0);
    guitar.advance(2000);
    expect(client.status).toMatchObject({ state: State.Paused, positionMs: 6000 });
  });
});

describe('LEDs', () => {
  const led = (string: number, fret: number) => {
    const i = guitar.ledIndex(string, fret) * 3;
    return [...guitar.ledFrame().subarray(i, i + 3)];
  };

  beforeEach(async () => {
    await open();
  });

  test('the frame has one RGB triple per string and fret, all dark with nothing due', async () => {
    expect(guitar.ledFrame().length).toBe(6 * 23 * 3);
    await client.seek(5500);
    expect(guitar.ledFrame().some((v) => v > 0)).toBe(false);
  });

  test('next note is blue, upcoming notes are dimmer yellow, the rest is dark', async () => {
    await client.seek(900);
    expect(led(6, 3)).toEqual([0, 60, 255]);
    const upcoming = led(5, 2); // 1100 ms ahead
    expect(upcoming[0]).toBeGreaterThan(40);
    expect(upcoming[0]).toBeLessThan(153);
    expect(upcoming[2]).toBe(0);
    expect(led(4, 0)).toEqual([0, 0, 0]); // 2100 ms ahead, past the look-ahead
  });

  test('a hit flashes green for 150 ms, a wrong fret blinks red where it was played', async () => {
    await client.play();
    guitar.advance(1000);
    guitar.pluck(6, 3);
    guitar.advance(100);
    expect(led(6, 3)).toEqual([0, 255, 40]);
    guitar.advance(100);
    expect(led(6, 3)).toEqual([0, 0, 0]);
    guitar.advance(800);
    guitar.pluck(5, 7);
    guitar.advance(40);
    expect(led(5, 7)).toEqual([255, 0, 0]);
    guitar.advance(80);
    expect(led(5, 7)).toEqual([0, 0, 0]);
    guitar.advance(80);
    expect(led(5, 7)).toEqual([255, 0, 0]);
  });

  test('palette and brightness commands change the frame', async () => {
    await client.seek(1000);
    await client.setPalette(1);
    expect(led(6, 3)).toEqual([200, 200, 200]);
    await client.setBrightness(51);
    expect(led(6, 3)).toEqual([40, 40, 40]);
    await expect(client.setPalette(9)).rejects.toMatchObject({ status: Status.BadParam });
  });

  test('both members of a chord are next together', async () => {
    await client.seek(4900);
    expect(led(2, 1)).toEqual([0, 60, 255]);
    expect(led(3, 0)).toEqual([0, 60, 255]);
  });
});

describe('simulated player', () => {
  const run = (ms: number, player: SimulatedPlayer) => {
    for (let t = 0; t < ms; t += 5) {
      guitar.advance(5);
      player.tick();
    }
  };

  test('a perfect player hits every note in follow mode', async () => {
    const player = new SimulatedPlayer(guitar, { accuracy: 1, jitterMs: 60 });
    player.enabled = true;
    await open();
    await client.play();
    run(7000, player);
    expect(results.map((r) => r.result)).toEqual(Array(6).fill(Result.Hit));
    expect(Math.max(...results.map((r) => Math.abs(r.offsetMs)))).toBeLessThanOrEqual(65);
  });

  test('a sloppy player produces misses and wrong notes', async () => {
    const events = Array.from({ length: 200 }, (_, i) => note(500 + i * 250, (i % 6) + 1, 1 + (i % 12)));
    const blob = blobOf(events, 3, 51000);
    const player = new SimulatedPlayer(guitar, { accuracy: 0.6, seed: 5 });
    player.enabled = true;
    await open(blob, 3);
    await client.play();
    run(52000, player);
    const count = (r: number) => results.filter((x) => x.result === r).length;
    // Each note ends with exactly one hit or miss; wrong records come extra.
    expect(count(Result.Hit) + count(Result.Miss)).toBe(200);
    expect(count(Result.Hit)).toBeGreaterThan(90);
    expect(count(Result.Hit)).toBeLessThan(150);
    expect(count(Result.Miss)).toBeGreaterThan(10);
    expect(count(Result.Wrong)).toBeGreaterThan(10);
  });

  test('in wait mode the player gets through the whole song', async () => {
    const player = new SimulatedPlayer(guitar, { accuracy: 0.7, seed: 3, reactionMs: 200 });
    player.enabled = true;
    await open();
    await client.setMode(Mode.Wait);
    await client.play();
    run(20000, player);
    expect(client.status).toMatchObject({ state: State.Paused, positionMs: 6000 });
    expect(results.filter((r) => r.result === Result.Hit)).toHaveLength(6);
  });
});
