// M1 bench capture firmware: reads two channels from a PCM1808 over I2S and
// serves recordings to tools/m1_rig/record.py over USB serial.
// Protocol and buffering: firmware/lib/capture. Wiring: hardware/preamp.
//
// This is a bench tool, not the guitar firmware. It will be replaced by the
// real audio path (note checker running on the device) after M1.
//
// Uses the legacy I2S driver (driver/i2s.h), which is what the Arduino core
// 2.x that PlatformIO ships is built on.
#include <Arduino.h>
#include <driver/i2s.h>

#include "board_pins.h"
#include "capture.h"

namespace {

const uint32_t kChunkFrames = 16384;         // 64 kB per chunk (stereo, 16-bit)
const uint32_t kMaxBufferFrames = 1u << 21;  // cap at about 43 s at 48 kHz
const uint32_t kHeapReserve = 96 * 1024;     // leave this much heap alone

int16_t* g_chunks[CAP_MAX_CHUNKS];
capture::Recorder g_recorder;

class SerialIo : public capture::Io {
 public:
  int read_byte() override { return Serial.available() ? Serial.read() : -1; }
  // Serial.write() blocks until the bytes are queued, and the audio task
  // keeps running on the other core, so there is always "space". A slow link
  // shows up as a FIFO overflow, which the protocol reports.
  size_t write_space() override { return 4096; }
  void write(const uint8_t* data, size_t len) override { Serial.write(data, len); }
};

SerialIo g_io;
capture::Server g_server(g_recorder, g_io);
bool g_ready = false;

uint32_t allocate_buffer() {
  uint32_t n = 0;
  const size_t bytes = (size_t)kChunkFrames * 2 * sizeof(int16_t);
  while (n < CAP_MAX_CHUNKS && (uint64_t)(n + 1) * kChunkFrames <= kMaxBufferFrames) {
    void* p = nullptr;
    if (psramFound()) p = ps_malloc(bytes);
    if (!p && ESP.getFreeHeap() > kHeapReserve + bytes) p = malloc(bytes);
    if (!p) break;
    g_chunks[n++] = (int16_t*)p;
  }
  return n;
}

bool start_i2s() {
  i2s_config_t cfg = {};
  cfg.mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX);
  cfg.sample_rate = SAMPLE_RATE_HZ;
  // The PCM1808 sends 24-bit samples in 32-bit slots (64 BCK per frame, which
  // is what its slave mode needs at 256 fs).
  cfg.bits_per_sample = I2S_BITS_PER_SAMPLE_32BIT;
  cfg.channel_format = I2S_CHANNEL_FMT_RIGHT_LEFT;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;  // PCM1808 FMT pin low
  cfg.intr_alloc_flags = 0;
  cfg.dma_buf_count = 8;
  cfg.dma_buf_len = 256;
#if CONFIG_IDF_TARGET_ESP32
  cfg.use_apll = true;   // the original ESP32 needs the audio PLL for a clean MCLK
#else
  cfg.use_apll = false;  // the ESP32-S3 has no APLL
#endif
  cfg.tx_desc_auto_clear = false;
  cfg.fixed_mclk = 0;
  cfg.mclk_multiple = I2S_MCLK_MULTIPLE_256;
  cfg.bits_per_chan = I2S_BITS_PER_CHAN_DEFAULT;
  if (i2s_driver_install(I2S_NUM_0, &cfg, 0, nullptr) != ESP_OK) return false;

  i2s_pin_config_t pins = {};
  pins.mck_io_num = PIN_I2S_MCLK;
  pins.bck_io_num = PIN_I2S_BCLK;
  pins.ws_io_num = PIN_I2S_WS;
  pins.data_out_num = I2S_PIN_NO_CHANGE;
  pins.data_in_num = PIN_I2S_DIN;
  return i2s_set_pin(I2S_NUM_0, &pins) == ESP_OK;
}

void audio_task(void*) {
  static int32_t raw[256 * 2];
  static int16_t frames[256 * 2];
  for (;;) {
    size_t got = 0;
    if (i2s_read(I2S_NUM_0, raw, sizeof(raw), &got, portMAX_DELAY) != ESP_OK) continue;
    const uint32_t n = (uint32_t)(got / (2 * sizeof(int32_t)));
    for (uint32_t i = 0; i < n; ++i) {
      // 24-bit sample, left-justified in the 32-bit slot: keep the top 16 bits.
      const int16_t left = (int16_t)(raw[2 * i] >> 16);
      const int16_t right = (int16_t)(raw[2 * i + 1] >> 16);
#if SWAP_CHANNELS
      frames[2 * i] = right;
      frames[2 * i + 1] = left;
#else
      frames[2 * i] = left;
      frames[2 * i + 1] = right;
#endif
    }
    g_recorder.push(frames, n);
  }
}

}  // namespace

void setup() {
  Serial.setRxBufferSize(1024);
  Serial.begin(SERIAL_BAUD);

  const uint32_t chunks = allocate_buffer();
  g_ready = chunks > 0 &&
            g_recorder.init(g_chunks, chunks, kChunkFrames, 2, SAMPLE_RATE_HZ / 10) &&
            start_i2s();
#if CONFIG_IDF_TARGET_ESP32S3
  g_server.set_info(SAMPLE_RATE_HZ, "esp32s3");
#else
  g_server.set_info(SAMPLE_RATE_HZ, "esp32");
#endif
  if (g_ready) {
    // Audio on core 0; the Arduino loop (serial) runs on core 1.
    xTaskCreatePinnedToCore(audio_task, "audio", 4096, nullptr, configMAX_PRIORITIES - 2,
                            nullptr, 0);
  }
}

void loop() {
  if (!g_ready) {
    Serial.println("ERR setup failed (buffer or I2S)");
    delay(1000);
    return;
  }
  g_server.poll();
  delay(1);
}
