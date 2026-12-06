# app/ rules

Companion app: TypeScript, Vite, vitest. See README.md for what it does and
how it is laid out.

## Commands

```
npm install
npm test            # vitest, all unit tests (fast, no browser)
npm run typecheck   # tsc --noEmit
npm run build       # typecheck + vite build
npm run dev         # local dev server
```

Run `npm test` and `npm run typecheck` before every commit.

## Rules

- `docs/spec/` is the source of truth for the wire format. Every byte layout
  lives in `src/protocol/` and nowhere else. A protocol change is one commit
  that touches the spec, `src/protocol/`, the simulator, and the firmware.
  No generated protocol code until M1 passes.
- The app talks to a guitar only through `GuitarLink` (bytes in, bytes out).
  UI code must not call into `SimulatedGuitar` except to draw its LED frame
  and to pick notes on it. If the app needs to know something, the guitar
  must report it in a status or result message.
- The simulator stands in for firmware. Keep its behaviour to what the spec
  says; when the spec is silent, change the spec first, then the simulator.
- `src/protocol/`, `src/device/simulator.ts` and `src/device/client.ts` stay
  free of DOM and browser APIs so they run in Node tests and can move to a
  phone app.
- Only `src/song/convert.ts` imports alphaTab, and the UI loads it with a
  dynamic import. Do not import it from code that runs at page start.
- `test/fixtures/sample-song.json` and `.lgs` are copies of
  `docs/spec/examples/`. Recopy them when the spec's example changes; the
  codec test checks the encoder against them byte for byte.
- Mark unmeasured numbers as guesses in comments (timing windows, colors,
  chunk sizes).
- No CI and no extra tooling (linters, frameworks) before M1 passes.
