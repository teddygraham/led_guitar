#include "note_checker.h"

#include <math.h>
#include <string.h>

namespace notecheck {

namespace {

const float kTwoPi = 6.28318530718f;

float cents_to_ratio(float cents) { return powf(2.0f, cents / 1200.0f); }

float dot(const float* a, const float* b, uint32_t n) {
  float s = 0.0f;
  for (uint32_t i = 0; i < n; ++i) s += a[i] * b[i];
  return s;
}

}  // namespace

bool NoteChecker::init(const Config& cfg) {
  ready_ = false;
  if (cfg.num_channels == 0 || cfg.num_channels > NC_MAX_CHANNELS) return false;
  if (cfg.sample_rate_hz <= 0.0f) return false;
  if (cfg.hop_samples == 0 || cfg.hop_samples > NC_BUF_LEN / 4) return false;
  if ((NC_BUF_LEN & (NC_BUF_LEN - 1)) != 0) return false;

  cfg_ = cfg;
  memset(ring_, 0, sizeof(ring_));
  memset(dc_x1_, 0, sizeof(dc_x1_));
  memset(dc_y1_, 0, sizeof(dc_y1_));
  memset(hop_energy_, 0, sizeof(hop_energy_));
  memset(envelope_, 0, sizeof(envelope_));
  dc_r_ = 1.0f - kTwoPi * cfg_.dc_block_hz / cfg_.sample_rate_hz;
  const float hop_ms = 1000.0f * cfg_.hop_samples / cfg_.sample_rate_hz;
  envelope_decay_ = expf(-hop_ms / cfg_.envelope_hold_ms);
  timeout_samples_ =
      (uint64_t)(cfg_.evaluate_timeout_ms * 0.001f * cfg_.sample_rate_hz);
  hop_fill_ = 0;
  now_ = 0;
  armed_ = false;
  evaluating_ = false;
  result_ = Result();
  ready_ = true;
  return true;
}

bool NoteChecker::expect(uint8_t channel, uint8_t fret) {
  if (!ready_ || channel >= cfg_.num_channels) return false;
  return expect_hz(channel, cfg_.open_hz[channel] * powf(2.0f, fret / 12.0f));
}

bool NoteChecker::expect_hz(uint8_t channel, float hz) {
  if (!ready_ || channel >= cfg_.num_channels || hz <= 0.0f) return false;

  const float period = cfg_.sample_rate_hz / hz;
  const float search = cents_to_ratio(cfg_.search_cents);
  // One extra lag on each side so the peak can be interpolated.
  const uint32_t lag_lo = (uint32_t)floorf(period / search) - 1;
  const uint32_t lag_hi = (uint32_t)ceilf(period * search) + 1;
  uint32_t span = (uint32_t)ceilf(cfg_.periods_in_window * period);
  const uint32_t min_span =
      (uint32_t)ceilf(cfg_.min_window_ms * 0.001f * cfg_.sample_rate_hz);
  if (span < min_span) span = min_span;

  // Need a few samples per period for the sub-multiple check to mean anything,
  // room for the lag table, and a correlation window of at least one period.
  if (period < 12.0f) return false;
  if (lag_hi - lag_lo + 1 > NC_MAX_LAGS) return false;
  if (span > NC_BUF_LEN) return false;
  if (span < lag_hi + (uint32_t)period) return false;

  channel_ = channel;
  expected_hz_ = hz;
  period_ = period;
  lag_lo_ = lag_lo;
  lag_hi_ = lag_hi;
  span_ = span;
  armed_ = true;
  evaluating_ = false;
  result_ = Result();
  result_.verdict = Verdict::Waiting;
  result_.last_reject = Reject::NoOnset;
  return true;
}

void NoteChecker::cancel() {
  armed_ = false;
  evaluating_ = false;
  result_ = Result();
}

void NoteChecker::process(const float* frames, size_t num_frames) {
  if (!ready_) return;
  const uint8_t nch = cfg_.num_channels;
  for (size_t i = 0; i < num_frames; ++i) {
    const uint32_t pos = (uint32_t)(now_ & (NC_BUF_LEN - 1));
    for (uint8_t c = 0; c < nch; ++c) {
      const float x = frames[i * nch + c];
      const float y = x - dc_x1_[c] + dc_r_ * dc_y1_[c];
      dc_x1_[c] = x;
      dc_y1_[c] = y;
      ring_[c][pos] = y;
      hop_energy_[c] += y * y;
    }
    ++now_;
    if (++hop_fill_ == cfg_.hop_samples) {
      hop_fill_ = 0;
      on_hop();
    }
  }
}

void NoteChecker::on_hop() {
  // Onset detection runs on every channel all the time, so the envelopes are
  // already warm when an expectation moves to another string.
  bool onset = false;
  float level_before = 0.0f;
  for (uint8_t c = 0; c < cfg_.num_channels; ++c) {
    const float rms = sqrtf(hop_energy_[c] / cfg_.hop_samples);
    hop_energy_[c] = 0.0f;
    if (c == channel_ && rms > cfg_.onset_abs_level &&
        rms > cfg_.onset_rise_ratio * envelope_[c]) {
      onset = true;
      level_before = envelope_[c];
    }
    const float held = envelope_[c] * envelope_decay_;
    envelope_[c] = rms > held ? rms : held;
  }

  if (!armed_ || result_.verdict == Verdict::Hit) return;

  if (onset) {
    // A fresh pluck (or fresh bleed) restarts the evaluation from here.
    onset_ = now_ - cfg_.hop_samples;
    evaluating_ = true;
    level_before_onset_ = level_before;
    result_.onset_sample = onset_;
  }
  if (!evaluating_) return;

  const uint64_t age = now_ - onset_;
  if (age >= span_) evaluate();
  if (result_.verdict != Verdict::Hit && age > timeout_samples_ + span_) {
    evaluating_ = false;  // keep last_reject; wait for the next onset
  }
}

void NoteChecker::copy_window(uint8_t channel, uint32_t len, float* dst) const {
  const uint32_t mask = NC_BUF_LEN - 1;
  const uint32_t start = (uint32_t)((now_ - len) & mask);
  const uint32_t first = (start + len <= NC_BUF_LEN) ? len : NC_BUF_LEN - start;
  memcpy(dst, &ring_[channel][start], first * sizeof(float));
  if (first < len) {
    memcpy(dst + first, &ring_[channel][0], (len - first) * sizeof(float));
  }
}

// Normalised square difference function (McLeod & Wyvill): 1.0 means the
// window repeats exactly after `lag` samples; insensitive to decay.
float NoteChecker::nsdf(const float* x, uint32_t window, uint32_t lag) const {
  float acf = 0.0f;
  float energy = 0.0f;
  const float* y = x + lag;
  for (uint32_t i = 0; i < window; ++i) {
    acf += x[i] * y[i];
    energy += x[i] * x[i] + y[i] * y[i];
  }
  return energy > 1e-20f ? 2.0f * acf / energy : 0.0f;
}

void NoteChecker::evaluate() {
  const uint32_t n = span_;
  copy_window(channel_, n, own_);
  const float raw_energy = dot(own_, own_, n);

  // 1. Bleed. Fit each neighbouring channel to this one by least squares and
  //    subtract it, but never with more gain than real crosstalk could have.
  //    Pure bleed is removed almost entirely; a note genuinely played on this
  //    string survives, even when a neighbour is ringing at the same pitch.
  for (int side = -1; side <= 1; side += 2) {
    const int nb = (int)channel_ + side;
    if (nb < 0 || nb >= (int)cfg_.num_channels) continue;
    copy_window((uint8_t)nb, n, other_);
    const float nn = dot(other_, other_, n);
    if (nn <= 1e-20f) continue;
    float g = dot(own_, other_, n) / nn;
    if (g > cfg_.xtalk_max_gain) g = cfg_.xtalk_max_gain;
    if (g < -cfg_.xtalk_max_gain) g = -cfg_.xtalk_max_gain;
    for (uint32_t i = 0; i < n; ++i) own_[i] -= g * other_[i];
  }
  const float own_energy = dot(own_, own_, n);
  const float own_rms = sqrtf(own_energy / n);
  result_.own_fraction =
      raw_energy > 1e-20f ? sqrtf(own_energy / raw_energy) : 0.0f;

  if (result_.own_fraction < cfg_.min_own_fraction) {
    result_.last_reject = Reject::Bleed;
    return;
  }
  if (own_rms < cfg_.min_own_level) {
    result_.last_reject = Reject::Weak;
    return;
  }
  if (own_rms < cfg_.min_rise_over_previous * level_before_onset_) {
    result_.last_reject = Reject::Stale;
    return;
  }

  // 2. Pitch. Search lags around the expected period only. The best lag must
  //    be a real peak inside the search range (a note a fret or more away
  //    peaks outside it) and must sit within the tolerance.
  if (cfg_.pitch_lowpass_harmonics > 0.0f) {
    // Two cascaded one-pole low-passes, primed with the first sample.
    const float k = 1.0f - expf(-kTwoPi * cfg_.pitch_lowpass_harmonics *
                                expected_hz_ / cfg_.sample_rate_hz);
    float s1 = own_[0], s2 = own_[0];
    for (uint32_t i = 0; i < n; ++i) {
      s1 += k * (own_[i] - s1);
      s2 += k * (s1 - s2);
      own_[i] = s2;
    }
  }
  const uint32_t window = n - lag_hi_;
  const uint32_t count = lag_hi_ - lag_lo_ + 1;
  uint32_t best = 0;
  for (uint32_t k = 0; k < count; ++k) {
    corr_[k] = nsdf(own_, window, lag_lo_ + k);
    if (corr_[k] > corr_[best]) best = k;
  }
  result_.clarity = corr_[best];
  if (best == 0 || best == count - 1) {
    result_.last_reject =
        corr_[best] >= cfg_.min_clarity ? Reject::WrongPitch : Reject::Unpitched;
    return;
  }
  // Parabolic interpolation of the peak for sub-sample lag resolution.
  const float a = corr_[best - 1], b = corr_[best], c = corr_[best + 1];
  const float denom = a - 2.0f * b + c;
  const float shift = denom < -1e-12f ? 0.5f * (a - c) / denom : 0.0f;
  const float lag = (float)(lag_lo_ + best) + shift;
  result_.clarity = b - 0.25f * (a - c) * shift;
  result_.cents_error = 1200.0f * log2f(period_ / lag);

  if (result_.clarity < cfg_.min_clarity) {
    result_.last_reject = Reject::Unpitched;
    return;
  }
  if (fabsf(result_.cents_error) > cfg_.pitch_tolerance_cents) {
    result_.last_reject = Reject::WrongPitch;
    return;
  }

  // 3. Octave guard. A note an octave (or a twelfth) above also repeats at the
  //    expected period. If the signal is about as periodic at 1/2 or 1/3 of
  //    it, the real pitch is higher than expected.
  const float tol = cents_to_ratio(cfg_.pitch_tolerance_cents);
  for (uint32_t div = 2; div <= 3; ++div) {
    const float sub = lag / (float)div;
    uint32_t lo = (uint32_t)floorf(sub / tol);
    const uint32_t hi = (uint32_t)ceilf(sub * tol);
    if (lo < 2) lo = 2;
    float sub_best = -1.0f;
    for (uint32_t l = lo; l <= hi; ++l) {
      const float v = nsdf(own_, window, l);
      if (v > sub_best) sub_best = v;
    }
    if (sub_best > result_.clarity - cfg_.octave_margin) {
      result_.last_reject = Reject::Octave;
      return;
    }
  }

  result_.verdict = Verdict::Hit;
  result_.last_reject = Reject::None;
  result_.confirm_sample = now_;
  evaluating_ = false;
}

}  // namespace notecheck
