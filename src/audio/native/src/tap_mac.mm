// Captures what a Mac plays (everything, one output, or one app) with Core Audio process taps, macOS 14.4 and newer.
// The same commands and output as tap_win.cc (there is no ASIO on a Mac: its interfaces are normal inputs).
//
//   audiotap list
//   audiotap output <device uid | default>     default: everything that plays, on any output
//   audiotap app <bundle id>
//   audiotap play <device uid | default>       plays what comes in through stdin (48 kHz stereo float32) on an output
#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#include <dlfcn.h>

#if __has_include(<CoreAudio/CATapDescription.h>)
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#define HAS_TAPS 1
#endif

#include "output.h"
#include "player.h"

Output out;

static std::string text(NSString* s) { return s ? std::string(s.UTF8String) : ""; }

static AudioObjectPropertyAddress address(AudioObjectPropertySelector what, AudioObjectPropertyScope scope = kAudioObjectPropertyScopeGlobal) {
  return {what, scope, kAudioObjectPropertyElementMain};
}
static std::vector<AudioObjectID> objects(AudioObjectPropertySelector what) {
  auto a = address(what);
  UInt32 size = 0;
  if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &a, 0, nullptr, &size) != noErr) return {};
  std::vector<AudioObjectID> ids(size / sizeof(AudioObjectID));
  if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, nullptr, &size, ids.data()) != noErr) return {};
  ids.resize(size / sizeof(AudioObjectID));
  return ids;
}
static NSString* stringOf(AudioObjectID id, AudioObjectPropertySelector what) {
  auto a = address(what);
  CFStringRef s = nullptr;
  UInt32 size = sizeof s;
  if (AudioObjectGetPropertyData(id, &a, 0, nullptr, &size, &s) != noErr || !s) return nil;
  return CFBridgingRelease(s);
}
static UInt32 numberOf(AudioObjectID id, AudioObjectPropertySelector what) {
  auto a = address(what);
  UInt32 n = 0, size = sizeof n;
  AudioObjectGetPropertyData(id, &a, 0, nullptr, &size, &n);
  return n;
}

static void entry(const char* kind, NSString* id, NSString* name, bool flag) {
  printf("{\"kind\":\"%s\",\"id\":%s,\"name\":%s,\"active\":%s}\n", kind, jsonText(text(id)).c_str(), jsonText(text(name)).c_str(), flag ? "true" : "false");
}

#ifdef HAS_TAPS

/** The app a process belongs to: browsers and others play sound from helper processes. */
static NSRunningApplication* appOf(pid_t pid) {
  static const auto responsible = (pid_t (*)(pid_t))dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
  const pid_t owner = responsible ? responsible(pid) : pid;
  NSRunningApplication* app = owner > 0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:owner] : nil;
  return app ?: [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
}

API_AVAILABLE(macos(14.2)) static NSString* bundleOf(AudioObjectID process) {
  return appOf((pid_t)numberOf(process, kAudioProcessPropertyPID)).bundleIdentifier;
}

API_AVAILABLE(macos(14.2)) static void listApps() {
  NSMutableDictionary<NSString*, NSArray*>* found = [NSMutableDictionary new];
  NSString* mine = appOf(getppid()).bundleIdentifier;  // the app itself is nothing to relay
  for (const auto p : objects(kAudioHardwarePropertyProcessObjectList)) {
    NSRunningApplication* app = appOf((pid_t)numberOf(p, kAudioProcessPropertyPID));
    NSString* id = app.bundleIdentifier;
    if (!id || [id isEqual:mine]) continue;
    const bool active = numberOf(p, kAudioProcessPropertyIsRunningOutput) != 0;
    if (app.activationPolicy != NSApplicationActivationPolicyRegular && !active) continue;
    found[id] = @[app.localizedName ?: id, @(active || [found[id][1] boolValue])];
  }
  for (NSString* id in found) entry("app", id, found[id][0], [found[id][1] boolValue]);
}

/** A running tap, and the private device that reads it. */
struct API_AVAILABLE(macos(14.2)) Tap {
  AudioObjectID tap = kAudioObjectUnknown, device = kAudioObjectUnknown;
  AudioDeviceIOProcID proc = nullptr;
  std::vector<float> mix;

  bool open(CATapDescription* what, std::string& problem) {
    what.privateTap = YES;
    what.muteBehavior = CATapUnmuted;
    OSStatus e = AudioHardwareCreateProcessTap(what, &tap);
    if (e != noErr) return failed("The Mac did not allow capturing this", e, problem);
    NSDictionary* settings = @{
      @kAudioAggregateDeviceNameKey: @"Discord Audio Relay",
      @kAudioAggregateDeviceUIDKey: NSUUID.UUID.UUIDString,
      @kAudioAggregateDeviceIsPrivateKey: @YES,
      @kAudioAggregateDeviceTapAutoStartKey: @YES,
      @kAudioAggregateDeviceTapListKey: @[@{@kAudioSubTapUIDKey: what.UUID.UUIDString, @kAudioSubTapDriftCompensationKey: @YES}],
    };
    if ((e = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)settings, &device)) != noErr) return failed("Could not make a capture device", e, problem);
    auto a = address(kAudioTapPropertyFormat);
    AudioStreamBasicDescription f = {};
    UInt32 size = sizeof f;
    AudioObjectGetPropertyData(tap, &a, 0, nullptr, &size, &f);
    e = AudioDeviceCreateIOProcIDWithBlock(&proc, device, nullptr, ^(const AudioTimeStamp*, const AudioBufferList* in, const AudioTimeStamp*, AudioBufferList*, const AudioTimeStamp*) {
      read(in);
    });
    if (e != noErr || (e = AudioDeviceStart(device, proc)) != noErr) return failed("Could not start capturing", e, problem);
    out.say(0, "open", "", f.mSampleRate > 8000 ? f.mSampleRate : 48000);
    return true;
  }

  /** On Core Audio's thread: float samples, interleaved or one buffer for each channel. */
  void read(const AudioBufferList* in) {
    if (!in->mNumberBuffers) return;
    const AudioBuffer& b = in->mBuffers[in->mNumberBuffers - 1];
    const UInt32 channels = b.mNumberChannels;
    if (!b.mData || !channels) return;
    const UInt32 frames = b.mDataByteSize / sizeof(float) / channels;
    const float* right = (const float*)b.mData;
    if (channels == 2) return out.sound(0, right, frames);
    const float* left = channels == 1 && in->mNumberBuffers > 1 ? (const float*)in->mBuffers[in->mNumberBuffers - 2].mData : right;
    if (!left) left = right;
    mix.resize(frames * 2);
    for (UInt32 i = 0; i < frames; i++) {
      mix[i * 2] = left[i * channels];
      mix[i * 2 + 1] = right[i * channels + (channels > 1 ? 1 : 0)];
    }
    out.sound(0, mix.data(), frames);
  }

  void close() {
    if (proc) {
      AudioDeviceStop(device, proc);
      AudioDeviceDestroyIOProcID(device, proc);
    }
    if (device != kAudioObjectUnknown) AudioHardwareDestroyAggregateDevice(device);
    if (tap != kAudioObjectUnknown) AudioHardwareDestroyProcessTap(tap);
    proc = nullptr;
    device = tap = kAudioObjectUnknown;
  }

 private:
  bool failed(const char* what, OSStatus e, std::string& problem) {
    problem = std::string(what) + " (" + std::to_string((int)e) + ")";
    close();
    return false;
  }
};

API_AVAILABLE(macos(14.2)) static int run(bool app, NSString* id) {
  static Tap tap;
  static bool open = false;
  static std::string said;
  static NSArray<NSNumber*>* tapped = nil;
  const auto look = ^{
    NSMutableArray<NSNumber*>* now = [NSMutableArray new];
    bool there = true;
    if (app) {
      for (const auto p : objects(kAudioHardwarePropertyProcessObjectList)) if ([bundleOf(p) isEqual:id]) [now addObject:@(p)];
      there = now.count > 0;
    } else if (![id isEqual:@"default"]) {
      there = false;
      for (const auto d : objects(kAudioHardwarePropertyDevices)) if ([stringOf(d, kAudioDevicePropertyDeviceUID) isEqual:id]) there = true;
    }
    if (open && there && (!app || [now isEqual:tapped])) return;
    if (open) tap.close();
    open = false;
    std::string problem;
    if (there) {
      CATapDescription* what = app ? [[CATapDescription alloc] initStereoMixdownOfProcesses:now]
        : [id isEqual:@"default"] ? [[CATapDescription alloc] initStereoGlobalTapButExcludeProcesses:@[]]
        : [[CATapDescription alloc] initExcludingProcesses:@[] andDeviceUID:id withStream:0];
      tapped = now;
      open = tap.open(what, problem);
    } else problem = app ? "Not running" : "This output is not connected";
    if (problem != said && !open) out.say(0, there ? "error" : "waiting", problem);
    said = problem;
  };
  look();
  [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer*) { look(); }];
  [NSRunLoop.mainRunLoop run];
  return 0;
}

#endif

static NSString* defaultOutput() {
  auto a = address(kAudioHardwarePropertyDefaultOutputDevice);
  AudioObjectID def = kAudioObjectUnknown;
  UInt32 size = sizeof def;
  AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, nullptr, &size, &def);
  return def == kAudioObjectUnknown ? nil : stringOf(def, kAudioDevicePropertyDeviceUID);
}

static Player* player;
static void refill(void*, AudioQueueRef queue, AudioQueueBufferRef b) {
  player->read((float*)b->mAudioData, b->mAudioDataBytesCapacity / 8);
  b->mAudioDataByteSize = b->mAudioDataBytesCapacity;
  AudioQueueEnqueueBuffer(queue, b, 0, nullptr);
}

/** Plays what the app sends. Looks every second whether the output is still there. */
static int play(NSString* id) {
  const bool follow = [id isEqual:@"default"];
  player = new Player();
  player->start();
  static AudioQueueRef queue = nullptr;
  static NSString* on = nil;
  static std::string said;
  const auto look = ^{
    NSString* now = follow ? defaultOutput() : nil;
    if (!follow) for (const auto d : objects(kAudioHardwarePropertyDevices)) if ([stringOf(d, kAudioDevicePropertyDeviceUID) isEqual:id]) now = id;
    if (queue && now && [now isEqual:on]) return;
    if (queue) AudioQueueDispose(queue, true);
    queue = nullptr;
    on = now;
    std::string problem;
    if (now) {
      AudioStreamBasicDescription f = {};
      f.mSampleRate = 48000;
      f.mFormatID = kAudioFormatLinearPCM;
      f.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked;
      f.mBytesPerPacket = f.mBytesPerFrame = 8;
      f.mFramesPerPacket = 1;
      f.mChannelsPerFrame = 2;
      f.mBitsPerChannel = 32;
      OSStatus e = AudioQueueNewOutput(&f, refill, nullptr, nullptr, nullptr, 0, &queue);
      CFStringRef uid = (__bridge CFStringRef)now;
      if (e == noErr) e = AudioQueueSetProperty(queue, kAudioQueueProperty_CurrentDevice, &uid, sizeof uid);
      player->reset();
      for (int i = 0; i < 3 && e == noErr; i++) {
        AudioQueueBufferRef b;
        if ((e = AudioQueueAllocateBuffer(queue, 480 * 8, &b)) == noErr) refill(nullptr, queue, b);
      }
      if (e == noErr) e = AudioQueueStart(queue, nullptr);
      if (e == noErr) out.say(0, "open", "", 48000, nullptr, text(now));
      else {
        problem = "Could not play on this output (" + std::to_string((int)e) + ")";
        if (queue) AudioQueueDispose(queue, true);
        queue = nullptr;
      }
    } else problem = "This output is not connected";
    if (!problem.empty() && problem != said) out.say(0, now ? "error" : "waiting", problem);
    said = problem;
  };
  look();
  [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer*) { look(); }];
  [NSRunLoop.mainRunLoop run];
  return 0;
}

static int list() {
  if (@available(macOS 14.4, *)) {
    auto a = address(kAudioHardwarePropertyDefaultOutputDevice);
    AudioObjectID def = 0;
    UInt32 size = sizeof def;
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, nullptr, &size, &def);
    for (const auto d : objects(kAudioHardwarePropertyDevices)) {
      auto streams = address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput);
      size = 0;
      AudioObjectGetPropertyDataSize(d, &streams, 0, nullptr, &size);
      NSString* uid = stringOf(d, kAudioDevicePropertyDeviceUID);
      if (size && uid) entry("output", uid, stringOf(d, kAudioObjectPropertyName), d == def);
    }
#ifdef HAS_TAPS
    listApps();
#endif
  }
  return 0;
}

int main(int argc, char** argv) {
  @autoreleasepool {
    const std::string what = argc > 1 ? argv[1] : "";
    if (what == "list") {
      const int code = list();
      fflush(stdout);
      return code;
    }
    if (argc < 3 || (what != "output" && what != "app" && what != "play")) {
      fprintf(stderr, "usage: audiotap list | output <uid> | play <uid> | app <bundle id>\n");
      return 1;
    }
    if (what == "play") return play(@(argv[2]));
    out.start();
#ifdef HAS_TAPS
    if (@available(macOS 14.4, *)) return run(what == "app", @(argv[2]));
#endif
    out.say(0, "error", "Capturing an output or an app needs macOS 14.4 or newer");
    usleep(100000);
    return 2;
  }
}
