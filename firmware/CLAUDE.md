# firmware/

ESP32-S3 firmware: note checker, LED engine, song clock, BLE service.
Implements `docs/spec/`. Board: ESP32-S3-DevKitC-1 on the bench.

## Layout

```
platformio.ini        board and build settings (skeleton, not built yet)
src/                  device entry point and drivers
lib/note_checker/     portable C++ DSP core, no hardware dependencies
test/host/            host unit tests (plain Makefile + g++), see its README
```

## Commands

```
pio run                 # build for the board
pio run -t upload       # flash over USB
make -C test/host       # host unit tests, no board needed
```

## Rules

- Pins come from `docs/spec/pin-map.md`. Keep them in one header. Change the
  spec first.
- Wire formats come from `docs/spec/note-events.md` and
  `docs/spec/ble-protocol.md`. Little-endian; do not rely on struct layout
  without static asserts on size.
- No heap allocation and no blocking calls in the audio path.
- DSP code in `lib/` stays portable (no Arduino or ESP-IDF headers) so it
  runs in host tests against recordings in `samples/`.
- LEDs are addressed by (string, fret) through one lookup function.
- The global LED brightness cap (40%, a guess until M2) is enforced in the
  LED driver and no command can raise it. LEDs stay off at boot until the cap
  is set.
- Audio channel n is string n + 1 (channel 0 is high E).
- Song clock runs from the device's own timer, never from BLE packet arrival.
