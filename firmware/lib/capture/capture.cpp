#include "capture.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace capture {

// ---------------------------------------------------------------- Recorder

bool Recorder::init(int16_t* const* chunks, uint32_t num_chunks, uint32_t chunk_frames,
                    uint8_t channels, uint32_t meter_period_frames) {
  if (!chunks || num_chunks == 0 || num_chunks > CAP_MAX_CHUNKS) return false;
  if (chunk_frames == 0 || channels == 0 || channels > CAP_MAX_CHANNELS) return false;
  for (uint32_t i = 0; i < num_chunks; ++i) {
    if (!chunks[i]) return false;
    chunks_[i] = chunks[i];
  }
  chunk_frames_ = chunk_frames;
  capacity_ = num_chunks * chunk_frames;
  channels_ = channels;
  meter_period_ = meter_period_frames ? meter_period_frames : 4800;
  for (int c = 0; c < CAP_MAX_CHANNELS; ++c) {
    lv_peak_[c].store(0);
    lv_rms_[c].store(0);
  }
  return true;
}

void Recorder::arm(uint32_t total_frames, uint32_t pre_frames, int32_t trigger) {
  if (total_frames == 0) total_frames = 1;
  if (trigger < 0) trigger = -trigger;
  if (trigger == 0) pre_frames = 0;
  // Keep the pre-roll well inside the FIFO so the reader has room to start.
  if (pre_frames > capacity_ / 2) pre_frames = capacity_ / 2;
  if (pre_frames > total_frames) pre_frames = total_frames;
  cmd_total_.store(total_frames);
  cmd_pre_.store(pre_frames);
  cmd_trigger_.store(trigger);
  cmd_seq_.fetch_add(1);
}

void Recorder::abort() {
  cmd_total_.store(0);
  cmd_seq_.fetch_add(1);
}

State Recorder::state() const {
  // Until the audio task has picked up the latest command, the published
  // state belongs to the previous one.
  if (applied_seq_.load() != cmd_seq_.load()) {
    return cmd_total_.load() ? State::Waiting : State::Idle;
  }
  return (State)state_.load();
}

void Recorder::apply_command() {
  const uint32_t seq = cmd_seq_.load();
  if (seq == applied_seq_.load()) return;
  total_ = cmd_total_.load();
  pre_ = cmd_pre_.load();
  trigger_ = cmd_trigger_.load();
  written_.store(0);
  read_.store(0);
  end_.store(0);
  overflow_.store(false);
  state_.store((uint8_t)(total_ ? State::Waiting : State::Idle));
  applied_seq_.store(seq);
}

void Recorder::meter(const int16_t* frames, uint32_t num_frames) {
  for (uint32_t i = 0; i < num_frames; ++i) {
    for (uint8_t c = 0; c < channels_; ++c) {
      const int32_t v = (int32_t)frames[(size_t)i * channels_ + c] - (dc_q8_[c] >> 8);
      const int32_t a = v < 0 ? -v : v;
      if (a > meter_peak_[c]) meter_peak_[c] = a;
      meter_sumsq_[c] += (uint64_t)((int64_t)v * v);
    }
    if (++meter_count_ >= meter_period_) {
      for (uint8_t c = 0; c < channels_; ++c) {
        lv_peak_[c].store(meter_peak_[c]);
        lv_rms_[c].store((int32_t)lrintf(sqrtf((float)meter_sumsq_[c] / (float)meter_count_)));
        meter_peak_[c] = 0;
        meter_sumsq_[c] = 0;
      }
      meter_count_ = 0;
      lv_seq_.fetch_add(1);
    }
  }
}

void Recorder::push(const int16_t* frames, uint32_t num_frames) {
  apply_command();
  State st = (State)state_.load();

  for (uint32_t i = 0; i < num_frames; ++i) {
    const int16_t* f = frames + (size_t)i * channels_;

    // Slow DC tracker (time constant 2^13 samples, about 170 ms at 48 kHz).
    // Used by the trigger and the meter only; recorded samples are stored
    // untouched.
    bool over = false;
    for (uint8_t c = 0; c < channels_; ++c) {
      dc_q8_[c] += (((int32_t)f[c] << 8) - dc_q8_[c]) >> 13;
      const int32_t v = (int32_t)f[c] - (dc_q8_[c] >> 8);
      if (trigger_ > 0 && (v > trigger_ || v < -trigger_)) over = true;
    }

    if (st == State::Idle || st == State::Done) continue;

    uint32_t w = written_.load();
    if (st == State::Recording) {
      if (w - read_.load() >= capacity_) {  // reader too slow: stop here
        overflow_.store(true);
        end_.store(w);
        st = State::Done;
        state_.store((uint8_t)st);
        continue;
      }
    }
    memcpy(frame_ptr(w), f, sizeof(int16_t) * channels_);
    ++w;

    if (st == State::Waiting && (trigger_ == 0 || over)) {
      // This frame is the trigger frame. The recording starts pre_ frames
      // before it (fewer if armed more recently than that).
      const uint32_t have = w - 1;
      const uint32_t pre = have < pre_ ? have : pre_;
      const uint32_t start = w - 1 - pre;
      read_.store(start);
      end_.store(start + total_);
      st = State::Recording;
      written_.store(w);
      state_.store((uint8_t)st);
    } else {
      written_.store(w);
    }
    if (st == State::Recording && w == end_.load()) {
      st = State::Done;
      state_.store((uint8_t)st);
    }
    // A very long wait would wrap the 32-bit frame counter (25 hours at
    // 48 kHz). Re-base it while nothing depends on absolute positions.
    if (st == State::Waiting && w >= 0x40000000u) {
      written_.store(capacity_ + (w % capacity_));
    }
  }
  meter(frames, num_frames);
}

uint32_t Recorder::pop(int16_t* dst, uint32_t max_frames) {
  const State st = state();
  if (st != State::Recording && st != State::Done) return 0;
  const uint32_t r = read_.load();
  uint32_t limit = written_.load();
  const uint32_t end = end_.load();
  if ((int32_t)(limit - end) > 0) limit = end;
  uint32_t n = limit - r;
  if ((int32_t)n <= 0) return 0;
  if (n > max_frames) n = max_frames;
  for (uint32_t i = 0; i < n; ++i) {
    memcpy(dst + (size_t)i * channels_, frame_ptr(r + i), sizeof(int16_t) * channels_);
  }
  read_.store(r + n);
  return n;
}

bool Recorder::drained() const {
  return state() == State::Done && read_.load() == end_.load();
}

Levels Recorder::levels() const {
  Levels lv;
  lv.seq = lv_seq_.load();
  for (uint8_t c = 0; c < channels_; ++c) {
    lv.peak[c] = lv_peak_[c].load();
    lv.rms[c] = lv_rms_[c].load();
  }
  return lv;
}

// ------------------------------------------------------------------- CRC

uint32_t crc32_update(uint32_t crc, const uint8_t* data, size_t len) {
  crc = ~crc;
  for (size_t i = 0; i < len; ++i) {
    crc ^= data[i];
    for (int b = 0; b < 8; ++b) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
  }
  return ~crc;
}

// ---------------------------------------------------------------- Server

void Server::set_info(uint32_t sample_rate_hz, const char* board) {
  sample_rate_ = sample_rate_hz;
  board_ = board;
}

void Server::reply(const char* text) {
  io_.write((const uint8_t*)text, strlen(text));
}

void Server::finish(const char* status_line) {
  const uint8_t terminator[4] = {0xA5, 0x5A, 0, 0};
  io_.write(terminator, sizeof(terminator));
  reply(status_line);
  recording_ = false;
  rec_.abort();
}

void Server::handle_line(char* line) {
  if (strcmp(line, "INFO") == 0) {
    char out[128];
    snprintf(out, sizeof(out), "LGCAP 1 rate=%lu channels=%u bits=16 buffer_frames=%lu board=%s\n",
             (unsigned long)sample_rate_, (unsigned)rec_.channels(),
             (unsigned long)rec_.capacity_frames(), board_);
    reply(out);
  } else if (strncmp(line, "REC ", 4) == 0) {
    if (recording_ || metering_) {
      reply("ERR busy\n");
      return;
    }
    char* p = line + 4;
    const unsigned long total = strtoul(p, &p, 10);
    const unsigned long pre = strtoul(p, &p, 10);
    const long trigger = strtol(p, &p, 10);
    if (total == 0 || trigger < 0 || trigger > 32767) {
      reply("ERR bad arguments\n");
      return;
    }
    recording_ = true;
    sent_frames_ = 0;
    crc_ = 0;
    rec_.arm((uint32_t)total, (uint32_t)pre, (int32_t)trigger);
    reply("OK\n");
  } else if (strcmp(line, "LEVEL") == 0) {
    if (recording_) {
      reply("ERR busy\n");
      return;
    }
    metering_ = true;
    meter_seq_ = rec_.levels().seq;
    reply("OK\n");
  } else if (strcmp(line, "STOP") == 0) {
    if (recording_) {
      finish("ERR stopped\n");
    } else {
      metering_ = false;
      reply("OK\n");
    }
  } else if (line[0]) {
    reply("ERR unknown command\n");
  }
}

void Server::pump() {
  const uint8_t ch = rec_.channels();
  for (;;) {
    if (io_.write_space() < 4 + sizeof(int16_t) * kBlockFrames * ch) return;
    const uint32_t n = rec_.pop(block_, kBlockFrames);
    if (n == 0) break;
    const size_t bytes = sizeof(int16_t) * (size_t)n * ch;
    const uint8_t header[4] = {0xA5, 0x5A, (uint8_t)(n & 0xFF), (uint8_t)(n >> 8)};
    io_.write(header, sizeof(header));
    // Samples go out in memory order. Every supported target is
    // little-endian, which is what the protocol specifies.
    io_.write((const uint8_t*)block_, bytes);
    crc_ = crc32_update(crc_, (const uint8_t*)block_, bytes);
    sent_frames_ += n;
  }
  if (rec_.drained()) {
    char out[96];
    if (rec_.overflowed()) {
      snprintf(out, sizeof(out), "ERR overflow frames=%lu crc=%08lx\n",
               (unsigned long)sent_frames_, (unsigned long)crc_);
    } else {
      snprintf(out, sizeof(out), "END frames=%lu crc=%08lx\n", (unsigned long)sent_frames_,
               (unsigned long)crc_);
    }
    finish(out);
  }
}

void Server::poll() {
  for (int c = io_.read_byte(); c >= 0; c = io_.read_byte()) {
    if (c == '\r') continue;
    if (c == '\n') {
      line_[line_len_] = 0;
      line_len_ = 0;
      handle_line(line_);
    } else if (line_len_ + 1 < sizeof(line_)) {
      line_[line_len_++] = (char)c;
    }
  }
  if (recording_) pump();
  if (metering_) {
    const Levels lv = rec_.levels();
    if (lv.seq != meter_seq_ && io_.write_space() >= 64) {
      meter_seq_ = lv.seq;
      char out[64];
      int n = snprintf(out, sizeof(out), "LVL");
      for (uint8_t c = 0; c < rec_.channels(); ++c) {
        n += snprintf(out + n, sizeof(out) - (size_t)n, " %ld %ld", (long)lv.peak[c], (long)lv.rms[c]);
      }
      snprintf(out + n, sizeof(out) - (size_t)n, "\n");
      reply(out);
    }
  }
}

}  // namespace capture
