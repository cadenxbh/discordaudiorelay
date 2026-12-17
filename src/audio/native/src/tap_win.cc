// Captures what Windows plays (an output, or one program) with WASAPI, and the inputs of an ASIO driver.
// A program of its own, so that a driver that crashes takes only this down, and the app starts it again.
//
//   audiotap list                      outputs, programs that play sound, and ASIO drivers, one JSON object per line
//   audiotap output <id | default>     what an output plays
//   audiotap play <id | default>       plays what comes in through stdin (48 kHz stereo float32) on an output
//   audiotap app <program.exe>         what a program (and everything it started) plays
//   audiotap asio <driver> 0,1 4,-1    channels of an ASIO driver, each pair (or single one) a stream
#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <audiopolicy.h>
#include <avrt.h>
#include <mmdeviceapi.h>
#include <propsys.h>
#include <functiondiscoverykeys_devpkey.h>
#include <tlhelp32.h>
#include <wrl/client.h>
#include <wrl/implements.h>

#include <atomic>
#include <map>
#include <memory>
#include <set>

#include "asio.h"
#include "output.h"
#include "player.h"

using Microsoft::WRL::ComPtr;
Output out;

static std::string utf8(const wchar_t* w) {
  if (!w || !*w) return "";
  const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  std::string s(n, 0);
  WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
  s.resize(n - 1);
  return s;
}
static std::string fromAnsi(const char* a) {
  wchar_t w[256] = {};
  MultiByteToWideChar(CP_ACP, 0, a, -1, w, 255);
  return utf8(w);
}
static std::wstring lower(std::wstring s) {
  CharLowerBuffW(s.data(), (DWORD)s.size());
  return s;
}
static std::string failure(const char* what, HRESULT hr) {
  char b[160];
  snprintf(b, sizeof b, "%s (0x%08lx)", what, (unsigned long)hr);
  return b;
}

// ---------- programs ----------

struct Process { DWORD parent; std::wstring exe; };

static std::map<DWORD, Process> processes() {
  std::map<DWORD, Process> all;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return all;
  PROCESSENTRY32W e = {sizeof e};
  for (BOOL ok = Process32FirstW(snap, &e); ok; ok = Process32NextW(snap, &e)) all[e.th32ProcessID] = {e.th32ParentProcessID, lower(e.szExeFile)};
  CloseHandle(snap);
  return all;
}

/** What a program calls itself ("Spotify" for spotify.exe), or its file name. */
static std::string programName(DWORD pid, const std::wstring& exe) {
  std::wstring name = exe.substr(0, exe.rfind(L'.'));
  wchar_t path[1024];
  DWORD n = 1024;
  HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!p) return utf8(name.c_str());
  if (QueryFullProcessImageNameW(p, 0, path, &n)) {
    const DWORD size = GetFileVersionInfoSizeW(path, nullptr);
    std::vector<char> info(size);
    struct { WORD lang, page; }* lang = nullptr;
    UINT len = 0;
    if (size && GetFileVersionInfoW(path, 0, size, info.data()) &&
        VerQueryValueW(info.data(), L"\\VarFileInfo\\Translation", (void**)&lang, &len) && len >= 4) {
      wchar_t key[64];
      swprintf(key, 64, L"\\StringFileInfo\\%04x%04x\\FileDescription", lang->lang, lang->page);
      wchar_t* text = nullptr;
      if (VerQueryValueW(info.data(), key, (void**)&text, &len) && len > 1 && *text) name = text;
    }
  }
  CloseHandle(p);
  return utf8(name.c_str());
}

// ---------- list ----------

static ComPtr<IMMDeviceEnumerator> devices() {
  ComPtr<IMMDeviceEnumerator> e;
  CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&e));
  return e;
}
static std::string deviceName(IMMDevice* d) {
  ComPtr<IPropertyStore> props;
  if (FAILED(d->OpenPropertyStore(STGM_READ, &props))) return "";
  PROPVARIANT v;
  PropVariantInit(&v);
  std::string name;
  if (SUCCEEDED(props->GetValue(PKEY_Device_FriendlyName, &v)) && v.vt == VT_LPWSTR) name = utf8(v.pwszVal);
  PropVariantClear(&v);
  return name;
}
static std::wstring deviceId(IMMDevice* d) {
  LPWSTR id = nullptr;
  if (FAILED(d->GetId(&id))) return L"";
  std::wstring s = id;
  CoTaskMemFree(id);
  return s;
}

static void entry(const char* kind, const std::string& id, const std::string& name, bool flag) {
  printf("{\"kind\":\"%s\",\"id\":%s,\"name\":%s,\"active\":%s}\n", kind, jsonText(id).c_str(), jsonText(name).c_str(), flag ? "true" : "false");
}

static int list() {
  auto all = devices();
  if (!all) return 1;
  ComPtr<IMMDevice> def;
  all->GetDefaultAudioEndpoint(eRender, eConsole, &def);
  const std::wstring defId = def ? deviceId(def.Get()) : L"";
  ComPtr<IMMDeviceCollection> outputs;
  if (FAILED(all->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &outputs))) return 1;
  const auto procs = processes();
  const DWORD me = GetCurrentProcessId();
  const auto mine = procs.find(me);
  const DWORD app = mine == procs.end() ? 0 : mine->second.parent;  // the app itself is nothing to relay
  struct Found { std::string name; bool active; };
  std::map<std::wstring, Found> apps;
  UINT count = 0;
  outputs->GetCount(&count);
  for (UINT i = 0; i < count; i++) {
    ComPtr<IMMDevice> d;
    if (FAILED(outputs->Item(i, &d))) continue;
    const auto id = deviceId(d.Get());
    entry("output", utf8(id.c_str()), deviceName(d.Get()), id == defId);
    ComPtr<IAudioSessionManager2> manager;
    ComPtr<IAudioSessionEnumerator> sessions;
    if (FAILED(d->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr, &manager)) || FAILED(manager->GetSessionEnumerator(&sessions))) continue;
    int n = 0;
    sessions->GetCount(&n);
    for (int k = 0; k < n; k++) {
      ComPtr<IAudioSessionControl> one;
      ComPtr<IAudioSessionControl2> s;
      DWORD pid = 0;
      if (FAILED(sessions->GetSession(k, &one)) || FAILED(one.As(&s)) || s->IsSystemSoundsSession() == S_OK) continue;
      s->GetProcessId(&pid);
      const auto p = procs.find(pid);
      if (!pid || pid == app || p == procs.end() || (mine != procs.end() && p->second.exe == mine->second.exe)) continue;
      AudioSessionState state = AudioSessionStateInactive;
      s->GetState(&state);
      auto found = apps.find(p->second.exe);
      if (found == apps.end()) found = apps.insert({p->second.exe, {programName(pid, p->second.exe), false}}).first;
      if (state == AudioSessionStateActive) found->second.active = true;
    }
  }
  for (const auto& [exe, a] : apps) entry("app", utf8(exe.c_str()), a.name, a.active);

  HKEY root;
  if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\ASIO", 0, KEY_READ, &root) == ERROR_SUCCESS) {
    wchar_t name[256];
    for (DWORD i = 0, n = 256; RegEnumKeyExW(root, i, name, &n, nullptr, nullptr, nullptr, nullptr) == ERROR_SUCCESS; i++, n = 256)
      entry("asio", utf8(name), utf8(name), false);
    RegCloseKey(root);
  }
  return 0;
}

// ---------- WASAPI ----------

/** The answer to ActivateAudioInterfaceAsync, which comes on another thread. */
class Activated : public Microsoft::WRL::RuntimeClass<Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>, Microsoft::WRL::FtmBase,
                                                      IActivateAudioInterfaceCompletionHandler> {
 public:
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  ~Activated() { CloseHandle(done); }
  STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation*) override {
    SetEvent(done);
    return S_OK;
  }
};

static HRESULT openProcess(DWORD pid, ComPtr<IAudioClient>& client) {
  AUDIOCLIENT_ACTIVATION_PARAMS params = {};
  params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = pid;
  params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
  PROPVARIANT v = {};
  v.vt = VT_BLOB;
  v.blob.cbSize = sizeof params;
  v.blob.pBlobData = (BYTE*)&params;
  auto handler = Microsoft::WRL::Make<Activated>();
  ComPtr<IActivateAudioInterfaceAsyncOperation> op;
  HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &v, handler.Get(), &op);
  if (FAILED(hr)) return hr;
  if (WaitForSingleObject(handler->done, 5000) != WAIT_OBJECT_0) return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
  HRESULT result = E_FAIL;
  ComPtr<IUnknown> found;
  hr = op->GetActivateResult(&result, &found);
  if (FAILED(hr)) return hr;
  return FAILED(result) ? result : found.As(&client);
}

/** 48 kHz stereo float32. */
static WAVEFORMATEX stereo() {
  WAVEFORMATEX f = {};
  f.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
  f.nChannels = 2;
  f.nSamplesPerSec = 48000;
  f.wBitsPerSample = 32;
  f.nBlockAlign = 8;
  f.nAvgBytesPerSec = 48000 * 8;
  return f;
}

/** Captures until it fails or `stop` is set. */
static HRESULT capture(IAudioClient* client, uint32_t stream, const std::atomic<bool>& stop, const std::string& opened, const std::string& id = "") {
  WAVEFORMATEX f = stereo();
  HRESULT hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    1000000, 0, &f, nullptr);
  if (FAILED(hr)) return hr;
  std::unique_ptr<void, decltype(&CloseHandle)> event(CreateEventW(nullptr, FALSE, FALSE, nullptr), &CloseHandle);
  ComPtr<IAudioCaptureClient> data;
  if (FAILED(hr = client->SetEventHandle(event.get())) || FAILED(hr = client->GetService(IID_PPV_ARGS(&data))) || FAILED(hr = client->Start())) return hr;
  out.say(stream, "open", opened, 48000, nullptr, id);
  DWORD task = 0;
  HANDLE priority = AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
  std::vector<float> silence;
  while (!stop && SUCCEEDED(hr)) {
    WaitForSingleObject(event.get(), 100);  // (an output that plays nothing sends nothing)
    for (;;) {
      UINT32 next = 0, frames = 0;
      if (FAILED(hr = data->GetNextPacketSize(&next)) || !next) break;
      BYTE* buffer;
      DWORD flags;
      if (FAILED(hr = data->GetBuffer(&buffer, &frames, &flags, nullptr, nullptr))) break;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
        if (silence.size() < frames * 2) silence.assign(frames * 2, 0.f);
        out.sound(stream, silence.data(), frames);
      } else out.sound(stream, (const float*)buffer, frames);
      if (FAILED(hr = data->ReleaseBuffer(frames))) break;
    }
  }
  client->Stop();
  if (priority) AvRevertMmThreadCharacteristics(priority);
  return hr;
}

static Player* player;

/** Plays what the app sends until it fails or `stop` is set. */
static HRESULT render(IAudioClient* client, const std::atomic<bool>& stop, const std::string& opened, const std::string& id) {
  WAVEFORMATEX f = stereo();
  HRESULT hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 200000, 0, &f, nullptr);
  if (FAILED(hr)) return hr;
  std::unique_ptr<void, decltype(&CloseHandle)> event(CreateEventW(nullptr, FALSE, FALSE, nullptr), &CloseHandle);
  ComPtr<IAudioRenderClient> data;
  UINT32 size = 0;
  if (FAILED(hr = client->GetBufferSize(&size)) || FAILED(hr = client->SetEventHandle(event.get())) || FAILED(hr = client->GetService(IID_PPV_ARGS(&data)))) return hr;
  ComPtr<IAudioSessionControl> session;
  if (SUCCEEDED(client->GetService(IID_PPV_ARGS(&session)))) session->SetDisplayName(L"Discord Audio Relay", nullptr);  // in the volume mixer
  BYTE* buffer;
  if (SUCCEEDED(data->GetBuffer(size, &buffer))) data->ReleaseBuffer(size, AUDCLNT_BUFFERFLAGS_SILENT);
  player->reset();
  if (FAILED(hr = client->Start())) return hr;
  out.say(0, "open", opened, 48000, nullptr, id);
  DWORD task = 0;
  HANDLE priority = AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
  while (!stop) {
    WaitForSingleObject(event.get(), 200);
    UINT32 queued = 0;
    if (FAILED(hr = client->GetCurrentPadding(&queued))) break;
    const UINT32 frames = size - queued;
    if (!frames) continue;
    if (FAILED(hr = data->GetBuffer(frames, &buffer))) break;
    player->read((float*)buffer, frames);
    if (FAILED(hr = data->ReleaseBuffer(frames, 0))) break;
  }
  client->Stop();
  if (priority) AvRevertMmThreadCharacteristics(priority);
  return hr;
}

/** Captures an output or plays on it, by its id; "default" goes along when another one becomes the default. */
static int output(const std::wstring& id, bool play) {
  const bool follow = id == L"default";
  if (play) {
    player = new Player();
    player->start();  // at once, as the end of stdin is also what ends this program
  }
  auto all = devices();
  if (!all) return 1;
  for (std::string said;;) {
    ComPtr<IMMDevice> d;
    ComPtr<IAudioClient> client;
    HRESULT hr = follow ? all->GetDefaultAudioEndpoint(eRender, eConsole, &d) : all->GetDevice(id.c_str(), &d);
    DWORD state = DEVICE_STATE_ACTIVE;
    if (SUCCEEDED(hr)) d->GetState(&state);
    if (FAILED(hr) || state != DEVICE_STATE_ACTIVE) {
      if (said != "gone") out.say(0, "waiting", "This output is not connected");
      said = "gone";
      Sleep(1000);
      continue;
    }
    if (SUCCEEDED(hr = d->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client))) {
      std::atomic<bool> stop{false}, over{false};
      const auto now = deviceId(d.Get());
      std::thread watch;
      if (follow) watch = std::thread([&] {
        CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        while (!over && !stop) {
          Sleep(500);
          ComPtr<IMMDevice> other;
          if (SUCCEEDED(all->GetDefaultAudioEndpoint(eRender, eConsole, &other)) && deviceId(other.Get()) != now) stop = true;
        }
        CoUninitialize();
      });
      said = "";
      const auto name = deviceName(d.Get()), real = utf8(now.c_str());
      hr = play ? render(client.Get(), stop, name, real) : capture(client.Get(), 0, stop, name, real);
      over = true;
      if (watch.joinable()) watch.join();
      if (SUCCEEDED(hr)) continue;
    }
    const auto text = failure(play ? "Could not play on this output" : "Could not capture this output", hr);
    if (hr != AUDCLNT_E_DEVICE_INVALIDATED && said != text) out.say(0, "error", said = text);
    Sleep(1000);
  }
}

/** A program: every copy of it that runs is a stream, started and ended as they come and go. */
static int app(const std::wstring& exe) {
  struct Copy { std::thread thread; std::atomic<bool> stop{false}, over{false}; uint32_t stream = 0; };
  std::map<DWORD, std::unique_ptr<Copy>> copies;
  const size_t MOST = 16;
  bool waiting = false;
  for (;;) {
    const auto procs = processes();
    std::set<DWORD> roots;
    for (const auto& [pid, p] : procs) {
      if (p.exe != exe) continue;
      const auto parent = procs.find(p.parent);
      if (parent == procs.end() || parent->second.exe != exe || p.parent == pid) roots.insert(pid);
    }
    for (auto it = copies.begin(); it != copies.end();) {
      if (roots.count(it->first) && !it->second->over) { ++it; continue; }
      it->second->stop = true;
      it->second->thread.join();
      it = copies.erase(it);
    }
    for (const DWORD pid : roots) {
      if (copies.count(pid) || copies.size() >= MOST) continue;
      auto c = std::make_unique<Copy>();
      std::set<uint32_t> used;
      for (const auto& [_, other] : copies) used.insert(other->stream);
      while (used.count(c->stream)) c->stream++;
      c->thread = std::thread([c = c.get(), pid] {
        CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        {
          ComPtr<IAudioClient> client;
          HRESULT hr = openProcess(pid, client);
          if (SUCCEEDED(hr)) hr = capture(client.Get(), c->stream, c->stop, "");
          if (FAILED(hr) && !c->stop) {
            out.say(c->stream, "error", hr == E_NOTIMPL || hr == HRESULT_FROM_WIN32(ERROR_NOT_FOUND) || hr == E_INVALIDARG
              ? "Capturing one program needs Windows 10 version 2004 or newer" : failure("Could not capture this program", hr));
            for (int i = 0; i < 20 && !c->stop; i++) Sleep(100);
          }
        }
        CoUninitialize();
        c->over = true;
      });
      copies[pid] = std::move(c);
    }
    if (copies.empty() && !waiting) out.say(0, "waiting", "Not running");
    waiting = copies.empty();
    Sleep(1000);
  }
}

// ---------- ASIO ----------

#ifndef ASIO_TEST_DRIVER
static IAsio* openDriver(const std::wstring& name, std::string& problem) {
  wchar_t text[64] = {};
  DWORD size = sizeof text;
  CLSID id;
  if (RegGetValueW(HKEY_LOCAL_MACHINE, (L"SOFTWARE\\ASIO\\" + name).c_str(), L"CLSID", RRF_RT_REG_SZ, nullptr, text, &size) != ERROR_SUCCESS || FAILED(CLSIDFromString(text, &id))) {
    problem = "This ASIO driver is not installed";
    return nullptr;
  }
  IAsio* driver = nullptr;
  const HRESULT hr = CoCreateInstance(id, nullptr, CLSCTX_INPROC_SERVER, id, (void**)&driver);  // (ASIO asks by the class id)
  if (FAILED(hr)) problem = failure("The ASIO driver could not be loaded", hr);
  return FAILED(hr) ? nullptr : driver;
}
#else
IAsio* openDriver(const std::wstring& name, std::string& problem);
#endif

/** What the driver's thread needs. The callbacks have no argument to say whose they are, so there is one. */
static struct {
  std::vector<AsioBufferInfo> buffers;
  std::vector<long> types;
  struct Pair { int left, right; };  // places in `buffers`
  std::vector<Pair> streams;
  long frames = 0;
  std::vector<float> mix;
  DWORD thread = 0;
} asio;

static void asioSwitch(long index, long) {
  for (size_t s = 0; s < asio.streams.size(); s++) {
    const auto [l, r] = asio.streams[s];
    const void* left = asio.buffers[l].buffers[index];
    const void* right = asio.buffers[r].buffers[index];
    for (long i = 0; i < asio.frames; i++) {
      asio.mix[i * 2] = asioSample(left, asio.types[l], i);
      asio.mix[i * 2 + 1] = asioSample(right, asio.types[r], i);
    }
    out.sound((uint32_t)s, asio.mix.data(), (uint32_t)asio.frames);
  }
}
static void* asioSwitchTime(void* time, long index, long direct) {
  asioSwitch(index, direct);
  return time;
}
static void asioAgain() { PostThreadMessageW(asio.thread, WM_QUIT, 3, 0); }
static void asioEnd() { PostThreadMessageW(asio.thread, WM_QUIT, 0, 0); }
static void asioRate(double) { asioAgain(); }
static long asioMessage(long selector, long value, void*, double*) {
  enum { Supported = 1, EngineVersion, Reset, BufferSize, Resync, Latencies, TimeInfo };
  switch (selector) {
    case Supported: return value == EngineVersion || value == Reset || value == Resync || value == Latencies || value == TimeInfo;
    case EngineVersion: return 2;
    case Reset: asioAgain(); return 1;
    case Resync: case Latencies: case TimeInfo: return 1;
  }
  return 0;
}

static int asioFailed(IAsio* driver, const std::string& what) {
  char text[128] = {};
  if (driver) driver->getErrorMessage(text);
  out.say(0, "error", what + (*text ? ": " + fromAnsi(text) : ""));
  Sleep(100);
  return 2;
}

/** Closes the driver when the app wants no more. Ends with 3 when the driver wants to be opened anew (its settings changed): the app starts this again. */
static int asioRun(const std::wstring& name, const std::vector<std::pair<int, int>>& wanted) {
  std::string problem;
  IAsio* driver = openDriver(name, problem);
  if (!driver) return asioFailed(nullptr, problem);
  HWND window = CreateWindowExW(0, L"STATIC", L"Discord Audio Relay", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, nullptr, nullptr);
  if (!driver->init(window)) return asioFailed(driver, "The ASIO driver did not start");
  long inputs = 0, outputs = 0, least = 0, most = 0, preferred = 0, step = 0;
  double rate = 0;
  if (driver->getChannels(&inputs, &outputs)) return asioFailed(driver, "The ASIO driver has no channels");
  std::vector<std::string> names;
  for (long i = 0; i < inputs; i++) {
    AsioChannelInfo info = {i, 1};
    names.push_back(driver->getChannelInfo(&info) ? "" : fromAnsi(std::string(info.name, strnlen(info.name, 32)).c_str()));
  }
  if (!inputs) return asioFailed(nullptr, "This ASIO driver has no inputs");
  if (driver->getBufferSize(&least, &most, &preferred, &step) || preferred <= 0) return asioFailed(driver, "The ASIO driver gave no buffer size");
  if (driver->getSampleRate(&rate) || rate < 8000) {
    rate = 48000;
    driver->setSampleRate(rate);
  }
  if (wanted.empty()) {  // only asked what it has
    out.say(0, "open", "", rate, &names);
    driver->Release();
    Sleep(100);
    return 0;
  }
  const auto place = [&](int channel) {
    for (size_t i = 0; i < asio.buffers.size(); i++) if (asio.buffers[i].channel == channel) return (int)i;
    asio.buffers.push_back({1, channel, {nullptr, nullptr}});
    return (int)asio.buffers.size() - 1;
  };
  for (const auto& [l, r] : wanted) {
    const int left = l >= 0 && l < inputs ? l : 0, right = r < 0 ? left : r < inputs ? r : left;
    asio.streams.push_back({place(left), place(right)});
  }
  asio.frames = preferred;
  asio.mix.resize(preferred * 2);
  static AsioCallbacks callbacks = {asioSwitch, asioRate, asioMessage, asioSwitchTime};
  if (driver->createBuffers(asio.buffers.data(), (long)asio.buffers.size(), preferred, &callbacks)) return asioFailed(driver, "The ASIO driver could not be opened (it may be in use)");
  for (const auto& b : asio.buffers) {
    AsioChannelInfo info = {b.channel, 1};
    driver->getChannelInfo(&info);
    if (!asioKnown(info.type)) return asioFailed(nullptr, "This ASIO driver uses a sample format this app can't read");
    asio.types.push_back(info.type);
  }
  if (driver->start()) return asioFailed(driver, "The ASIO driver did not start recording");
  for (size_t s = 0; s < asio.streams.size(); s++) out.say((uint32_t)s, "open", "", rate, &names);
  MSG m;
  while (GetMessageW(&m, nullptr, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessageW(&m);
  }
  driver->stop();
  driver->disposeBuffers();
  driver->Release();
  return (int)m.wParam;
}

int wmain(int argc, wchar_t** argv) {
  const std::wstring what = argc > 1 ? argv[1] : L"";
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  CoInitializeEx(nullptr, what == L"asio" ? COINIT_APARTMENTTHREADED : COINIT_MULTITHREADED);
  int code = 1;
  if (what == L"list") {
    code = list();
    fflush(stdout);
  } else if (argc > 2) {
    if (what == L"asio") {
      MSG m;
      PeekMessageW(&m, nullptr, 0, 0, PM_NOREMOVE);  // makes this thread's message queue
      asio.thread = GetCurrentThreadId();
      out.onEnd = [] {
        asioEnd();
        Sleep(1500);  // some drivers hang
        std::_Exit(0);
      };
    }
    if (what != L"play") out.start();  // (stdin is the sound then)
    if (what == L"output" || what == L"play") code = output(argv[2], what == L"play");
    else if (what == L"app") code = app(lower(argv[2]));
    else if (what == L"asio") {
      std::vector<std::pair<int, int>> wanted;
      for (int i = 3; i < argc; i++) {
        int l = 0, r = -1;
        if (swscanf(argv[i], L"%d,%d", &l, &r) >= 1) wanted.push_back({l, r});
      }
      code = asioRun(argv[2], wanted);
    }
  } else fprintf(stderr, "usage: audiotap list | output <id> | play <id> | app <program> | asio <driver> <left,right>...\n");
  fflush(stderr);
  std::_Exit(code);  // (some drivers crash while being unloaded)
}
