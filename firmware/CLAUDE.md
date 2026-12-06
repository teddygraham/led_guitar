# firmware/

ESP32-S3 firmware: note checker, LED engine, song clock, BLE service.
Implements `docs/spec/`. Board: ESP32-S3-DevKitC-1 style clone with an N16R8
module (16 MB flash, 8 MB octal PSRAM) on the bench.

## Layout

```
platformio.ini        board and build settings (not built yet)
src/                  device entry point; for now the M1 bench capture tool
src/board_pins.h      every pin number, from docs/spec/pin-map.md
lib/note_checker/     portable C++ DSP core, no hardware dependencies
lib/capture/          portable capture FIFO and USB-serial protocol (M1 bench)
test/host/            host unit tests (plain Makefile + g++), see its README
```

## Commands

```
pio run -e m1-capture             # build the M1 capture tool
pio run -e m1-capture -t upload   # flash over the native USB port
make -C test/host                 # host unit tests, no board needed
make -C test/host capture         # capture protocol and recorder tool, simulated board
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
