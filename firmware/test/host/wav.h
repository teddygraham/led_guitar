// Minimal 16-bit PCM WAV reader/writer for replaying recordings in tests.
#pragma once

#include <string>
#include <vector>

struct WavData {
  int sample_rate = 0;
  int num_channels = 0;
  std::vector<float> frames;  // interleaved, -1..1
};

bool wav_write(const std::string& path, const WavData& wav);
bool wav_read(const std::string& path, WavData* wav, std::string* error);
