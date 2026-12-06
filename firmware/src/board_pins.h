// All pin choices for the bench firmware, in one place.
// Source of truth: docs/spec/pin-map.md. Change the spec first.
#pragma once

// Stereo I2S ADC (PCM1808 board) for milestone M1.
// The ESP32-S3 can route these to any free GPIO. An original ESP32 can only
// put MCLK on GPIO0, 1 or 3, so on that chip set PIN_I2S_MCLK to 0.
#ifndef PIN_I2S_MCLK
#define PIN_I2S_MCLK 4   // -> PCM1808 SCK (system clock, 256 x sample rate)
#endif
#ifndef PIN_I2S_BCLK
#define PIN_I2S_BCLK 5   // -> PCM1808 BCK
#endif
#ifndef PIN_I2S_WS
#define PIN_I2S_WS 6     // -> PCM1808 LRC
#endif
#ifndef PIN_I2S_DIN
#define PIN_I2S_DIN 7    // <- PCM1808 OUT (DOUT)
#endif

#ifndef SAMPLE_RATE_HZ
#define SAMPLE_RATE_HZ 48000
#endif

// PCM1808 left input is audio channel 0 (the higher-pitched string) and right
// is channel 1. Set to 1 if the bench tap test shows them the other way round.
#ifndef SWAP_CHANNELS
#define SWAP_CHANNELS 0
#endif

#ifndef SERIAL_BAUD
#define SERIAL_BAUD 921600   // ignored on the native USB port
#endif
