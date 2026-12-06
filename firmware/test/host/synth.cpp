// PLACEHOLDER signal model. See synth.h: synthesized, with guessed parameters.
#include "synth.h"

#include <math.h>

namespace synth {

static const double kPi = 3.14159265358979323846;

uint32_t Rng::next() {
  s_ ^= s_ >> 12;
  s_ ^= s_ << 25;
  s_ ^= s_ >> 27;
  return (uint32_t)((s_ * 0x2545F4914F6CDD1Dull) >> 32);
}
double Rng::uniform() { return next() / 4294967296.0; }
double Rng::uniform(double lo, double hi) { return lo + (hi - lo) * uniform(); }
double Rng::gauss() {
  double u1 = uniform();
  if (u1 < 1e-12) u1 = 1e-12;
  return sqrt(-2.0 * log(u1)) * cos(2.0 * kPi * uniform());
}
int Rng::range(int lo, int hi) { return lo + (int)(next() % (uint32_t)(hi - lo + 1)); }

void render_pluck(const Pluck& p, double fs, Rng& rng, std::vector<float>& out) {
  const size_t n_total = out.size();
  const double start = p.start_s * fs;
  const size_t i0 = (size_t)ceil(start);
  size_t i1 = (size_t)floor(p.stop_s * fs);
  if (i1 > n_total) i1 = n_total;
  if (i0 >= i1) return;

  std::vector<double> buf(i1 - i0, 0.0);

  // Modes of a string plucked at pick_pos and sensed at pickup_pos. A plucked
  // string's displacement modes fall as 1/k^2; a magnetic pickup senses
  // velocity, which brings that to 1/k. High modes decay faster, and string
  // stiffness stretches them slightly sharp.
  const double max_hz = 9000.0;  // rough pickup bandwidth (GUESS)
  for (int k = 1; k <= 200; ++k) {
    const double fk = k * p.hz * sqrt(1.0 + p.inharmonicity * k * k);
    if (fk > max_hz || fk > 0.45 * fs) break;
    const double a = sin(k * kPi * p.pick_pos) * sin(k * kPi * p.pickup_pos) / k;
    if (fabs(a) < 1e-6) continue;
    const double tau = p.decay_s / (1.0 + 0.02 * k * k);
    const double w = 2.0 * kPi * fk / fs;
    for (size_t i = 0; i < buf.size(); ++i) {
      const double t = (double)(i0 + i) - start;
      buf[i] += a * exp(-t / (tau * fs)) * sin(w * t);
    }
  }
  double peak = 1e-12;
  for (size_t i = 0; i < buf.size(); ++i) peak = fmax(peak, fabs(buf[i]));
  const double scale = p.amplitude / peak;

  // Pick attack: a few milliseconds of band-limited noise.
  const double burst_tau = 0.0015 * fs;
  double lp = 0.0;
  for (size_t i = 0; i < buf.size(); ++i) {
    double v = buf[i] * scale;
    const double t = (double)i;
    if (t < 8.0 * burst_tau) {
      lp += 0.35 * (rng.gauss() - lp);
      v += p.amplitude * p.pick_noise * lp * exp(-t / burst_tau);
    }
    out[i0 + i] += (float)v;
  }
  // Damp quickly when the string is stopped, rather than cutting to zero.
  if (i1 < n_total) {
    const double last = out[i1 - 1];
    for (size_t i = i1; i < n_total && i < i1 + (size_t)(0.004 * fs); ++i) {
      out[i] += (float)(last * exp(-(double)(i - i1) / (0.0008 * fs)));
    }
  }
}

void render_scene(const Scene& sc, Rng& rng, std::vector<float>& out) {
  const size_t n = (size_t)(sc.duration_s * sc.sample_rate);
  const int nch = sc.num_channels;
  std::vector<std::vector<float> > own(nch, std::vector<float>(n, 0.0f));
  for (int c = 0; c < nch; ++c) {
    for (size_t j = 0; j < sc.strings[c].size(); ++j) {
      render_pluck(sc.strings[c][j], sc.sample_rate, rng, own[c]);
    }
  }
  // Crosstalk is not modelled as a plain gain: part of it is low-passed, so
  // the bleed has a slightly different tone from the string's own channel
  // (GUESS at how real pickups behave; to be measured).
  std::vector<std::vector<float> > dull(nch, std::vector<float>(n, 0.0f));
  const double alpha = 1.0 - exp(-2.0 * kPi * 1500.0 / sc.sample_rate);
  for (int c = 0; c < nch; ++c) {
    double lp = 0.0;
    for (size_t i = 0; i < n; ++i) {
      lp += alpha * (own[c][i] - lp);
      dull[c][i] = (float)lp;
    }
  }
  const double hum_phase = rng.uniform(0.0, 2.0 * kPi);
  out.assign(n * nch, 0.0f);
  for (int c = 0; c < nch; ++c) {
    for (size_t i = 0; i < n; ++i) {
      double v = own[c][i];
      for (int k = 0; k < nch; ++k) {
        if (k == c) continue;
        const double g = sc.crosstalk[c][k];
        if (g != 0.0) v += g * (0.7 * own[k][i] + 0.3 * dull[k][i]);
      }
      const double t = i / sc.sample_rate;
      v += sc.hum_level * (sin(2.0 * kPi * 60.0 * t + hum_phase) +
                           0.3 * sin(2.0 * kPi * 180.0 * t + 2.0 * hum_phase));
      v += sc.noise_rms * rng.gauss();
      v += sc.dc_offset;
      if (sc.quantize_16bit) {
        double q = floor(v * 32768.0 + 0.5);
        if (q > 32767.0) q = 32767.0;
        if (q < -32768.0) q = -32768.0;
        v = q / 32768.0;
      }
      out[i * nch + c] = (float)v;
    }
  }
}

}  // namespace synth
