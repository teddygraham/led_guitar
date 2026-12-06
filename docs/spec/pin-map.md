# ESP32-S3 pin map (draft)

Target board for the bench: **ESP32-S3-DevKitC-1** (Eric's boards are clones
with an N16R8 module: 16 MB flash, 8 MB octal PSRAM). This map is a draft for
dev-board wiring. Nothing has been wired or tested. The M1 ADC is a PCM1808
stereo board; the six-channel ADC is not chosen yet. Change it here first,
then in firmware (`firmware/src/board_pins.h`).

## Assignments

| GPIO | Signal | Direction | Notes |
| --- | --- | --- | --- |
| 1 | `VBAT_SENSE` | analog in | ADC1_CH0, battery through a resistor divider. Not needed before M7 |
| 4 | `I2S_MCLK` | out | Master clock to the ADC. The PCM1808 needs it (its SCK pin, 256 × the sample rate) |
| 5 | `I2S_BCLK` | out | Bit clock |
| 6 | `I2S_WS` | out | Word select (frame sync in TDM mode) |
| 7 | `I2S_DIN` | in | ADC data into the MCU |
| 8 | `I2C_SDA` | in/out | ADC configuration, only if the ADC has a control port |
| 9 | `I2C_SCL` | out | |
| 10 | `LED_PWR_EN` | out | Enables the 5 V LED rail through a load switch. Optional on the bench |
| 11 | `LED_DATA` | out | To the LED chain through a 3.3 V to 5 V level shifter. Driven by the RMT peripheral |
| 14 | `BUTTON` | in | Play/pause button to ground, internal pull-up |
| 19, 20 | USB D−, D+ | | Native USB: flashing, serial log, hardware-in-the-loop tests |
| 38 or 48 | Onboard RGB LED | out | Status only. GPIO48 on DevKitC-1 v1.0, GPIO38 on v1.1 |
| 43, 44 | UART0 TX, RX | | Left free as a fallback console |

Audio by milestone:

- **M1 (two strings):** a PCM1808 board in slave mode on `I2S_MCLK`,
  `I2S_BCLK`, `I2S_WS` and `I2S_DIN`, 48 kHz, 24-bit I2S in 32-bit slots.
  Left input is audio channel 0. Wiring: `hardware/preamp/README.md`.
- **M4 (six strings):** the ESP32-S3 has two I2S controllers and each has one
  data input, so six channels need an ADC that outputs TDM on one data line.
  Three separate stereo I2S ADCs will not fit *(my reading of the chip's I2S
  design; confirm against the ESP-IDF I2S TDM docs before buying an ADC)*.
  The pins above stay the same in TDM mode.

## Audio channel order

Audio channel `n` (0 to 5) carries string `n + 1`, so channel 0 is the high E
and channel 5 the low E, and channel ± 1 is always the neighbouring string.
This matches the zero-based string in the note event's `pos` byte. For M1's
two-channel bench rig, the two channels are two adjacent strings in the same
order (lower channel number is the higher-pitched string); which two strings
is recorded with the samples.

The sample rate is a firmware config value, not part of this spec yet. Host
tests use 48 kHz.

## Pins to avoid

Checked against Espressif's DevKitC-1 user guide and the ESP32-S3 hardware
design guidelines (schematic checklist) on 2026-12-06:

| GPIO | Why |
| --- | --- |
| 0, 3, 45, 46 | Strapping pins, read at reset |
| 19, 20 | USB |
| 33 to 37 | Used by octal flash or PSRAM. The DevKitC-1 guide lists 35 to 37 as unavailable on octal-memory modules; the design guidelines list 33 to 37. Avoid all five so any module works |
| 26 to 32 | SPI flash on the module *(from memory, not confirmed in the pages above)* |
| 43, 44 | UART0 |
| 11 to 20 as analog inputs | These are ADC2. The guidelines recommend ADC1 (GPIO1 to 10) for analog readings |

Also from the guidelines: most of GPIO1 to 18 can glitch low for about 60 µs
at power-up. That is why `LED_PWR_EN` should have a pull-down, so the LED
rail stays off until firmware turns it on.

## LED chain

- LEDs are WS2812-style addressable RGB on one data line, 5 V supply.
  The exact part is chosen at M2.
- The level shifter part is not chosen *(a 74AHCT-family buffer powered from
  5 V is the usual choice; guess until checked on the bench)*.

### LED addressing

Firmware and the app's simulator address LEDs by **(string, fret)**, never by
raw chain index outside one lookup function.

The provisional logical index is

```
index = (string - 1) × (num_frets + 1) + fret
```

with string 1 to 6 and fret 0 to `num_frets`. Fret 0 is the open-string LED at
the nut. With 22 frets that is 138 LEDs (index 0 to 137); with 21 frets, 132.
The fret count is still an open question for Eric.

The physical chain order will depend on how the strip or flex PCB is laid out,
so firmware keeps a single table from logical index to chain position. Only
that table changes when the layout changes.

## Open items

- ADC part and sample rate for six channels (M4). M1 uses a PCM1808 at 48 kHz.
- Whether the audio front end needs its own LDO enable pin.
- 21 or 22 frets.
- Final pin map for the custom carrier board (M6) may differ from this one.
