// Wires the page together: library, guitar connection, transport controls,
// scoring and the three canvases. All guitar state shown here comes from
// status and note-result messages; the page never reaches into the simulator
// except to draw its LEDs and to pick notes on it.

import { GuitarClient } from '../device/client';
import type { GuitarLink } from '../device/link';
import { SimulatedPlayer } from '../device/simulatedPlayer';
import { SimulatedGuitar } from '../device/simulator';
import { SimulatorLink } from '../device/simulatorLink';
import { bluetoothSupported, WebBluetoothLink } from '../device/webBluetoothLink';
import type { NoteResult, StatusMsg } from '../protocol/codec';
import { Mode, Result, State, StatusFlag, TEMPO_MAX, type ModeId } from '../protocol/constants';
import { crc32 } from '../protocol/crc32';
import { songToBlob } from '../song/blob';
import { DEMO_TEX } from '../song/demo';
import type { Song } from '../song/types';
import { FretboardView } from './fretboardView';
import { Library } from './library';
import { barAt, OverviewView, TabView, type TabState } from './tabView';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const MODE_NAMES = ['Follow', 'Wait', 'Listen'];

const library = new Library();
let client: GuitarClient | null = null;
let simulator: SimulatedGuitar | null = null;
let player: SimulatedPlayer | null = null;
let fretboard: FretboardView | null = null;

let song: Song | null = null;
let status: StatusMsg | null = null;
let loop: { startMs: number; endMs: number } | null = null;
const outcome = new Map<number, number>();
const slipped = new Set<number>();

/** Tally of one run, from Play until the song stops. */
const run = { active: false, hits: 0, wrong: 0, misses: 0, offsets: [] as number[] };
/** Results of the current loop pass, for the auto tempo raise. */
let pass = { hits: 0, bad: 0 };

const tabState = (): TabState => ({
  song,
  positionMs: Math.min(client?.positionMs() ?? 0, loop?.endMs ?? Infinity, song?.durationMs ?? 0),
  outcome,
  slipped,
  loop,
  nextEvent: status && song && status.nextEvent < song.events.length ? status.nextEvent : -1,
});

const tabView = new TabView($<HTMLCanvasElement>('tab'), tabState, (ms) => void seek(ms));
const overview = new OverviewView($<HTMLCanvasElement>('overview'), tabState, {
  onSeek: (ms) => void seek(ms),
  onLoop: (startMs, endMs) => void setLoop(startMs, endMs),
});

// -- Small helpers ----------------------------------------------------------

let toastTimer = 0;
function toast(message: string, kind: 'error' | 'info' = 'error'): void {
  const el = $('toast');
  el.textContent = message;
  el.className = kind === 'info' ? 'toast info' : 'toast';
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 6000);
}

/** Runs a guitar command and shows any failure instead of losing it. */
async function guard(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const isRunning = () =>
  !!status && (status.state === State.Playing || status.state === State.Waiting || status.state === State.CountIn);

// -- Connection -------------------------------------------------------------

async function connect(link: GuitarLink): Promise<void> {
  const chip = $('connection');
  chip.textContent = 'Connecting';
  chip.className = 'chip';
  const next = new GuitarClient(link);
  next.on('status', onStatus);
  next.on('results', onResults);
  next.on('disconnect', () => {
    if (client !== next) return;
    chip.textContent = 'Disconnected';
    chip.className = 'chip bad';
    client = null;
    status = null;
    updateControls();
  });
  await next.connect();
  const old = client;
  client = next;
  await old?.disconnect();
  status = next.status;
  chip.textContent = link.simulated ? 'Simulated guitar' : `Connected to ${link.name}`;
  chip.className = 'chip ok';
  $('sim-panel').hidden = !link.simulated;
  $('fretboard-note').textContent = link.simulated ? '' : 'The lights are on the guitar itself. This neck only shows the simulator.';
  await pushSettings();
  if (song) await openSong(song);
  updateControls();
}

async function connectSimulator(): Promise<void> {
  simulator = new SimulatedGuitar();
  player = new SimulatedPlayer(simulator);
  player.enabled = $<HTMLInputElement>('auto-player').checked;
  player.options.accuracy = Number($<HTMLInputElement>('accuracy').value) / 100;
  const guitar = simulator;
  fretboard = new FretboardView($<HTMLCanvasElement>('fretboard'), guitar.numFrets, (string, fret) =>
    guitar.pluck(string, fret),
  );
  await connect(new SimulatorLink(guitar, true, () => player?.tick()));
}

/** Sends the settings the guitar keeps across songs, so it matches the controls. */
async function pushSettings(): Promise<void> {
  if (!client) return;
  await client.setTempo(Number($<HTMLInputElement>('tempo').value));
  await client.setMode(currentMode());
  await client.setPalette(Number($<HTMLSelectElement>('palette').value));
  await client.setBrightness(Number($<HTMLInputElement>('brightness').value));
  await pushCountIn();
}

/** The count-in beat length is real time, so it follows the tempo setting. */
async function pushCountIn(): Promise<void> {
  if (!client) return;
  const beats = Number($<HTMLSelectElement>('count-in').value);
  const tempo = Number($<HTMLInputElement>('tempo').value);
  const beatMs = 60000 / (song?.bpm ?? 120) / (tempo / 100);
  await client.setCountIn(beats, beatMs);
}

const currentMode = () => Number(document.querySelector<HTMLElement>('#mode .on')!.dataset.mode) as ModeId;

// -- Songs ------------------------------------------------------------------

async function openSong(next: Song): Promise<void> {
  song = next;
  loop = null;
  resetScores();
  library.markOpened(next.id);
  $('song-title').textContent = next.artist ? `${next.title} · ${next.artist}` : next.title;
  $('song-meta').textContent =
    `${next.trackName} · ${next.events.length} notes · ${next.bars.length} bars · ${Math.round(next.bpm)} bpm · ${clock(next.durationMs)}` +
    (next.capo ? ` · capo ${next.capo}` : '');
  $('warnings').replaceChildren(
    ...next.warnings.map((w) => Object.assign(document.createElement('li'), { textContent: w })),
  );
  renderLibrary();
  renderHistory();
  if (!client) return updateControls();

  const blob = songToBlob(next);
  const upload = $('upload');
  const bar = $<HTMLProgressElement>('upload-bar');
  await guard(async () => {
    const { uploaded } = await client!.openSong(next.id, blob, crc32(blob.subarray(32)), (fraction) => {
      upload.hidden = false;
      $('upload-label').textContent = `Uploading ${(blob.length / 1024).toFixed(1)} KB`;
      bar.value = fraction;
    });
    $('upload-label').textContent = uploaded ? 'Uploaded to the guitar' : 'Already on the guitar';
    bar.value = 1;
    upload.hidden = false;
    await pushCountIn();
  });
  updateControls();
}

function renderLibrary(): void {
  const list = $('library');
  list.replaceChildren(
    ...library.songs.map((s) => {
      const li = document.createElement('li');
      if (s.id === song?.id) li.className = 'on';
      const open = document.createElement('button');
      open.className = 'open';
      open.append(
        Object.assign(document.createElement('b'), { textContent: s.title }),
        Object.assign(document.createElement('span'), {
          textContent: [s.artist, s.trackName, clock(s.durationMs)].filter(Boolean).join(' · '),
        }),
      );
      open.onclick = () => void openSong(s);
      const remove = document.createElement('button');
      remove.className = 'remove';
      remove.textContent = 'Remove';
      remove.onclick = () => {
        // First click arms the button, second one removes.
        if (!remove.classList.contains('sure')) {
          remove.classList.add('sure');
          remove.textContent = 'Really?';
          setTimeout(() => {
            remove.classList.remove('sure');
            remove.textContent = 'Remove';
          }, 3000);
          return;
        }
        library.remove(s.id);
        void guard(async () => client?.deleteSong(s.id).catch(() => {}));
        if (song?.id === s.id) {
          song = null;
          $('song-title').textContent = 'No song';
          $('song-meta').textContent = '';
          $('upload').hidden = true;
        }
        renderLibrary();
        updateControls();
      };
      li.append(open, remove);
      return li;
    }),
  );
}

async function importFile(file: File): Promise<void> {
  try {
    // The tab parser is large, so it is only loaded when a file is imported.
    const convert = await import('../song/convert');
    const score = convert.parseTabFile(new Uint8Array(await file.arrayBuffer()));
    const usable = convert.listTracks(score).filter((t) => t.usable);
    if (usable.length === 0) throw new Error('That file has no six-string guitar tab in it.');
    let track = usable[0].index;
    if (usable.length > 1) {
      const picked = await pickTrack(file.name, usable);
      if (picked < 0) return;
      track = picked;
    }
    const imported = convert.scoreToSong(score, track, library.newId(), client?.info?.numFrets ?? 22);
    if (imported.title === 'Untitled') imported.title = file.name.replace(/\.[^.]+$/, '');
    library.add(imported);
    await openSong(imported);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    toast(`Could not import ${file.name}. ${reason}`);
  }
}

function pickTrack(fileName: string, tracks: { index: number; name: string }[]): Promise<number> {
  const dialog = $<HTMLDialogElement>('track-dialog');
  const select = $<HTMLSelectElement>('track-select');
  $('track-file').textContent = fileName;
  select.replaceChildren(...tracks.map((t) => new Option(t.name, String(t.index))));
  select.selectedIndex = 0;
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue === 'ok' ? Number(select.value) : -1);
  });
}

// -- Transport --------------------------------------------------------------

async function togglePlay(): Promise<void> {
  if (!client || !song || !status) return;
  await guard(async () => {
    if (isRunning()) return client!.pause();
    // At the end of the song, Play starts over.
    if (status!.positionMs >= song!.durationMs) await seek(loop?.startMs ?? 0);
    startRun();
    await client!.play();
  });
}

async function seek(ms: number): Promise<void> {
  if (!client || !song) return;
  outcome.clear();
  slipped.clear();
  pass = { hits: 0, bad: 0 };
  await guard(() => client!.seek(ms));
}

async function setLoop(startMs: number, endMs: number): Promise<void> {
  if (!client || !song) return;
  loop = { startMs, endMs };
  await guard(async () => {
    await client!.setLoop(startMs, endMs);
    await seek(startMs);
  });
  updateControls();
}

async function clearLoop(): Promise<void> {
  loop = null;
  await guard(async () => client?.clearLoop());
  updateControls();
}

async function setTempo(percent: number): Promise<void> {
  const slider = $<HTMLInputElement>('tempo');
  slider.value = String(percent);
  $('tempo-value').textContent = `${slider.value}%`;
  await guard(async () => {
    await client?.setTempo(Number(slider.value));
    await pushCountIn();
  });
}

// -- Scores -----------------------------------------------------------------

function resetScores(): void {
  outcome.clear();
  slipped.clear();
  Object.assign(run, { active: false, hits: 0, wrong: 0, misses: 0, offsets: [] });
  pass = { hits: 0, bad: 0 };
  renderScore();
}

function startRun(): void {
  Object.assign(run, { active: true, hits: 0, wrong: 0, misses: 0, offsets: [] });
  renderScore();
}

function finishRun(): void {
  if (!run.active || !song || !status) return;
  run.active = false;
  if (run.hits + run.wrong + run.misses === 0) return;
  library.addRun(song.id, {
    at: Date.now(),
    mode: status.mode,
    tempo: status.tempo,
    hits: run.hits,
    wrong: run.wrong,
    misses: run.misses,
  });
  renderHistory();
}

/**
 * Every scored note ends with one hit or miss; wrong-note records may come
 * before it. A note counts as "wrong" if it had any wrong record, as "hit"
 * only if it was hit cleanly, and as "missed" if nothing was played.
 */
function onResults(results: NoteResult[]): void {
  for (const r of results) {
    const hadSlip = slipped.has(r.eventIndex);
    if (r.result === Result.Wrong) {
      if (!hadSlip) {
        slipped.add(r.eventIndex);
        run.wrong++;
        pass.bad++;
      }
    } else if (!hadSlip) {
      if (r.result === Result.Hit) {
        run.hits++;
        pass.hits++;
        if (status?.mode === Mode.Follow) run.offsets.push(r.offsetMs);
      } else {
        run.misses++;
        pass.bad++;
      }
    }
    outcome.set(r.eventIndex, r.result);
  }
  renderScore();
}

function onStatus(next: StatusMsg): void {
  const previous = status;
  status = next;
  if (previous && next.loopCount > previous.loopCount) onLoopPass();
  const wasRunning =
    !!previous && (previous.state === State.Playing || previous.state === State.Waiting || previous.state === State.CountIn);
  if (wasRunning && !isRunning()) finishRun();
  if (!previous || previous.state !== next.state || previous.flags !== next.flags) updateControls();
}

/** A loop pass just ended: clear its notes for the next pass, and maybe speed up. */
function onLoopPass(): void {
  if (!song || !loop) return;
  const expected = song.events.filter((e) => e.startMs >= loop!.startMs && e.startMs < loop!.endMs).length;
  const clean = status?.mode !== Mode.Listen && expected > 0 && pass.bad === 0 && pass.hits >= expected;
  pass = { hits: 0, bad: 0 };
  song.events.forEach((e, i) => {
    if (e.startMs >= loop!.startMs && e.startMs < loop!.endMs) {
      outcome.delete(i);
      slipped.delete(i);
    }
  });
  const tempo = Number($<HTMLInputElement>('tempo').value);
  if (clean && $<HTMLInputElement>('auto-tempo').checked && tempo < TEMPO_MAX) {
    void setTempo(Math.min(TEMPO_MAX, tempo + 5));
    toast(`Clean loop. Tempo is now ${Math.min(TEMPO_MAX, tempo + 5)}%.`, 'info');
  }
}

function renderScore(): void {
  const total = run.hits + run.wrong + run.misses;
  $('s-accuracy').textContent = total ? `${Math.round((run.hits / total) * 100)}%` : '–';
  $('s-hits').textContent = String(run.hits);
  $('s-wrong').textContent = String(run.wrong);
  $('s-miss').textContent = String(run.misses);
  $('run-label').textContent = run.active ? 'This run' : total ? 'Last run' : '';
  const n = run.offsets.length;
  if (n >= 3) {
    const mean = run.offsets.reduce((a, b) => a + b, 0) / n;
    const spread = run.offsets.reduce((a, b) => a + Math.abs(b), 0) / n;
    const lean = Math.abs(mean) < 8 ? 'on the beat' : mean < 0 ? `${Math.round(-mean)} ms early` : `${Math.round(mean)} ms late`;
    $('s-timing').textContent = `Timing: ${lean} on average, typically within ${Math.round(spread)} ms.`;
  } else {
    $('s-timing').textContent = 'Timing shows here once you hit a few notes in Follow mode.';
  }
}

function renderHistory(): void {
  const runs = song ? library.runs(song.id) : [];
  const list = $('history');
  if (runs.length === 0) {
    list.replaceChildren(Object.assign(document.createElement('li'), { textContent: 'No runs yet.' }));
    return;
  }
  list.replaceChildren(
    ...runs.slice(0, 8).map((r) => {
      const li = document.createElement('li');
      const total = r.hits + r.wrong + r.misses;
      const when = new Date(r.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      li.append(
        Object.assign(document.createElement('span'), { textContent: `${when} · ${MODE_NAMES[r.mode]} · ${r.tempo}%` }),
        Object.assign(document.createElement('b'), { textContent: `${Math.round((r.hits / total) * 100)}% of ${total}` }),
      );
      return li;
    }),
  );
}

// -- Controls ---------------------------------------------------------------

function updateControls(): void {
  const ready = !!client && !!song && !!status && status.songId === song.id;
  $<HTMLButtonElement>('play').disabled = !ready;
  $<HTMLButtonElement>('restart').disabled = !ready;
  $<HTMLButtonElement>('back-bar').disabled = !ready;
  $('play').textContent = isRunning() ? 'Pause' : 'Play';
  const looping = !!loop && !!status && (status.flags & StatusFlag.LoopOn) !== 0;
  $('loop-clear').hidden = !loop;
  if (loop && song) {
    const from = song.bars[barAt(song.bars, loop.startMs)].number;
    const to = song.bars[barAt(song.bars, loop.endMs - 1)].number;
    $('loop-label').textContent = looping ? (from === to ? `Looping bar ${from}` : `Looping bars ${from} to ${to}`) : '';
  } else {
    $('loop-label').textContent = '';
  }
}

$('play').onclick = () => void togglePlay();
$('restart').onclick = () => void seek(loop?.startMs ?? 0);
$('back-bar').onclick = () => {
  if (!song || !client) return;
  const position = client.positionMs();
  const index = barAt(song.bars, position);
  // Near the start of a bar, go to the one before it.
  const target = position - song.bars[index].startMs < 300 && index > 0 ? index - 1 : index;
  void seek(Math.max(song.bars[target].startMs, loop?.startMs ?? 0));
};
$('loop-clear').onclick = () => void clearLoop();
$<HTMLInputElement>('tempo').oninput = (ev) => void setTempo(Number((ev.target as HTMLInputElement).value));
$<HTMLSelectElement>('count-in').onchange = () => void guard(pushCountIn);
$<HTMLSelectElement>('palette').onchange = (ev) =>
  void guard(async () => client?.setPalette(Number((ev.target as HTMLSelectElement).value)));
$<HTMLInputElement>('brightness').oninput = (ev) =>
  void guard(async () => client?.setBrightness(Number((ev.target as HTMLInputElement).value)));
document.querySelectorAll<HTMLButtonElement>('#mode button').forEach((button) => {
  button.onclick = () => {
    document.querySelector('#mode .on')?.classList.remove('on');
    button.classList.add('on');
    void guard(async () => client?.setMode(currentMode()));
  };
});
$<HTMLInputElement>('auto-player').onchange = (ev) => {
  if (player) player.enabled = (ev.target as HTMLInputElement).checked;
};
$<HTMLInputElement>('accuracy').oninput = (ev) => {
  const value = Number((ev.target as HTMLInputElement).value);
  $('accuracy-value').textContent = `${value}%`;
  if (player) player.options.accuracy = value / 100;
};

$('import').onclick = () => $<HTMLInputElement>('file').click();
$<HTMLInputElement>('file').onchange = (ev) => {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) void importFile(file);
};
window.addEventListener('dragover', (ev) => ev.preventDefault());
window.addEventListener('drop', (ev) => {
  ev.preventDefault();
  const file = ev.dataTransfer?.files[0];
  if (file) void importFile(file);
});
window.addEventListener('keydown', (ev) => {
  const target = ev.target as HTMLElement;
  if (ev.code !== 'Space' || ['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA'].includes(target.tagName)) return;
  ev.preventDefault();
  void togglePlay();
});

const bluetoothButton = $<HTMLButtonElement>('bt-connect');
if (!bluetoothSupported()) {
  bluetoothButton.disabled = true;
  bluetoothButton.title = 'This browser has no Web Bluetooth. Use Chrome or Edge on a computer or Android phone.';
}
bluetoothButton.onclick = () =>
  void guard(async () => {
    try {
      await connect(new WebBluetoothLink());
    } catch (err) {
      // Closing the browser's device picker is not an error worth showing.
      if (err instanceof DOMException && err.name === 'NotFoundError') return;
      throw err;
    }
  });

// -- Frame loop -------------------------------------------------------------

function frame(): void {
  tabView.draw();
  overview.draw();
  fretboard?.draw(client?.link.simulated && simulator ? simulator.ledFrame() : null);
  if (song) $('time').textContent = `${clock(tabState().positionMs)} / ${clock(song.durationMs)}`;
  const drift = client?.clockDrift();
  $('footer').textContent =
    drift && drift.overMs > 5000
      ? `Guitar clock against this app: ${drift.driftMs >= 0 ? '+' : ''}${Math.round(drift.driftMs)} ms over ${clock(drift.overMs)}.`
      : '';
  requestAnimationFrame(frame);
}

async function start(): Promise<void> {
  if (library.songs.length === 0) {
    // First visit: seed the library with the built-in practice piece.
    const convert = await import('../song/convert');
    library.add(convert.scoreToSong(convert.parseAlphaTex(DEMO_TEX), 0, library.newId()));
  }
  renderLibrary();
  renderScore();
  renderHistory();
  requestAnimationFrame(frame);
  await guard(connectSimulator);
  const songs = library.songs;
  const first = songs.find((s) => s.id === library.lastOpened) ?? songs[0];
  if (first) await openSong(first);
}

void start();
