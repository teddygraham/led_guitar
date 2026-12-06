# Companion app

The app that feeds the guitar. It imports a tab, converts it to the note-event
list, uploads the whole song once, and from then on sends only transport
commands. It also contains a simulated guitar that speaks the same Bluetooth
messages, so everything here runs with no hardware.

Status: first version, built against the v1 draft spec in `docs/spec/`.
Nothing here has talked to real firmware yet.

## Run it

Needs Node 22 or newer.

```
cd app
npm install
npm run dev        # open the printed address in Chrome or Edge
npm test           # unit tests
npm run build      # type-check and build into dist/
```

The app opens connected to the simulated guitar with a short demo piece
loaded. Tick "Simulated player plays along" and press Play, or click the
fretboard to pick notes yourself.

## What it does

- **Import.** Guitar Pro (.gp3, .gp4, .gp5, .gpx, .gp) and MusicXML with a tab
  staff, parsed by [alphaTab](https://alphatab.net). Multi-track files ask
  which track. Repeats are unrolled and tempo changes are baked into
  millisecond times; tied notes become one longer note; a capo is added to
  the frets, as the spec requires.
- **Upload.** The song blob (32-byte header plus 8 bytes per note) goes up in
  chunks with the spec's flow control, and is skipped when the guitar already
  holds the same song.
- **Transport.** Play, pause, restart, back one bar, tempo 25% to 150%, loop
  any run of bars (drag across the bar strip), count-in.
- **Practice modes.** Follow (scored as the song plays), Wait (the song holds
  on each note until you play it), Listen (lights only).
- **Scores.** Hits, wrong notes and misses per run, average timing, a
  per-bar tint on the bar strip, a run history per song, and an option to
  raise the tempo 5% after each clean loop.
- **Simulated guitar.** Caches songs, keeps its own clock, scores picked
  notes, and renders the 138 LEDs with the spec's colors on a drawn neck.

## Why a web app first

The build plan left this open (desktop or web, Python or TypeScript). This is
a TypeScript web app because:

- The best open tab parser, alphaTab, is a JavaScript library that reads both
  Guitar Pro and MusicXML, so import needs no second language or server.
- Web Bluetooth lets the same page talk to the real guitar from Chrome or
  Edge on a laptop or an Android phone, with nothing to install.
- The protocol code and the simulator are plain TypeScript with no browser
  dependencies, so a later phone app (for example React Native or Capacitor)
  can reuse them.

Known limit: Web Bluetooth does not exist in Safari, or in any browser on
iPhone and iPad, so an iPhone needs a native app later
([browser support table](https://caniuse.com/web-bluetooth)).

## Layout

```
src/protocol/   wire format: constants, song blob, commands, notifications
src/song/       tab file -> Song (alphaTab), Song -> blob, demo piece
src/device/     link.ts            the four GATT characteristics as an interface
                simulator.ts       the simulated guitar ("firmware" in TypeScript)
                simulatorLink.ts   app <-> simulator, bytes only
                webBluetoothLink.ts app <-> real guitar (untested, no firmware yet)
                client.ts          the app's side: commands, acks, upload, status
                simulatedPlayer.ts a stand-in player that picks notes on the simulator
src/ui/         the page: library, neck, tab, bar strip, controls, scores
test/           unit tests; fixtures/ holds the spec's sample song
```

The app and the simulated guitar only exchange bytes through `GuitarLink`.
Swapping in the real guitar is a change of link, not of app code.

## Not done yet, and guesses

- **Real Bluetooth is untested.** `webBluetoothLink.ts` follows the spec and
  the Web Bluetooth API but has never met a device. Bench it at M3.
- **Timing windows and colors are the spec's guesses** (hit window of plus or
  minus 120 ms, 1.5 s look-ahead, palette values). M1 and M2 set real ones.
- **Techniques.** Bend, slide, legato, palm mute, harmonic and tremolo flags
  are sent. The simulator only animates tremolo (pulse), palm mute (dimmed)
  and harmonics (color). The rest waits for M5.
- **Dropped on import:** muted (x) notes, notes above the neck's last fret,
  grace-note timing detail, and anything that is not six-string tab. The app
  lists what it dropped under the song title.
- **Drift readout.** The footer compares the guitar's clock with the app's,
  for the M3 check. Against the simulator both clocks are the same computer,
  so it only proves the plumbing.
- The song library and history live in the browser's local storage, on one
  computer only.
