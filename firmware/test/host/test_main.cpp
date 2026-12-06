// Host-side tests for the note checker.
//
// All audio used here is SYNTHESIZED PLACEHOLDER data (see synth.h) unless a
// manifest of real recordings is found in samples/m1/. The pass thresholds
// are the M1 starting targets from the build plan, which are guesses.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <algorithm>
#include <string>
#include <vector>

#include "note_checker.h"
#include "synth.h"
#include "wav.h"

using notecheck::Config;
using notecheck::NoteChecker;
using notecheck::Reject;
using notecheck::Verdict;

static int g_failures = 0;
static int g_checks = 0;

#define CHECK(cond)                                                     \
  do {                                                                  \
    ++g_checks;                                                         \
    if (!(cond)) {                                                      \
      ++g_failures;                                                     \
      printf("  FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);          \
    }                                                                   \
  } while (0)

static const char* reject_name(Reject r) {
  switch (r) {
    case Reject::None: return "none";
    case Reject::NoOnset: return "no-onset";
    case Reject::Weak: return "weak";
    case Reject::Bleed: return "bleed";
    case Reject::Stale: return "stale";
    case Reject::Unpitched: return "unpitched";
    case Reject::WrongPitch: return "wrong-pitch";
    case Reject::Octave: return "octave";
  }
  return "?";
}

static NoteChecker g_checker;  // large; keep it off the stack, as on the MCU

struct Outcome {
  bool hit = false;
  double confirm_ms = 0.0;  // time of confirmation from the start of the audio
  Reject last_reject = Reject::None;
  float cents = 0.0f;
};

// Replays interleaved audio through the checker the way firmware would:
// fixed-size blocks, expectation armed at arm_ms.
static Outcome replay(const Config& cfg, const std::vector<float>& frames,
                      int channel, int fret, double arm_ms) {
  Outcome out;
  if (!g_checker.init(cfg)) { printf("  init failed\n"); return out; }
  const size_t nch = cfg.num_channels;
  const size_t total = frames.size() / nch;
  const size_t block = 96;  // 2 ms at 48 kHz, like an I2S DMA buffer
  const size_t arm_at = (size_t)(arm_ms * 0.001 * cfg.sample_rate_hz);
  bool armed = false;
  for (size_t pos = 0; pos < total; pos += block) {
    if (!armed && pos >= arm_at) {
      if (!g_checker.expect((uint8_t)channel, (uint8_t)fret)) {
        printf("  expect(%d, %d) refused\n", channel, fret);
        return out;
      }
      armed = true;
    }
    const size_t n = std::min(block, total - pos);
    g_checker.process(&frames[pos * nch], n);
    if (g_checker.result().verdict == Verdict::Hit) {
      out.hit = true;
      out.confirm_ms = 1000.0 * g_checker.result().confirm_sample / cfg.sample_rate_hz;
      break;
    }
  }
  out.last_reject = g_checker.result().last_reject;
  out.cents = g_checker.result().cents_error;
  return out;
}

// ---------------------------------------------------------------------------
// Two-string bench rig model. Channel 0 is the higher string, channel 1 the
// lower one (same order as the spec: lower channel number = higher pitch).
// ---------------------------------------------------------------------------

struct Rig {
  const char* name;
  double open_hz[2];
  const char* string_name[2];
  double decay_s[2];
  double inharmonicity[2];
  double latency_target_ms[2];  // 0 = no target in the plan for this string
};

static const Rig kRigs[] = {
    {"B + high E", {329.63, 246.94}, {"high E", "B"}, {1.5, 1.8}, {3e-5, 5e-5}, {15.0, 0.0}},
    {"low E + A", {110.00, 82.41}, {"A", "low E"}, {2.5, 3.0}, {8e-5, 1.2e-4}, {0.0, 40.0}},
};

static const double kLeadS = 0.10;   // silence before anything happens
static const double kEarlyS = 0.12;  // an earlier note, where the case has one
static const double kArmS = 0.42;    // expectation armed
static const double kPluckS = 0.47;  // the pluck under test
static const double kEndS = 0.75;

static Config rig_config(const Rig& rig) {
  Config cfg;
  cfg.sample_rate_hz = 48000.0f;
  cfg.num_channels = 2;
  cfg.open_hz[0] = (float)rig.open_hz[0];
  cfg.open_hz[1] = (float)rig.open_hz[1];
  return cfg;
}

static synth::Pluck make_pluck(const Rig& rig, int ch, double fret, double start_s,
                               synth::Rng& rng) {
  synth::Pluck p;
  // Up to +/-10 cents of tuning and fretting error.
  p.hz = rig.open_hz[ch] * pow(2.0, fret / 12.0) * pow(2.0, rng.uniform(-10, 10) / 1200.0);
  p.start_s = start_s + rng.uniform(0.0, 0.004);
  p.amplitude = rng.uniform(0.08, 0.8);
  // Sounding length shrinks as you fret higher, so fixed distances from the
  // bridge become larger fractions of it. 648 mm scale.
  const double length_mm = 648.0 / pow(2.0, fret / 12.0);
  p.pick_pos = rng.uniform(50.0, 160.0) / length_mm;
  p.pickup_pos = rng.uniform(15.0, 25.0) / length_mm;
  p.decay_s = rig.decay_s[ch] * rng.uniform(0.6, 1.2);
  p.inharmonicity = rig.inharmonicity[ch];
  p.pick_noise = rng.uniform(0.05, 0.3);
  return p;
}

static synth::Scene make_scene(synth::Rng& rng) {
  synth::Scene sc;
  sc.duration_s = kEndS;
  sc.strings.resize(2);
  sc.crosstalk.assign(2, std::vector<double>(2, 0.0));
  // Crosstalk between adjacent strings: -30 to -14 dB, either polarity (GUESS).
  for (int c = 0; c < 2; ++c) {
    const double g = pow(10.0, rng.uniform(-30.0, -14.0) / 20.0);
    sc.crosstalk[c][1 - c] = rng.uniform() < 0.5 ? g : -g;
  }
  sc.noise_rms = rng.uniform(0.0003, 0.002);
  sc.hum_level = rng.uniform(0.0, 0.004);
  sc.dc_offset = rng.uniform(-0.02, 0.02);
  return sc;
}

// The fret on the other string that sounds the same pitch, or -1.
// Adjacent strings in these rigs are a fourth (5 frets) apart.
static int unison_fret(int ch, int fret) {
  const int other = ch == 0 ? fret + 5 : fret - 5;
  return (other >= 0 && other <= 20) ? other : -1;
}

struct Tally {
  int total = 0;
  int hits = 0;
  std::vector<double> latency_ms;
  int rejects[8] = {0};
  void add(const Outcome& o, double pluck_ms) {
    ++total;
    if (o.hit) {
      ++hits;
      latency_ms.push_back(o.confirm_ms - pluck_ms);
    } else {
      ++rejects[(int)o.last_reject];
    }
  }
  double rate() const { return total ? 100.0 * hits / total : 0.0; }
  double pct(double p) const {
    if (latency_ms.empty()) return 0.0;
    std::vector<double> v = latency_ms;
    std::sort(v.begin(), v.end());
    size_t i = (size_t)ceil(p * v.size());
    if (i > 0) --i;
    return v[i];
  }
  void print_rejects() const {
    for (int r = 0; r < 8; ++r) {
      if (rejects[r]) printf(" %s=%d", reject_name((Reject)r), rejects[r]);
    }
  }
};

enum CorrectKind { kNeighbourSilent, kNeighbourRinging, kNeighbourUnison, kRepluck };
enum WrongKind { kBleedUnison, kBleedOther, kBleedOverStaleRing, kWrongFret, kOctaveUp, kNoiseOnly };

// A correct note: must be confirmed.
static Outcome run_correct(const Rig& rig, int ch, int fret, CorrectKind kind,
                           synth::Rng& rng, double* pluck_ms) {
  synth::Scene sc = make_scene(rng);
  synth::Pluck target = make_pluck(rig, ch, fret, kPluckS, rng);
  *pluck_ms = target.start_s * 1000.0;
  const int nb = 1 - ch;
  if (kind == kNeighbourRinging) {
    int other;
    do { other = rng.range(0, 12); } while (other == unison_fret(ch, fret));
    sc.strings[nb].push_back(make_pluck(rig, nb, other, kEarlyS, rng));
  } else if (kind == kNeighbourUnison) {
    sc.strings[nb].push_back(make_pluck(rig, nb, unison_fret(ch, fret), kEarlyS, rng));
  } else if (kind == kRepluck) {
    // The same note is already ringing on this string and is picked again.
    synth::Pluck first = make_pluck(rig, ch, fret, kEarlyS, rng);
    first.stop_s = target.start_s;
    sc.strings[ch].push_back(first);
  }
  sc.strings[ch].push_back(target);
  std::vector<float> audio;
  synth::render_scene(sc, rng, audio);
  return replay(rig_config(rig), audio, ch, fret, kArmS * 1000.0);
}

// Something other than the expected note on the expected string: must not be
// confirmed.
static Outcome run_wrong(const Rig& rig, int ch, int fret, WrongKind kind,
                         synth::Rng& rng) {
  synth::Scene sc = make_scene(rng);
  const int nb = 1 - ch;
  switch (kind) {
    case kBleedUnison:  // neighbour plays the very same pitch
      sc.strings[nb].push_back(make_pluck(rig, nb, unison_fret(ch, fret), kPluckS, rng));
      break;
    case kBleedOther:
      sc.strings[nb].push_back(make_pluck(rig, nb, rng.range(0, 12), kPluckS, rng));
      break;
    case kBleedOverStaleRing: {
      // The expected note still rings on the expected string from earlier;
      // the player then hits the neighbouring string instead of re-picking.
      sc.strings[ch].push_back(make_pluck(rig, ch, fret, kEarlyS, rng));
      const int u = unison_fret(ch, fret);
      sc.strings[nb].push_back(
          make_pluck(rig, nb, (u >= 0 && rng.uniform() < 0.5) ? u : rng.range(0, 12), kPluckS, rng));
      break;
    }
    case kWrongFret: {
      static const int kOffsets[] = {-2, -1, 1, 2, 3, 5, 7};
      int wrong;
      do { wrong = fret + kOffsets[rng.range(0, 6)]; } while (wrong < 0);
      sc.strings[ch].push_back(make_pluck(rig, ch, wrong, kPluckS, rng));
      break;
    }
    case kOctaveUp:
      sc.strings[ch].push_back(make_pluck(rig, ch, fret + 12, kPluckS, rng));
      break;
    case kNoiseOnly:
      sc.noise_rms = rng.uniform(0.001, 0.006);
      sc.hum_level = rng.uniform(0.002, 0.012);
      break;
  }
  std::vector<float> audio;
  synth::render_scene(sc, rng, audio);
  return replay(rig_config(rig), audio, ch, fret, kArmS * 1000.0);
}

// ---------------------------------------------------------------------------

static void test_api() {
  printf("API and config checks\n");
  Config cfg;
  cfg.num_channels = 0;
  CHECK(!g_checker.init(cfg));
  cfg = Config();
  cfg.num_channels = 2;
  CHECK(g_checker.init(cfg));
  CHECK(g_checker.result().verdict == Verdict::Idle);
  CHECK(!g_checker.expect(2, 0));           // channel out of range
  CHECK(!g_checker.expect_hz(0, 30.0f));    // window would not fit the buffer
  CHECK(!g_checker.expect_hz(0, 6000.0f));  // too few samples per period
  CHECK(g_checker.expect(0, 0));
  CHECK(g_checker.result().verdict == Verdict::Waiting);
  CHECK(fabsf(g_checker.expected_hz() - 329.63f) < 0.01f);
  CHECK(g_checker.expect(1, 12));
  CHECK(fabsf(g_checker.expected_hz() - 2.0f * 246.94f) < 0.01f);
  g_checker.cancel();
  CHECK(g_checker.result().verdict == Verdict::Idle);

  // Every fret of every string in standard tuning must be checkable with the
  // default buffer sizes at 48 kHz.
  cfg = Config();
  CHECK(g_checker.init(cfg));
  bool all = true;
  for (int c = 0; c < 6; ++c)
    for (int f = 0; f <= 22; ++f) all = all && g_checker.expect((uint8_t)c, (uint8_t)f);
  CHECK(all);

  // Silence in, nothing out.
  CHECK(g_checker.expect(0, 0));
  std::vector<float> zeros(6 * 4800, 0.0f);
  g_checker.process(zeros.data(), 4800);
  CHECK(g_checker.result().verdict == Verdict::Waiting);
  CHECK(g_checker.result().last_reject == Reject::NoOnset);
}

static void test_single_cases() {
  printf("Hand-picked cases (synthesized placeholder audio)\n");
  const Rig& rig = kRigs[1];
  synth::Rng rng(7);
  double pluck_ms = 0.0;
  Outcome o = run_correct(rig, 1, 0, kNeighbourSilent, rng, &pluck_ms);
  CHECK(o.hit);
  printf("  open low E measured %+.1f cents from nominal\n", (double)o.cents);
  CHECK(fabsf(o.cents) < 25.0f);
  o = run_wrong(rig, 1, 5, kBleedUnison, rng);
  CHECK(!o.hit);
  CHECK(o.last_reject == Reject::Bleed);
  o = run_wrong(rig, 1, 3, kWrongFret, rng);
  CHECK(!o.hit);
  o = run_wrong(rig, 1, 0, kOctaveUp, rng);
  CHECK(!o.hit);
  o = run_wrong(rig, 1, 0, kNoiseOnly, rng);
  CHECK(!o.hit);
}

static void test_wav_roundtrip() {
  printf("WAV replay path\n");
  const Rig& rig = kRigs[0];
  synth::Rng rng(11);
  synth::Scene sc = make_scene(rng);
  sc.strings[0].push_back(make_pluck(rig, 0, 3, kPluckS, rng));
  WavData wav;
  wav.sample_rate = 48000;
  wav.num_channels = 2;
  synth::render_scene(sc, rng, wav.frames);
  const std::string path = "build/roundtrip_SYNTHETIC.wav";
  CHECK(wav_write(path, wav));
  WavData back;
  std::string err;
  CHECK(wav_read(path, &back, &err));
  CHECK(back.sample_rate == 48000 && back.num_channels == 2);
  CHECK(back.frames.size() == wav.frames.size());
  Outcome o = replay(rig_config(rig), back.frames, 0, 3, kArmS * 1000.0);
  CHECK(o.hit);
  o = replay(rig_config(rig), back.frames, 1, 8, kArmS * 1000.0);  // same pitch, other string
  CHECK(!o.hit);
}

static void test_m1_targets(int cases_per_cell) {
  printf("M1 targets on SYNTHESIZED PLACEHOLDER audio (%d cases per cell)\n", cases_per_cell);
  static const char* kCorrectNames[] = {"neighbour silent", "neighbour ringing, other note",
                                        "neighbour ringing, same pitch", "re-pick of a ringing note"};
  static const char* kWrongNames[] = {"neighbour plays same pitch", "neighbour plays other note",
                                      "neighbour hit while note still rings", "wrong fret, right string",
                                      "octave up, right string", "noise and hum only"};
  Tally confirm_all, bleed_all, repick_all;
  for (size_t r = 0; r < sizeof(kRigs) / sizeof(kRigs[0]); ++r) {
    const Rig& rig = kRigs[r];
    synth::Rng rng(1000 + r);
    for (int ch = 0; ch < 2; ++ch) {
      printf("  %s string (rig: %s)\n", rig.string_name[ch], rig.name);
      Tally latency;
      for (int kind = 0; kind < 4; ++kind) {
        Tally t;
        for (int i = 0; i < cases_per_cell; ++i) {
          int fret = rng.range(0, 15);
          if (kind == kNeighbourUnison) {
            while (unison_fret(ch, fret) < 0) fret = rng.range(0, 15);
          }
          double pluck_ms = 0.0;
          Outcome o = run_correct(rig, ch, fret, (CorrectKind)kind, rng, &pluck_ms);
          t.add(o, pluck_ms);
          if (kind == kRepluck) {
            repick_all.add(o, pluck_ms);
          } else {
            confirm_all.add(o, pluck_ms);
            latency.add(o, pluck_ms);
          }
        }
        printf("    confirm  %-38s %5.1f%%  p50 %4.1f ms  p95 %4.1f ms  misses:", kCorrectNames[kind],
               t.rate(), t.pct(0.5), t.pct(0.95));
        t.print_rejects();
        printf("\n");
      }
      // Latency on open strings is the worst case (longest period).
      Tally open;
      for (int i = 0; i < cases_per_cell; ++i) {
        double pluck_ms = 0.0;
        const Outcome o = run_correct(rig, ch, 0, kNeighbourSilent, rng, &pluck_ms);
        open.add(o, pluck_ms);
      }
      printf("    latency  all frets p95 %.1f ms, max %.1f ms; open string p95 %.1f ms, max %.1f ms",
             latency.pct(0.95), latency.pct(1.0), open.pct(0.95), open.pct(1.0));
      if (rig.latency_target_ms[ch] > 0.0) {
        printf("  (target %.0f ms)", rig.latency_target_ms[ch]);
        CHECK(latency.pct(0.95) <= rig.latency_target_ms[ch]);
        CHECK(open.pct(0.95) <= rig.latency_target_ms[ch]);
      }
      printf("\n");
      for (int kind = 0; kind < 6; ++kind) {
        Tally t;
        for (int i = 0; i < cases_per_cell; ++i) {
          int fret = rng.range(0, 10);
          if (kind == kBleedUnison) {
            while (unison_fret(ch, fret) < 0) fret = rng.range(0, 10);
          }
          Outcome o = run_wrong(rig, ch, fret, (WrongKind)kind, rng);
          t.add(o, 0.0);
          if (kind <= kBleedOverStaleRing) bleed_all.add(o, 0.0);
        }
        printf("    false hit  %-36s %5.1f%%  rejected as:", kWrongNames[kind], t.rate());
        t.print_rejects();
        printf("\n");
        if (kind > kBleedOverStaleRing) CHECK(t.rate() < 5.0);
      }
    }
  }
  printf("  OVERALL correct notes confirmed: %.1f%% of %d (target >= 95%%)\n",
         confirm_all.rate(), confirm_all.total);
  printf("  OVERALL false hits from the neighbouring string: %.1f%% of %d (target < 5%%)\n",
         bleed_all.rate(), bleed_all.total);
  printf("  NOT COUNTED above, known limitation: re-pick of a still-ringing note confirmed %.1f%% of %d\n",
         repick_all.rate(), repick_all.total);
  CHECK(confirm_all.rate() >= 95.0);
  CHECK(bleed_all.rate() < 5.0);
}

// Replays real recordings listed in a manifest, if there is one.
//   # open_hz=329.63,246.94        (one value per channel in the WAV files)
//   wav,expect_channel,expect_fret,should_confirm,pluck_ms
//   high_e_open_01.wav,0,0,1,512.0
static void test_recordings(const std::string& dir) {
  const std::string manifest = dir + "/manifest.csv";
  FILE* f = fopen(manifest.c_str(), "r");
  if (!f) {
    printf("Recorded audio: none found at %s, skipped\n", manifest.c_str());
    return;
  }
  printf("Recorded audio from %s\n", manifest.c_str());
  Config cfg;
  cfg.num_channels = 0;
  Tally should, should_not;
  char line[1024];
  while (fgets(line, sizeof(line), f)) {
    if (strncmp(line, "# open_hz=", 10) == 0) {
      char* p = line + 10;
      while (*p && cfg.num_channels < NC_MAX_CHANNELS) {
        cfg.open_hz[cfg.num_channels++] = (float)strtod(p, &p);
        if (*p == ',') ++p; else break;
      }
      continue;
    }
    if (line[0] == '#' || line[0] == '\n' || strncmp(line, "wav,", 4) == 0) continue;
    char name[512];
    int ch = 0, fret = 0, confirm = 0;
    double pluck_ms = 0.0;
    if (sscanf(line, "%511[^,],%d,%d,%d,%lf", name, &ch, &fret, &confirm, &pluck_ms) < 4) {
      printf("  bad manifest line: %s", line);
      CHECK(false);
      continue;
    }
    WavData wav;
    std::string err;
    if (!wav_read(dir + "/" + name, &wav, &err)) {
      printf("  %s\n", err.c_str());
      CHECK(false);
      continue;
    }
    if (wav.num_channels != cfg.num_channels) {
      printf("  %s has %d channels but the manifest's open_hz lists %d\n", name,
             wav.num_channels, cfg.num_channels);
      CHECK(false);
      continue;
    }
    cfg.sample_rate_hz = (float)wav.sample_rate;
    const double arm_ms = pluck_ms > 50.0 ? pluck_ms - 50.0 : 0.0;
    Outcome o = replay(cfg, wav.frames, ch, fret, arm_ms);
    (confirm ? should : should_not).add(o, pluck_ms);
    if (o.hit != (confirm != 0)) {
      printf("  %s: expected %s, got %s (last reject: %s)\n", name, confirm ? "confirm" : "no confirm",
             o.hit ? "confirm" : "no confirm", reject_name(o.last_reject));
    }
  }
  fclose(f);
  printf("  confirmed %.1f%% of %d correct notes (p95 %.1f ms); false hits %.1f%% of %d\n",
         should.rate(), should.total, should.pct(0.95), should_not.rate(), should_not.total);
  if (should.total) CHECK(should.rate() >= 95.0);
  if (should_not.total) CHECK(should_not.rate() < 5.0);
}

int main(int argc, char** argv) {
  int cases = 60;
  std::string recordings = "../../../samples/m1";
  for (int i = 1; i < argc; ++i) {
    if (strncmp(argv[i], "--cases=", 8) == 0) cases = atoi(argv[i] + 8);
    if (strncmp(argv[i], "--recordings=", 13) == 0) recordings = argv[i] + 13;
  }
  test_api();
  test_single_cases();
  test_wav_roundtrip();
  test_m1_targets(cases);
  test_recordings(recordings);
  printf("%d checks, %d failed\n", g_checks, g_failures);
  return g_failures ? 1 : 0;
}
