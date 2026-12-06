// Note checker core: confirms that an expected (string, fret) was played on
// that string, and rejects bleed from the neighbouring strings.
//
// This is verification, not free pitch detection. The caller says which note
// it expects; the checker waits for a pluck on that string's pickup channel
// and tests whether the signal there (a) is not just crosstalk from a
// neighbouring channel and (b) is periodic at the expected pitch.
//
// Portable C++11. No heap, no exceptions, no I/O, single-precision float only,
// so the same file builds for the ESP32-S3 and for host-side unit tests.
// All state lives in the NoteChecker object (about 70 kB with the defaults
// below); make it static or global, not a stack variable, on the MCU.
//
// Every numeric default in Config is a starting GUESS, tuned only against
// synthesized signals. Re-tune against bench recordings (milestone M1).
#pragma once

#include <stddef.h>
#include <stdint.h>

#ifndef NC_MAX_CHANNELS
#define NC_MAX_CHANNELS 6
#endif

// Per-channel history, in samples. Must be a power of two and hold the longest
// analysis window: periods_in_window periods of the lowest expected note.
// 2048 samples at 48 kHz is 42.7 ms, enough for 2.5 periods of a 73 Hz low D.
#ifndef NC_BUF_LEN
#define NC_BUF_LEN 2048
#endif

// Upper bound on the number of candidate lags searched around the expected
// period.
#ifndef NC_MAX_LAGS
#define NC_MAX_LAGS 192
#endif

namespace notecheck {

struct Config {
  float sample_rate_hz = 48000.0f;

  // Channels are indexed in physical string order, so channel c-1 and c+1 are
  // the strings next to channel c. open_hz[c] is that string's open pitch.
  // Per docs/spec: channel 0 is string 1 (high E), channel 5 is string 6
  // (low E). A two-channel bench rig must set open_hz for its two strings.
  uint8_t num_channels = 6;
  float open_hz[NC_MAX_CHANNELS] = {329.63f, 246.94f, 196.00f,
                                    146.83f, 110.00f, 82.41f};

  // Analysis hop. Onset detection and evaluation run once per hop.
  uint16_t hop_samples = 64;  // 1.33 ms at 48 kHz

  // --- Onset detection (per channel, on hop RMS; full scale is 1.0) ---
  float onset_abs_level = 0.008f;  // hop RMS must exceed this (GUESS)
  float onset_rise_ratio = 2.0f;   // ...and this multiple of the held envelope (GUESS)
  float envelope_hold_ms = 40.0f;  // decay time constant of the held envelope (GUESS)

  // --- Analysis window ---
  // The window starts at the onset and spans this many expected periods, but
  // never less than min_window_ms. This sets the latency floor:
  // about 2.5 periods = 30 ms on open low E, 8 ms on high E.
  float periods_in_window = 2.5f;  // (GUESS)
  float min_window_ms = 8.0f;      // (GUESS)

  // --- Bleed rejection ---
  // Largest crosstalk gain a neighbour can plausibly have into this channel.
  // Anything on this channel that a neighbour explains with a gain up to this
  // is treated as bleed and subtracted. Must be MEASURED on the real pickup.
  float xtalk_max_gain = 0.35f;     // about -9 dB (GUESS, deliberately generous)
  // After subtraction, at least this fraction of the channel's RMS must be
  // left, or the channel is judged to carry bleed only.
  float min_own_fraction = 0.5f;    // (GUESS)
  float min_own_level = 0.004f;     // absolute RMS floor for the remainder (GUESS)
  // The remainder must also be this much louder than the channel was just
  // before the onset. Stops a neighbour's bleed from "re-confirming" a note
  // that is still ringing on this string from earlier.
  float min_rise_over_previous = 1.4f;  // (GUESS)

  // --- Pitch check ---
  // Before the pitch check the window is low-passed at this multiple of the
  // expected fundamental. Stiff strings have sharp upper partials that drag
  // the measured pitch sharp, and the pick attack is mostly high-frequency
  // noise; the low partials carry the pitch. 0 disables the filter.
  float pitch_lowpass_harmonics = 6.0f;  // (GUESS)
  float pitch_tolerance_cents = 40.0f;  // accepted error around the expected note (GUESS)
  float search_cents = 100.0f;          // lag search half-width; the peak must fall inside it
  float min_clarity = 0.80f;            // normalised autocorrelation at the peak (GUESS)
  // Reject if the signal is nearly as periodic at 1/2 or 1/3 of the expected
  // period (an octave or a twelfth above, e.g. a 12th-fret harmonic).
  float octave_margin = 0.15f;          // (GUESS)

  // Give up on one onset after this long and wait for the next one.
  float evaluate_timeout_ms = 120.0f;   // (GUESS)

  // Input DC blocker corner frequency.
  float dc_block_hz = 20.0f;
};

enum class Verdict : uint8_t {
  Idle,     // nothing expected
  Waiting,  // armed; no confirmed note yet
  Hit,      // the expected note was confirmed on the expected string
};

// Why the most recent evaluation did not confirm. Diagnostic only.
enum class Reject : uint8_t {
  None,
  NoOnset,     // no pluck seen on the expected channel yet
  Weak,        // too little signal left after removing bleed
  Bleed,       // the channel is explained by a neighbouring channel
  Stale,       // nothing new on this string; it was already ringing this loud
  Unpitched,   // not periodic enough near the expected period
  WrongPitch,  // periodic, but not at the expected pitch
  Octave,      // periodic at a sub-multiple of the expected period
};

struct Result {
  Verdict verdict = Verdict::Idle;
  Reject last_reject = Reject::None;
  uint64_t onset_sample = 0;    // sample index where the pluck was detected
  uint64_t confirm_sample = 0;  // sample index at which Hit was declared
  float cents_error = 0.0f;     // measured minus expected, for the last pitched evaluation
  float clarity = 0.0f;         // normalised autocorrelation peak, 0..1
  float own_fraction = 0.0f;    // share of channel RMS not explained by neighbours
};

class NoteChecker {
 public:
  // Returns false if the config is unusable (bad channel count, hop, rate).
  bool init(const Config& cfg);

  // Arm the checker for one note. Returns false if the note cannot be checked
  // with the current buffer sizes (window too long, or too many lags).
  // Replaces any previous expectation.
  bool expect(uint8_t channel, uint8_t fret);
  bool expect_hz(uint8_t channel, float hz);
  void cancel();

  // Feed interleaved audio: frames[i * num_channels + c], nominal range -1..1.
  // Safe to call from the audio task; does not allocate or block.
  void process(const float* frames, size_t num_frames);

  const Result& result() const { return result_; }
  uint64_t samples_seen() const { return now_; }
  float expected_hz() const { return expected_hz_; }

 private:
  void on_hop();
  void evaluate();
  void copy_window(uint8_t channel, uint32_t len, float* dst) const;
  float nsdf(const float* x, uint32_t window, uint32_t lag) const;

  Config cfg_;
  bool ready_ = false;

  float ring_[NC_MAX_CHANNELS][NC_BUF_LEN];
  float dc_x1_[NC_MAX_CHANNELS];
  float dc_y1_[NC_MAX_CHANNELS];
  float dc_r_ = 0.0f;
  float hop_energy_[NC_MAX_CHANNELS];
  float envelope_[NC_MAX_CHANNELS];
  float envelope_decay_ = 0.0f;
  uint32_t hop_fill_ = 0;
  uint64_t now_ = 0;  // samples consumed so far

  // Current expectation
  bool armed_ = false;
  bool evaluating_ = false;
  uint8_t channel_ = 0;
  float expected_hz_ = 0.0f;
  float period_ = 0.0f;       // expected period, samples
  uint32_t span_ = 0;         // analysis window length, samples
  uint32_t lag_lo_ = 0;       // candidate lag range (inclusive)
  uint32_t lag_hi_ = 0;
  uint64_t onset_ = 0;
  float level_before_onset_ = 0.0f;
  uint64_t timeout_samples_ = 0;

  Result result_;

  float own_[NC_BUF_LEN];
  float other_[NC_BUF_LEN];
  float corr_[NC_MAX_LAGS];
};

}  // namespace notecheck
