// Simulated capture device for testing tools/m1_rig/record.py without a board.
// Runs the real capture library (firmware/lib/capture) with stdin/stdout as
// the serial port and SYNTHESIZED PLACEHOLDER audio as the ADC: a two-string
// rig where one string is plucked every --period-s seconds.
//
//   capture_sim [--link-bytes-per-s=N] [--buffer-frames=N] [--period-s=S]
//               [--channel=C] [--hz=F] [--xtalk=G]
//
// It runs in real time, 1 ms of audio per loop.
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <vector>

#include "capture.h"
#include "synth.h"

namespace {

class PipeIo : public capture::Io {
 public:
  double budget = 0.0;  // bytes the simulated link will take right now
  int read_byte() override {
    unsigned char c;
    return read(STDIN_FILENO, &c, 1) == 1 ? c : -1;
  }
  size_t write_space() override { return budget > 0 ? (size_t)budget : 0; }
  void write(const uint8_t* data, size_t len) override {
    budget -= (double)len;
    while (len) {
      ssize_t n = ::write(STDOUT_FILENO, data, len);
      if (n <= 0) exit(0);  // host went away
      data += n;
      len -= (size_t)n;
    }
  }
};

double arg(int argc, char** argv, const char* name, double fallback) {
  const size_t n = strlen(name);
  for (int i = 1; i < argc; ++i) {
    if (strncmp(argv[i], name, n) == 0 && argv[i][n] == '=') return atof(argv[i] + n + 1);
  }
  return fallback;
}

}  // namespace

int main(int argc, char** argv) {
  const double link = arg(argc, argv, "--link-bytes-per-s", 1e6);
  const uint32_t buffer_frames = (uint32_t)arg(argc, argv, "--buffer-frames", 96000);
  const double period_s = arg(argc, argv, "--period-s", 1.0);
  const int channel = (int)arg(argc, argv, "--channel", 0);
  const double hz = arg(argc, argv, "--hz", 329.63);
  const double xtalk = arg(argc, argv, "--xtalk", 0.1);
  const int rate = 48000;

  // One period of audio, looped: silence, then a pluck at 30% of the period.
  synth::Rng rng(7);
  synth::Scene sc;
  sc.sample_rate = rate;
  sc.duration_s = period_s;
  sc.strings.resize(2);
  sc.crosstalk.assign(2, std::vector<double>(2, xtalk));
  synth::Pluck p;
  p.hz = hz;
  p.start_s = 0.3 * period_s;
  p.decay_s = 0.12 * period_s;  // mostly gone before the loop restarts
  sc.strings[channel ? 1 : 0].push_back(p);
  std::vector<float> audio;
  synth::render_scene(sc, rng, audio);
  const size_t loop_frames = audio.size() / 2;

  const uint32_t chunk = 4096;
  const uint32_t num_chunks = (buffer_frames + chunk - 1) / chunk;
  std::vector<std::vector<int16_t> > storage(num_chunks, std::vector<int16_t>(chunk * 2));
  std::vector<int16_t*> chunks;
  for (auto& s : storage) chunks.push_back(s.data());

  capture::Recorder recorder;
  if (!recorder.init(chunks.data(), num_chunks, chunk, 2, rate / 10)) return 2;
  PipeIo io;
  capture::Server server(recorder, io);
  server.set_info(rate, "sim");

  fcntl(STDIN_FILENO, F_SETFL, fcntl(STDIN_FILENO, F_GETFL) | O_NONBLOCK);
  size_t pos = 0;
  int16_t block[48 * 2];
  for (;;) {
    for (int i = 0; i < 48; ++i) {
      for (int c = 0; c < 2; ++c) {
        float v = audio[pos * 2 + c] * 32767.0f;
        block[i * 2 + c] = (int16_t)(v > 32767.0f ? 32767 : v < -32768.0f ? -32768 : v);
      }
      pos = (pos + 1) % loop_frames;
    }
    recorder.push(block, 48);
    io.budget += link / 1000.0;
    if (io.budget > link / 20.0) io.budget = link / 20.0;  // 50 ms of link buffer
    server.poll();
    usleep(1000);
  }
}
