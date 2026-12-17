// The ASIO driver interface (a COM object every ASIO driver offers), declared here as far as recording needs it.
// ASIO is a trademark and software of Steinberg Media Technologies GmbH.
#pragma once
#include <unknwn.h>

#pragma pack(push, 4)
struct AsioChannelInfo { long channel, isInput, isActive, group, type; char name[32]; };
struct AsioBufferInfo { long isInput, channel; void* buffers[2]; };
struct AsioCallbacks {
  void (*bufferSwitch)(long index, long direct);
  void (*sampleRateDidChange)(double rate);
  long (*asioMessage)(long selector, long value, void* message, double* opt);
  void* (*bufferSwitchTimeInfo)(void* time, long index, long direct);
};
#pragma pack(pop)

// The order of these functions is what drivers are called by.
struct IAsio : public IUnknown {
  virtual long init(void* window) = 0;
  virtual void getDriverName(char* name) = 0;
  virtual long getDriverVersion() = 0;
  virtual void getErrorMessage(char* text) = 0;
  virtual long start() = 0;
  virtual long stop() = 0;
  virtual long getChannels(long* inputs, long* outputs) = 0;
  virtual long getLatencies(long* input, long* output) = 0;
  virtual long getBufferSize(long* least, long* most, long* preferred, long* granularity) = 0;
  virtual long canSampleRate(double rate) = 0;
  virtual long getSampleRate(double* rate) = 0;
  virtual long setSampleRate(double rate) = 0;
  virtual long getClockSources(void* clocks, long* count) = 0;
  virtual long setClockSource(long reference) = 0;
  virtual long getSamplePosition(void* position, void* time) = 0;
  virtual long getChannelInfo(AsioChannelInfo* info) = 0;
  virtual long createBuffers(AsioBufferInfo* infos, long channels, long frames, AsioCallbacks* callbacks) = 0;
  virtual long disposeBuffers() = 0;
  virtual long controlPanel() = 0;
  virtual long future(long selector, void* opt) = 0;
  virtual long outputReady() = 0;
};

enum : long {
  kInt16 = 16, kInt24 = 17, kInt32 = 18, kFloat32 = 19, kFloat64 = 20,
  kInt32In16 = 24, kInt32In18 = 25, kInt32In20 = 26, kInt32In24 = 27,
};

/** One sample of a driver's buffer, -1..1. False: a format this does not read. */
inline bool asioKnown(long type) {
  return (type >= kInt16 && type <= kFloat64) || (type >= kInt32In16 && type <= kInt32In24);
}
inline float asioSample(const void* buffer, long type, long i) {
  switch (type) {
    case kInt16: return static_cast<const short*>(buffer)[i] / 32768.f;
    case kInt24: {
      const unsigned char* b = static_cast<const unsigned char*>(buffer) + i * 3;
      return (float)(((int)((unsigned)b[0] << 8 | (unsigned)b[1] << 16 | (unsigned)b[2] << 24)) / 2147483648.0);
    }
    case kInt32: return (float)(static_cast<const int*>(buffer)[i] / 2147483648.0);
    case kFloat32: return static_cast<const float*>(buffer)[i];
    case kFloat64: return (float)static_cast<const double*>(buffer)[i];
    case kInt32In16: return static_cast<const int*>(buffer)[i] / 32768.f;
    case kInt32In18: return static_cast<const int*>(buffer)[i] / 131072.f;
    case kInt32In20: return static_cast<const int*>(buffer)[i] / 524288.f;
    case kInt32In24: return static_cast<const int*>(buffer)[i] / 8388608.f;
  }
  return 0;
}
