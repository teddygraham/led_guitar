// Two-channel bench capture for milestone M1: a frame FIFO with a level
// trigger and pre-roll, plus the USB-serial protocol that sends recordings to
// tools/m1_rig/record.py. Protocol: see README.md in this folder.
//
// Portable C++11, no Arduino or ESP-IDF headers, so the same code runs in the
// host simulator (firmware/test/host/capture_sim.cpp). No heap: the caller
// hands in the sample memory.
//
// Threads: push() is called from the audio task only. Everything else is
// called from one control thread (the Arduino loop). The two sides share
// only atomics.
#pragma once

#include <stddef.h>
#include <stdint.h>

#include <atomic>

#ifndef CAP_MAX_CHANNELS
#define CAP_MAX_CHANNELS 2
#endif
#ifndef CAP_MAX_CHUNKS
#define CAP_MAX_CHUNKS 64
#endif

namespace capture {

enum class State : uint8_t {
  Idle,       // not armed
  Waiting,    // armed, waiting for the level trigger, keeping pre-roll
  Recording,  // triggered, frames are being queued for the reader
  Done,       // all requested frames are queued (or it overflowed)
};

struct Levels {
  uint32_t seq = 0;                      // increments once per meter period
  int32_t peak[CAP_MAX_CHANNELS] = {};   // 0..32768
  int32_t rms[CAP_MAX_CHANNELS] = {};    // 0..32768, DC removed
};

class Recorder {
 public:
  // The sample memory is `num_chunks` separate blocks of `chunk_frames`
  // frames each (a frame is `channels` int16 samples). Separate blocks,
  // because the ESP32 heap has no single free block large enough.
  bool init(int16_t* const* chunks, uint32_t num_chunks, uint32_t chunk_frames,
            uint8_t channels, uint32_t meter_period_frames);

  // --- control thread ---
  // Start a recording of `total_frames`, of which up to `pre_frames` come
  // from before the trigger. `trigger` is an absolute sample level (1..32767)
  // on any channel, after DC removal; 0 starts at once.
  void arm(uint32_t total_frames, uint32_t pre_frames, int32_t trigger);
  void abort();
  State state() const;
  bool overflowed() const { return overflow_.load(); }
  // Copies up to max_frames recorded frames, oldest first. Returns the count.
  uint32_t pop(int16_t* dst, uint32_t max_frames);
  // True when the recording is complete and every frame has been popped.
  bool drained() const;
  Levels levels() const;
  uint32_t capacity_frames() const { return capacity_; }
  uint8_t channels() const { return channels_; }

  // --- audio task ---
  void push(const int16_t* frames, uint32_t num_frames);

 private:
  int16_t* frame_ptr(uint32_t index) const {
    const uint32_t i = index % capacity_;
    return chunks_[i / chunk_frames_] + (size_t)(i % chunk_frames_) * channels_;
  }
  void apply_command();
  void meter(const int16_t* frames, uint32_t num_frames);

  int16_t* chunks_[CAP_MAX_CHUNKS] = {};
  uint32_t chunk_frames_ = 0;
  uint32_t capacity_ = 0;
  uint8_t channels_ = 0;

  // Command mailbox, control thread -> audio task.
  std::atomic<uint32_t> cmd_seq_{0};
  std::atomic<uint32_t> cmd_total_{0};   // 0 = abort
  std::atomic<uint32_t> cmd_pre_{0};
  std::atomic<int32_t> cmd_trigger_{0};
  std::atomic<uint32_t> applied_seq_{0};

  // Owned by the audio task; the atomics are read by the control thread.
  std::atomic<uint8_t> state_{(uint8_t)State::Idle};
  std::atomic<uint32_t> written_{0};     // frames pushed since arm()
  std::atomic<uint32_t> end_{0};         // recording covers [start, end_)
  std::atomic<bool> overflow_{false};
  uint32_t total_ = 0;
  uint32_t pre_ = 0;
  int32_t trigger_ = 0;

  // Written by the audio task at the trigger, then by the control thread.
  std::atomic<uint32_t> read_{0};

  // DC tracker (for the trigger and the meter), audio task only.
  int32_t dc_q8_[CAP_MAX_CHANNELS] = {};

  // Meter, audio task writes, control thread reads.
  uint32_t meter_period_ = 0;
  uint32_t meter_count_ = 0;
  int32_t meter_peak_[CAP_MAX_CHANNELS] = {};
  uint64_t meter_sumsq_[CAP_MAX_CHANNELS] = {};
  std::atomic<uint32_t> lv_seq_{0};
  std::atomic<int32_t> lv_peak_[CAP_MAX_CHANNELS];
  std::atomic<int32_t> lv_rms_[CAP_MAX_CHANNELS];
};

// Byte transport, implemented by the board glue (USB serial) or the simulator.
class Io {
 public:
  virtual ~Io() {}
  virtual int read_byte() = 0;                        // -1 when nothing waits
  virtual size_t write_space() = 0;                   // bytes write() takes now
  virtual void write(const uint8_t* data, size_t len) = 0;
};

// Serves the text commands and streams recordings. Call poll() often from the
// control thread.
class Server {
 public:
  Server(Recorder& recorder, Io& io) : rec_(recorder), io_(io) {}
  void set_info(uint32_t sample_rate_hz, const char* board);
  void poll();

  static const uint32_t kBlockFrames = 256;

 private:
  void handle_line(char* line);
  void reply(const char* text);
  void pump();
  void finish(const char* status_line);

  Recorder& rec_;
  Io& io_;
  uint32_t sample_rate_ = 48000;
  const char* board_ = "unknown";

  char line_[64];
  size_t line_len_ = 0;
  bool recording_ = false;
  bool metering_ = false;
  uint32_t meter_seq_ = 0;
  uint32_t sent_frames_ = 0;
  uint32_t crc_ = 0;
  int16_t block_[kBlockFrames * CAP_MAX_CHANNELS];
};

// CRC-32 (zlib polynomial), so the host can check with zlib.crc32().
uint32_t crc32_update(uint32_t crc, const uint8_t* data, size_t len);

}  // namespace capture
