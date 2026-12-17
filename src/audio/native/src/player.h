// Sound from the app on its way to an output: stdin brings 48 kHz stereo float32, the output takes it
// at the speed of its own clock. The speed is bent by up to 0.2 % to keep a few milliseconds waiting
// (as audio/driftBuffer.ts does for what is captured).
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <thread>
#include <vector>

#include "output.h"

class Player {
 public:
  Player() : ring_(SIZE * 2), table_((PHASES + 1) * TAPS) {
    const double pi = 3.14159265358979323846;
    for (int p = 0; p <= PHASES; p++) {
      double sum = 0;
      for (int t = 0; t < TAPS; t++) {
        const double x = t - HALF + 1 - (double)p / PHASES, w = x / HALF;
        const double v = std::fabs(w) >= 1 ? 0 : bessel(7 * std::sqrt(1 - w * w)) * (x == 0 ? 1 : std::sin(pi * x) / (pi * x));
        table_[p * TAPS + t] = (float)v;
        sum += v;
      }
      for (int t = 0; t < TAPS; t++) table_[p * TAPS + t] /= (float)sum;
    }
  }

  /** Reads stdin from now on. The program ends with it. */
  void start() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
#endif
    std::thread([this] {
      std::vector<char> b(1 << 16);
      size_t kept = 0;
      for (;;) {
        const auto n = TAP_READ(0, b.data() + kept, (unsigned)(b.size() - kept));
        if (n <= 0) std::_Exit(0);
        kept += (size_t)n;
        const size_t frames = kept / 8;
        write((const float*)b.data(), frames);
        kept -= frames * 8;
        memmove(b.data(), b.data() + frames * 8, kept);
      }
    }).detach();
  }

  /** The output was opened (again): what waited until now is old. */
  void reset() {
    std::lock_guard<std::mutex> lock(mutex_);
    playing_ = false;
    at_ = (double)written_;
  }

  /** The next frames for the output, silence where there are none. */
  void read(float* to, uint32_t frames) {
    std::lock_guard<std::mutex> lock(mutex_);
    const double start = (want_ + BURST_MS) * 48.0;
    if (!playing_) {
      if (waiting() < start) return (void)memset(to, 0, frames * 8);
      at_ = (double)written_ - HALF - start;
      playing_ = true;
      ramp_ = 0;
      bend_ = 0;
      lowest_ = 1e9;
      sinceCheck_ = 0;
    }
    const double step = 1 + bend_;
    const uint32_t there = (uint32_t)std::clamp((waiting() - 1) / step, 0.0, (double)frames);
    for (uint32_t i = 0; i < there; i++, at_ += step) {
      const int64_t base = (int64_t)at_;
      const double phase = (at_ - (double)base) * PHASES;
      const int p = (int)phase;
      const float b = (float)(phase - p), a = 1 - b;
      const float* k = &table_[p * TAPS];
      float l = 0, r = 0;
      for (int t = 0; t < TAPS; t++) {
        const size_t o = (size_t)(base - HALF + 1 + t + SIZE) & (SIZE - 1);
        const float c = k[t] * a + k[t + TAPS] * b;
        l += ring_[o * 2] * c;
        r += ring_[o * 2 + 1] * c;
      }
      const float g = ramp_ < RAMP ? (float)++ramp_ / RAMP : 1;
      to[i * 2] = l * g;
      to[i * 2 + 1] = r * g;
    }
    if (there < frames) {  // ran out: fade, and keep more waiting from now on
      const uint32_t n = std::min<uint32_t>(RAMP, there);
      for (uint32_t i = 0; i < n; i++) {
        to[(there - 1 - i) * 2] *= (float)i / n;
        to[(there - 1 - i) * 2 + 1] *= (float)i / n;
      }
      memset(to + there * 2, 0, (frames - there) * 8);
      playing_ = false;
      want_ = std::min(want_ + 4, 60.0);
      return;
    }
    lowest_ = std::min(lowest_, waiting() / 48.0);
    if ((sinceCheck_ += frames) < 48000) return;
    const double over = lowest_ - want_;
    if (over > 60) playing_ = false;  // far behind: go on from the newest
    bend_ = std::clamp(over * 0.0004, -0.002, 0.002);
    lowest_ = 1e9;
    sinceCheck_ = 0;
  }

 private:
  static constexpr int PHASES = 256, HALF = 8, TAPS = HALF * 2, RAMP = 96;
  static constexpr size_t SIZE = 1 << 16;
  /** The app mixes in pieces of up to 20 ms. */
  static constexpr double BURST_MS = 16;

  static double bessel(double x) {
    double sum = 1, term = 1;
    for (int k = 1; term > 1e-9 * sum; k++) sum += term *= (x / (2 * k)) * (x / (2 * k));
    return sum;
  }
  double waiting() const { return (double)written_ - at_ - HALF; }

  void write(const float* from, size_t frames) {
    std::lock_guard<std::mutex> lock(mutex_);
    for (size_t i = 0; i < frames; i++) {
      const size_t o = (size_t)(written_ + (int64_t)i) & (SIZE - 1);
      ring_[o * 2] = from[i * 2];
      ring_[o * 2 + 1] = from[i * 2 + 1];
    }
    written_ += (int64_t)frames;
    if ((double)written_ - at_ > SIZE / 2) {  // the output takes nothing
      at_ = (double)written_;
      playing_ = false;
    }
  }

  std::mutex mutex_;
  std::vector<float> ring_, table_;
  int64_t written_ = HALF;
  double at_ = HALF, want_ = 8, bend_ = 0, lowest_ = 1e9;
  bool playing_ = false;
  int ramp_ = 0;
  uint32_t sinceCheck_ = 0;
};
