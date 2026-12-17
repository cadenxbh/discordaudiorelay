// What both systems' helpers have in common: how the sound and the messages get to the app.
//
// stdout, for each piece of sound: uint32 stream, uint32 frames, then frames * 2 float32 (stereo).
// stderr, one JSON object per line: {"stream":0,"state":"open|waiting|error","rate":48000,"message":"...","channels":["..."],"output":"..."}
// ("output": the id of the output that is captured or played on)
// The helper ends when its stdin closes, so it never outlives the app.
#pragma once
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#define TAP_READ ::_read
#define TAP_WRITE _write
#else
#include <unistd.h>
#define TAP_READ ::read
#define TAP_WRITE write
#endif

inline std::string jsonText(const std::string& s) {
  std::string out = "\"";
  for (unsigned char c : s) {
    if (c == '"' || c == '\\') { out += '\\'; out += (char)c; }
    else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); out += b; }
    else out += (char)c;
  }
  return out + "\"";
}

/** Sound is written by a thread of its own: an audio driver's thread must never wait for a pipe. */
class Output {
 public:
  /** The app wants no more: ends this program, unless set to do it more politely. */
  std::function<void()> onEnd = [] { std::_Exit(0); };

  void start() {
#ifdef _WIN32
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    std::thread([this] { run(); }).detach();
    std::thread([this] {
      char b[64];
      while (TAP_READ(0, b, sizeof b) > 0) {}
      onEnd();
    }).detach();
  }

  void sound(uint32_t stream, const float* stereo, uint32_t frames) {
    if (!frames) return;
    const uint32_t head[2] = {stream, frames};
    const size_t bytes = frames * 2 * sizeof(float);
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (waiting_.size() > 4 << 20) return;  // the app has stopped reading: some seconds are lost, not the memory
      const size_t at = waiting_.size();
      waiting_.resize(at + sizeof head + bytes);
      memcpy(waiting_.data() + at, head, sizeof head);
      memcpy(waiting_.data() + at + sizeof head, stereo, bytes);
    }
    ready_.notify_one();
  }

  void say(uint32_t stream, const char* state, const std::string& message = "", double rate = 48000,
           const std::vector<std::string>* channels = nullptr, const std::string& output = "") {
    std::string line = "{\"stream\":" + std::to_string(stream) + ",\"state\":\"" + state + "\",\"rate\":" +
                       std::to_string((long)(rate + 0.5)) + ",\"message\":" + jsonText(message);
    if (channels) {
      line += ",\"channels\":[";
      for (size_t i = 0; i < channels->size(); i++) line += (i ? "," : "") + jsonText((*channels)[i]);
      line += "]";
    }
    if (!output.empty()) line += ",\"output\":" + jsonText(output);
    line += "}\n";
    std::lock_guard<std::mutex> lock(sayMutex_);
    fwrite(line.data(), 1, line.size(), stderr);
    fflush(stderr);
  }

 private:
  void run() {
    std::vector<char> now;
    for (;;) {
      {
        std::unique_lock<std::mutex> lock(mutex_);
        ready_.wait(lock, [this] { return !waiting_.empty(); });
        now.swap(waiting_);
      }
      for (size_t at = 0; at < now.size();) {
        const auto n = TAP_WRITE(1, now.data() + at, (unsigned)(now.size() - at));
        if (n <= 0) std::_Exit(0);  // nobody listens any more
        at += (size_t)n;
      }
      now.clear();
    }
  }

  std::mutex mutex_, sayMutex_;
  std::condition_variable ready_;
  std::vector<char> waiting_;
};

extern Output out;
