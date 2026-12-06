// PLACEHOLDER test signals. Everything here is SYNTHESIZED, not recorded.
//
// Until real bench recordings exist (milestone M1), the note checker is tested
// against a simple physical model of plucked strings seen through a hex
// pickup with crosstalk. The model's numbers (crosstalk level, decay times,
// pickup and pick positions, noise) are GUESSES, not measurements. Passing
// these tests shows the algorithm is sound, not that it works on a guitar.
#pragma once

#include <stdint.h>
#include <vector>

namespace synth {

// Small deterministic PRNG so every run sees the same signals.
class Rng {
 public:
  explicit Rng(uint64_t seed) : s_(seed * 0x9E3779B97F4A7C15ull + 1) {}
  uint32_t next();
  double uniform();                      // [0, 1)
  double uniform(double lo, double hi);  // [lo, hi)
  double gauss();                        // mean 0, sd 1
  int range(int lo, int hi);             // inclusive
 private:
  uint64_t s_;
};

struct Pluck {
  double hz = 110.0;          // sounding pitch
  double start_s = 0.0;       // pluck time
  double stop_s = 1e9;        // string is damped at this time (e.g. re-pluck)
  double amplitude = 0.3;     // approximate peak, full scale = 1.0
  double pick_pos = 0.15;     // pick position, fraction of sounding length from the bridge
  double pickup_pos = 0.03;   // pickup position, same units
  double decay_s = 2.0;       // decay time of the fundamental
  double inharmonicity = 1e-4;
  double pick_noise = 0.15;   // level of the pick-attack noise burst, relative to amplitude
};

// One string's own signal: modal synthesis of an ideal plucked string as a
// magnetic (velocity) pickup sees it, plus a short pick-noise burst.
void render_pluck(const Pluck& p, double sample_rate, Rng& rng,
                  std::vector<float>& out /* added into */);

struct Scene {
  double sample_rate = 48000.0;
  int num_channels = 2;
  double duration_s = 1.0;
  // strings[c] = plucks on the string under pickup channel c
  std::vector<std::vector<Pluck> > strings;
  // crosstalk[c][k] = gain of string k's signal into channel c (k != c)
  std::vector<std::vector<double> > crosstalk;
  double noise_rms = 0.001;
  double hum_level = 0.002;   // 60 Hz + 180 Hz, common to all channels
  double dc_offset = 0.0;
  bool quantize_16bit = true;
};

// Renders interleaved frames: out[i * num_channels + c].
void render_scene(const Scene& scene, Rng& rng, std::vector<float>& out);

}  // namespace synth
