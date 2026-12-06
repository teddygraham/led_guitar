// Writes a few example SYNTHESIZED PLACEHOLDER signals as WAV files so they
// can be listened to or plotted. These are not recordings.
#include <math.h>
#include <stdio.h>
#include <string>

#include "synth.h"
#include "wav.h"

static void write(const std::string& dir, const char* name, double own_hz, double nb_hz) {
  synth::Rng rng(42);
  synth::Scene sc;
  sc.duration_s = 1.5;
  sc.strings.resize(2);
  sc.crosstalk.assign(2, std::vector<double>(2, 0.1));
  if (own_hz > 0) { synth::Pluck p; p.hz = own_hz; p.start_s = 0.25; sc.strings[0].push_back(p); }
  if (nb_hz > 0) { synth::Pluck p; p.hz = nb_hz; p.start_s = 0.25; sc.strings[1].push_back(p); }
  WavData wav;
  wav.sample_rate = 48000;
  wav.num_channels = 2;
  synth::render_scene(sc, rng, wav.frames);
  const std::string path = dir + "/" + name + "_SYNTHETIC.wav";
  printf("%s %s\n", wav_write(path, wav) ? "wrote" : "FAILED", path.c_str());
}

int main(int argc, char** argv) {
  const std::string dir = argc > 1 ? argv[1] : "build";
  write(dir, "high_e_open_played", 329.63, 0);
  write(dir, "high_e_open_bleed_from_b_fret5", 0, 329.63);
  write(dir, "low_e_open_played", 82.41, 0);
  write(dir, "low_e_fret5_bleed_from_a_open", 0, 110.0);
  return 0;
}
