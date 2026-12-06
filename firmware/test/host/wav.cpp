#include "wav.h"

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static void put_u32(FILE* f, uint32_t v) {
  uint8_t b[4] = {(uint8_t)v, (uint8_t)(v >> 8), (uint8_t)(v >> 16), (uint8_t)(v >> 24)};
  fwrite(b, 1, 4, f);
}
static void put_u16(FILE* f, uint16_t v) {
  uint8_t b[2] = {(uint8_t)v, (uint8_t)(v >> 8)};
  fwrite(b, 1, 2, f);
}
static uint32_t get_u32(const uint8_t* b) {
  return (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24);
}
static uint16_t get_u16(const uint8_t* b) { return (uint16_t)(b[0] | (b[1] << 8)); }

bool wav_write(const std::string& path, const WavData& wav) {
  FILE* f = fopen(path.c_str(), "wb");
  if (!f) return false;
  const uint32_t bytes = (uint32_t)(wav.frames.size() * 2);
  fwrite("RIFF", 1, 4, f);
  put_u32(f, 36 + bytes);
  fwrite("WAVEfmt ", 1, 8, f);
  put_u32(f, 16);
  put_u16(f, 1);
  put_u16(f, (uint16_t)wav.num_channels);
  put_u32(f, (uint32_t)wav.sample_rate);
  put_u32(f, (uint32_t)(wav.sample_rate * wav.num_channels * 2));
  put_u16(f, (uint16_t)(wav.num_channels * 2));
  put_u16(f, 16);
  fwrite("data", 1, 4, f);
  put_u32(f, bytes);
  for (size_t i = 0; i < wav.frames.size(); ++i) {
    double q = floor(wav.frames[i] * 32768.0 + 0.5);
    if (q > 32767.0) q = 32767.0;
    if (q < -32768.0) q = -32768.0;
    put_u16(f, (uint16_t)(int16_t)q);
  }
  return fclose(f) == 0;
}

bool wav_read(const std::string& path, WavData* wav, std::string* error) {
  FILE* f = fopen(path.c_str(), "rb");
  if (!f) { *error = "cannot open " + path; return false; }
  uint8_t hdr[12];
  if (fread(hdr, 1, 12, f) != 12 || memcmp(hdr, "RIFF", 4) != 0 || memcmp(hdr + 8, "WAVE", 4) != 0) {
    fclose(f);
    *error = "not a RIFF/WAVE file: " + path;
    return false;
  }
  bool have_fmt = false;
  int bits = 0, format = 0;
  uint8_t ck[8];
  while (fread(ck, 1, 8, f) == 8) {
    const uint32_t size = get_u32(ck + 4);
    if (memcmp(ck, "fmt ", 4) == 0) {
      uint8_t fmt[16];
      if (size < 16 || fread(fmt, 1, 16, f) != 16) break;
      format = get_u16(fmt);
      wav->num_channels = get_u16(fmt + 2);
      wav->sample_rate = (int)get_u32(fmt + 4);
      bits = get_u16(fmt + 14);
      if (format == 0xFFFE && size >= 26) {  // WAVE_FORMAT_EXTENSIBLE
        uint8_t ext[10];
        if (fread(ext, 1, 10, f) != 10) break;
        format = get_u16(ext + 8);
        fseek(f, (long)(size - 26 + (size & 1)), SEEK_CUR);
      } else {
        fseek(f, (long)(size - 16 + (size & 1)), SEEK_CUR);
      }
      have_fmt = true;
    } else if (memcmp(ck, "data", 4) == 0) {
      if (!have_fmt || format != 1 || (bits != 16 && bits != 24 && bits != 32) ||
          wav->num_channels < 1) {
        fclose(f);
        *error = "unsupported WAV (need 16/24/32-bit integer PCM): " + path;
        return false;
      }
      const int bps = bits / 8;
      std::vector<uint8_t> raw(size);
      const size_t got = fread(raw.data(), 1, size, f);
      const size_t n = got / bps;
      wav->frames.resize(n - n % wav->num_channels);
      for (size_t i = 0; i < wav->frames.size(); ++i) {
        const uint8_t* p = &raw[i * bps];
        int32_t v;
        if (bps == 2) v = (int16_t)get_u16(p) * 65536;
        else if (bps == 3) v = (int32_t)(((uint32_t)p[0] << 8) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 24));
        else v = (int32_t)get_u32(p);
        wav->frames[i] = (float)(v / 2147483648.0);
      }
      fclose(f);
      return true;
    } else {
      fseek(f, (long)(size + (size & 1)), SEEK_CUR);
    }
  }
  fclose(f);
  *error = "no usable fmt/data chunk: " + path;
  return false;
}
