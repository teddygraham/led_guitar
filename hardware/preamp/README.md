# M1 two-coil preamp (breadboard)

One MCP6022 dual op-amp on a 5 V single supply lifts the two DIY coils to a
level the PCM1808 ADC board can read. Bench circuit for milestone M1 only.
**Not built or measured yet.**

- [schematic.svg](schematic.svg): the circuit
- [breadboard.svg](breadboard.svg): where each part goes
- `python3 draw.py` redraws both. The part list in `draw.py` is the single
  source for the drawing and for the hole table below (`draw.py --table`).

![schematic](schematic.svg)

## How it works

- R1, R2 and C1 make a quiet 2.5 V reference (VREF), so the audio can swing
  both ways on a single 5 V supply.
- Each coil sits between VREF and the op-amp's + input. The coil is only about
  180 Ω, so it sets the DC level by itself. R3 (100k) keeps the input at VREF
  if a coil is unplugged.
- Gain is `1 + R4 / R5`. C3 makes the DC gain 1, so offsets are not amplified.

| R4 (Rf) | Gain | Clips the ADC when the coil gives more than *(calculated)* |
| --- | --- | --- |
| 22k and 47k in parallel (15k) | 16 | 190 mV peak to peak |
| **22k (start here)** | 23 | 130 mV peak to peak |
| 47k | 48 | 62 mV peak to peak |
| 22k and 47k in series (69k) | 70 | 43 mV peak to peak |

- R6 and C4 pass the audio to the ADC and block the 2.5 V. If the PCM1808
  board has its own input capacitors, the extra one in series does no harm.
- Low corner: about 16 Hz from R5 and C3 *(calculated)*. Low E is 82 Hz.

How big the coil signal really is, is not known yet. Start at gain 23 and let
`tools/m1_rig/record.py level` decide (see `docs/m1-bench.md`).

## Parts

| Part | Value | Count |
| --- | --- | --- |
| U1 | MCP6022, DIP-8 | 1 |
| R1, R2, R3A, R3B | 100k | 4 |
| R4A, R4B | 22k (47k for the higher gain) | 2 |
| R5A, R5B, R6A, R6B | 1k | 4 |
| C1, C5 | 22 µF electrolytic | 2 |
| C3A, C3B | 10 µF electrolytic | 2 |
| C4A, C4B | 1 µF film | 2 |
| C2 | 100 nF ceramic | 1 |

## Breadboard holes

![breadboard](breadboard.svg)

Columns a to e of a row are joined, and f to j of a row are joined. L+ and L−
are the left rails, R+ and R− the right rails. The + rails carry 5 V and the −
rails ground.

| Part | Value | From | To | Note |
| --- | --- | --- | --- | --- |
| U1 | MCP6022 | pins 1 to 4 in e10 to e13 | pins 8 to 5 in f10 to f13 | pin 1 at e10 (notch towards row 1), pin 8 at f10 |
| W1 | red | j10 | R+ | chip pin 8 to +5V |
| W2 | black | a13 | L- | chip pin 4 to GND |
| C2 | 100 nF | g10 | g9 | supply decoupling |
| W3 | black | j9 | R- | C2 to GND |
| C5 | 22 µF | R+ | R- | across the right rails near row 3, + leg in R+ |
| R1 | 100k | L+ | a20 | reference divider, top |
| R2 | 100k | b20 | b22 | reference divider, bottom |
| C1 | 22 µF | c20 | c22 | + leg in c20 |
| W4 | black | a22 | L- | reference ground |
| W5 | blue | e20 | f20 | carries VREF across the centre gap |
| R3A | 100k | d12 | d20 | bias, + input A to VREF |
| R4A | 22k | b10 | b11 | Rf A, standing up. Swap for 47k to get gain 48 |
| R5A | 1k | a11 | a6 | Rg A |
| C3A | 10 µF | b6 | b5 | + leg in b6 |
| W6 | black | a5 | L- | C3A to GND |
| R6A | 1k | c10 | c16 | output A |
| C4A | 1 µF film | a16 | a18 | output coupling A |
| OUT A | green | e18 | PCM1808 LIN | to the ADC board |
| COIL A | twisted pair | a12 | i20 | either way round for now |
| R3B | 100k | g13 | g20 | bias, + input B to VREF |
| R4B | 22k | h11 | h12 | Rf B, standing up. Swap for 47k to get gain 48 |
| R5B | 1k | i12 | i6 | Rg B |
| C3B | 10 µF | g6 | g5 | + leg in g6 |
| W7 | black | j5 | R- | C3B to GND |
| R6B | 1k | j11 | j16 | output B |
| C4B | 1 µF film | h16 | h18 | output coupling B |
| OUT B | green | j18 | PCM1808 RIN | to the ADC board |
| COIL B | twisted pair | i13 | h20 | either way round for now |
| W8 | red | L+ | R+ | join the + rails (any row, drawn at row 26) |
| W9 | black | L- | R- | join the - rails (any row, drawn at row 27) |
| +5V | red | R+ | ESP32-S3 5V pin |  |
| GND | black | R- | ESP32-S3 GND pin | also to PCM1808 GND |

MCP6022 pins, checked against the usual dual op-amp pinout *(from memory;
confirm against the Microchip datasheet's DIP-8 drawing before powering)*:
1 = output A, 2 = − input A, 3 = + input A, 4 = GND, 5 = + input B,
6 = − input B, 7 = output B, 8 = +5 V.

## PCM1808 board and ESP32-S3

Pin names differ a little between PCM1808 breakout boards. Match by label.

| PCM1808 board pin | Goes to | Why |
| --- | --- | --- |
| 5V (or +5V, VCC) | + rail (5 V) | Analog supply, 4.5 to 5.5 V |
| 3.3V (or 3V3, VDD) | ESP32-S3 `3V3` pin | Digital supply, 2.7 to 3.6 V. Skip if the board has no such pin |
| GND (all of them) | − rail | |
| LIN | OUT A (hole e18) | Audio channel 0, the higher-pitched string |
| RIN | OUT B (hole j18) | Audio channel 1 |
| SCK (or SCKI, MCLK) | GPIO 4 | System clock, 12.288 MHz |
| BCK | GPIO 5 | Bit clock |
| LRC (or LRCK) | GPIO 6 | Word select |
| OUT (or DOUT) | GPIO 7 | Data into the ESP32-S3 |
| FMT, MD0, MD1 | − rail (GND) | I2S format, slave mode. Tie them low even if the board has pull-downs |

The breadboard's + rail takes 5 V from the ESP32-S3 board's `5V` pin and the −
rail joins its `GND` pin. Keep the clock wires (SCK, BCK, LRC, OUT) short, under
about 10 cm, and away from the coil leads.

From the PCM1808 datasheet (TI SLES177B, read 2026-12-06): full scale is
3 V peak to peak at a 5 V supply, the input impedance is 60 kΩ, MD1 = MD0 = low
is slave mode with the clock ratio detected automatically (256 × the sample
rate here), slave mode needs 64 bit clocks per frame, and FMT low is 24-bit I2S.
The GPIO numbers come from `docs/spec/pin-map.md` and live in
`firmware/src/board_pins.h`.

## Checks before the chip goes in

1. With U1 out and the ESP32-S3 plugged into USB, measure between the rails:
   about 5 V (4.6 to 5.2 V is normal from USB).
2. Measure row 20 (VREF) to ground: half of the rail voltage, about 2.5 V. It
   takes a few seconds to settle.
3. Unplug USB, fit U1 with its notch towards row 1, plug in again.
4. Pins 1 and 7 (rows 10 left and 11 right) should both sit at about 2.5 V. If
   one sits at 0 or 5 V, a feedback part is in the wrong hole.
