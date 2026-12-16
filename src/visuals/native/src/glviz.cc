// glviz: GPU-rendered, audio-reactive background for the relay window.
//
// Draws with OpenGL 3.3 in its own context (Qt keeps drawing the UI in software): through a hidden
// window on Windows (WGL), and without any window on Linux (EGL) and macOS (CGL),
// then reads the finished frames back as BGRA pixels. It belongs to one thread (the studio's, see
// studioWorker.ts): nothing here may be called from another.
// The full picture (for video) is read back through two pixel buffer objects, so that waits for
// nothing: each call returns the frame rendered by the call before it. view() gives the newest frame
// at any other size, scaled by the GPU, for the places it is shown in the app.
//
// Passes per frame, at the render resolution:
//   1. warp:      the previous frame, zoomed / rotated / swirled / folded and faded (the feedback loop)
//   2. shapes:    the waveform as a soft ribbon, plus a bass ring and orbiting dots, added on top
//   3. composite: tone mapping and vignette into an 8-bit image, flipped for top-down readback
// With a second layer, passes 1 and 2 also run for it, in a feedback loop of its own, and pass 3
// blends the two: still one image, one readback.
// The current song's cover can be in it too, as a texture: mixed into the first layer's loop (which
// then drags it along), or bent in one of a few ways behind the effects in pass 3.
//
// Several pictures can be made side by side (the light show, and a preview of other settings), each
// with its own size, feedback loop and cover. They share the context and the shaders.
//
// Node-API only (no npm packages). Exports: info() and create(w, h), which returns a picture:
// resize(w, h), render(out or null, params, wave[, params of layer 2, blend mode, amount]), view(out, w, h),
// setCover(bgra, w, h), coverLook(style, amount, fade), colors(palette, amount), destroy().

#if defined(_WIN32)
#include <windows.h>
#include <GL/gl.h>
#include <timeapi.h>
#elif defined(__APPLE__)
#define GL_SILENCE_DEPRECATION
#include <OpenGL/OpenGL.h>
#include <OpenGL/gl3.h>
#else
#define EGL_NO_X11
#include <EGL/egl.h>
#include <EGL/eglext.h>
#define GL_GLEXT_PROTOTYPES
#include <GL/glcorearb.h>
#endif
#include <node_api.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <string>
#include <vector>

#ifdef _WIN32
// ---------- OpenGL 3.3 entry points (opengl32 only exports 1.1; other systems link them all) ----------

typedef char GLchar;
typedef ptrdiff_t GLsizeiptr;
typedef ptrdiff_t GLintptr;

#define GL_FRAGMENT_SHADER 0x8B30
#define GL_VERTEX_SHADER 0x8B31
#define GL_COMPILE_STATUS 0x8B81
#define GL_LINK_STATUS 0x8B82
#define GL_INFO_LOG_LENGTH 0x8B84
#define GL_ARRAY_BUFFER 0x8892
#define GL_PIXEL_PACK_BUFFER 0x88EB
#define GL_STREAM_DRAW 0x88E0
#define GL_STREAM_READ 0x88E1
#define GL_MAP_READ_BIT 0x0001
#define GL_FRAMEBUFFER 0x8D40
#define GL_READ_FRAMEBUFFER 0x8CA8
#define GL_DRAW_FRAMEBUFFER 0x8CA9
#define GL_COLOR_ATTACHMENT0 0x8CE0
#define GL_FRAMEBUFFER_COMPLETE 0x8CD5
#define GL_TEXTURE0 0x84C0
#define GL_RGBA16F 0x881A
#define GL_HALF_FLOAT 0x140B
#define GL_BGRA 0x80E1
#define GL_MIRRORED_REPEAT 0x8370
#define GL_CLAMP_TO_EDGE 0x812F
#define WGL_CONTEXT_MAJOR_VERSION_ARB 0x2091
#define WGL_CONTEXT_MINOR_VERSION_ARB 0x2092
#define WGL_CONTEXT_PROFILE_MASK_ARB 0x9126
#define WGL_CONTEXT_CORE_PROFILE_BIT_ARB 0x00000001

#define GL_FUNCS(X)                                                                                    \
  X(GLuint, glCreateShader, (GLenum))                                                                  \
  X(void, glShaderSource, (GLuint, GLsizei, const GLchar* const*, const GLint*))                       \
  X(void, glCompileShader, (GLuint))                                                                   \
  X(void, glGetShaderiv, (GLuint, GLenum, GLint*))                                                     \
  X(void, glGetShaderInfoLog, (GLuint, GLsizei, GLsizei*, GLchar*))                                    \
  X(void, glDeleteShader, (GLuint))                                                                    \
  X(GLuint, glCreateProgram, ())                                                                       \
  X(void, glAttachShader, (GLuint, GLuint))                                                            \
  X(void, glLinkProgram, (GLuint))                                                                     \
  X(void, glGetProgramiv, (GLuint, GLenum, GLint*))                                                    \
  X(void, glGetProgramInfoLog, (GLuint, GLsizei, GLsizei*, GLchar*))                                   \
  X(void, glUseProgram, (GLuint))                                                                      \
  X(void, glDeleteProgram, (GLuint))                                                                   \
  X(GLint, glGetUniformLocation, (GLuint, const GLchar*))                                              \
  X(void, glUniform1f, (GLint, GLfloat))                                                               \
  X(void, glUniform2f, (GLint, GLfloat, GLfloat))                                                      \
  X(void, glUniform3f, (GLint, GLfloat, GLfloat, GLfloat))                                             \
  X(void, glUniform3fv, (GLint, GLsizei, const GLfloat*))                                              \
  X(void, glUniform1i, (GLint, GLint))                                                                 \
  X(void, glGenVertexArrays, (GLsizei, GLuint*))                                                       \
  X(void, glBindVertexArray, (GLuint))                                                                 \
  X(void, glDeleteVertexArrays, (GLsizei, const GLuint*))                                              \
  X(void, glGenBuffers, (GLsizei, GLuint*))                                                            \
  X(void, glBindBuffer, (GLenum, GLuint))                                                              \
  X(void, glBufferData, (GLenum, GLsizeiptr, const void*, GLenum))                                     \
  X(void, glDeleteBuffers, (GLsizei, const GLuint*))                                                   \
  X(void, glEnableVertexAttribArray, (GLuint))                                                         \
  X(void, glVertexAttribPointer, (GLuint, GLint, GLenum, GLboolean, GLsizei, const void*))             \
  X(void*, glMapBufferRange, (GLenum, GLintptr, GLsizeiptr, GLbitfield))                               \
  X(GLboolean, glUnmapBuffer, (GLenum))                                                                \
  X(void, glGenFramebuffers, (GLsizei, GLuint*))                                                       \
  X(void, glBindFramebuffer, (GLenum, GLuint))                                                         \
  X(void, glFramebufferTexture2D, (GLenum, GLenum, GLenum, GLuint, GLint))                             \
  X(GLenum, glCheckFramebufferStatus, (GLenum))                                                        \
  X(void, glDeleteFramebuffers, (GLsizei, const GLuint*))                                              \
  X(void, glBlitFramebuffer, (GLint, GLint, GLint, GLint, GLint, GLint, GLint, GLint, GLbitfield, GLenum)) \
  X(void, glActiveTexture, (GLenum))                                                                   \
  X(void, glGenerateMipmap, (GLenum))

#define DECLARE(ret, name, args) typedef ret(APIENTRY* PFN_##name) args; static PFN_##name name;
GL_FUNCS(DECLARE)
#undef DECLARE

typedef HGLRC(WINAPI* PFN_wglCreateContextAttribsARB)(HDC, HGLRC, const int*);

static bool loadGl(std::string& err) {
#define LOAD(ret, name, args)                                                \
  name = (PFN_##name)wglGetProcAddress(#name);                               \
  if (!name) { err = "missing OpenGL function " #name; return false; }
  GL_FUNCS(LOAD)
#undef LOAD
  return true;
}

#endif

// ---------- the OpenGL context, per system ----------
// openContext makes a 3.3 core context and makes it current; useContext makes it current again;
// closeContext lets go of it.

#if defined(_WIN32)

static HWND hwnd;
static HDC hdc;
static HGLRC ctx;

static bool openContext(std::string& err) {
  timeBeginPeriod(1); // timers every 15.6 ms otherwise: too coarse for a steady 60 frames a second
  WNDCLASSA wc = {};
  wc.lpfnWndProc = DefWindowProcA;
  wc.hInstance = GetModuleHandleA(nullptr);
  wc.lpszClassName = "glviz_hidden";
  RegisterClassA(&wc);
  hwnd = CreateWindowExA(0, wc.lpszClassName, "", WS_POPUP, 0, 0, 1, 1, nullptr, nullptr, wc.hInstance, nullptr);
  if (!hwnd) { err = "could not create the hidden window"; return false; }
  hdc = GetDC(hwnd);
  PIXELFORMATDESCRIPTOR pfd = {};
  pfd.nSize = sizeof pfd;
  pfd.nVersion = 1;
  pfd.dwFlags = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER;
  pfd.iPixelType = PFD_TYPE_RGBA;
  pfd.cColorBits = 32;
  int pf = ChoosePixelFormat(hdc, &pfd);
  if (!pf || !SetPixelFormat(hdc, pf, &pfd)) { err = "no OpenGL pixel format"; return false; }
  HGLRC legacy = wglCreateContext(hdc);
  if (!legacy || !wglMakeCurrent(hdc, legacy)) { err = "could not create an OpenGL context"; return false; }
  auto createAttribs = (PFN_wglCreateContextAttribsARB)wglGetProcAddress("wglCreateContextAttribsARB");
  if (!createAttribs) { err = "OpenGL 3.3 is not available (no wglCreateContextAttribsARB)"; return false; }
  const int attribs[] = {WGL_CONTEXT_MAJOR_VERSION_ARB, 3, WGL_CONTEXT_MINOR_VERSION_ARB, 3,
                         WGL_CONTEXT_PROFILE_MASK_ARB, WGL_CONTEXT_CORE_PROFILE_BIT_ARB, 0};
  ctx = createAttribs(hdc, nullptr, attribs);
  wglMakeCurrent(nullptr, nullptr);
  wglDeleteContext(legacy);
  if (!ctx || !wglMakeCurrent(hdc, ctx)) { err = "OpenGL 3.3 core context failed"; return false; }
  return loadGl(err);
}
static bool hasContext() { return ctx != nullptr; }
static void useContext() { wglMakeCurrent(hdc, ctx); }
static void closeContext() {
  timeEndPeriod(1);
  if (ctx) {
    wglMakeCurrent(nullptr, nullptr);
    wglDeleteContext(ctx);
  }
  if (hdc) ReleaseDC(hwnd, hdc);
  if (hwnd) DestroyWindow(hwnd);
  ctx = nullptr;
  hdc = nullptr;
  hwnd = nullptr;
}

#elif defined(__APPLE__)

static CGLContextObj ctx;

static bool openContext(std::string& err) {
  // A 4.1 context where there is one (every Mac since 2012), which also takes 3.3 shaders.
  CGLPixelFormatObj pf = nullptr;
  GLint n = 0;
  // On the graphics card, else (e.g. in a virtual machine) with Apple's software renderer.
  const struct { int profile; CGLPixelFormatAttribute renderer; } tries[] = {
      {(int)kCGLOGLPVersion_GL4_Core, kCGLPFAAccelerated}, {(int)kCGLOGLPVersion_3_2_Core, kCGLPFAAccelerated},
      {(int)kCGLOGLPVersion_GL4_Core, kCGLPFAAllowOfflineRenderers}, {(int)kCGLOGLPVersion_3_2_Core, kCGLPFAAllowOfflineRenderers}};
  for (const auto& t : tries) {
    const CGLPixelFormatAttribute attribs[] = {kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)t.profile,
                                               kCGLPFAAllowOfflineRenderers, kCGLPFAColorSize, (CGLPixelFormatAttribute)24,
                                               t.renderer, (CGLPixelFormatAttribute)0};
    if (CGLChoosePixelFormat(attribs, &pf, &n) == kCGLNoError && pf) break;
    pf = nullptr;
  }
  if (!pf) { err = "no OpenGL pixel format"; return false; }
  CGLError e = CGLCreateContext(pf, nullptr, &ctx);
  CGLDestroyPixelFormat(pf);
  if (e != kCGLNoError || CGLSetCurrentContext(ctx) != kCGLNoError) { err = "OpenGL 3.3 core context failed"; return false; }
  return true;
}
static bool hasContext() { return ctx != nullptr; }
static void useContext() { CGLSetCurrentContext(ctx); }
static void closeContext() {
  if (ctx) {
    CGLSetCurrentContext(nullptr);
    CGLDestroyContext(ctx);
  }
  ctx = nullptr;
}

#else

static EGLDisplay dpy = EGL_NO_DISPLAY;
static EGLContext ctx = EGL_NO_CONTEXT;

static void closeContext() {
  if (ctx != EGL_NO_CONTEXT) {
    eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    eglDestroyContext(dpy, ctx);
  }
  // The display stays initialised: Qt may be using the same one.
  ctx = EGL_NO_CONTEXT;
  dpy = EGL_NO_DISPLAY;
}

/** A 3.3 core context on this display, current without any surface. */
static bool tryDisplay(EGLDisplay d) {
  if (d == EGL_NO_DISPLAY || !eglInitialize(d, nullptr, nullptr)) return false;
  const char* ext = eglQueryString(d, EGL_EXTENSIONS);
  if (!ext || !strstr(ext, "EGL_KHR_surfaceless_context") || !eglBindAPI(EGL_OPENGL_API)) return false;
  const EGLint cfgAttribs[] = {EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT, EGL_SURFACE_TYPE, 0, EGL_NONE};
  EGLConfig cfg;
  EGLint n = 0;
  if (!eglChooseConfig(d, cfgAttribs, &cfg, 1, &n) || n < 1) return false;
  const EGLint attribs[] = {EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 3,
                            EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT, EGL_NONE};
  dpy = d;
  ctx = eglCreateContext(d, cfg, EGL_NO_CONTEXT, attribs);
  if (ctx != EGL_NO_CONTEXT && eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx)) return true;
  closeContext();
  return false;
}

static bool openContext(std::string& err) {
  // Straight to the GPUs first (no X11 or Wayland needed), then whatever EGL offers; a software
  // renderer only when nothing else works.
  auto getDisplay = (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
  auto queryDevices = (PFNEGLQUERYDEVICESEXTPROC)eglGetProcAddress("eglQueryDevicesEXT");
  auto deviceString = (PFNEGLQUERYDEVICESTRINGEXTPROC)eglGetProcAddress("eglQueryDeviceStringEXT");
  std::vector<EGLDisplay> software;
  if (getDisplay && queryDevices && deviceString) {
    EGLDeviceEXT devices[16];
    EGLint n = 0;
    if (queryDevices(16, devices, &n)) {
      for (int i = 0; i < n; i++) {
        EGLDisplay d = getDisplay(EGL_PLATFORM_DEVICE_EXT, devices[i], nullptr);
        const char* ext = deviceString(devices[i], EGL_EXTENSIONS);
        if (ext && strstr(ext, "software")) software.push_back(d);
        else if (tryDisplay(d)) return true;
      }
    }
  }
  if (tryDisplay(eglGetDisplay(EGL_DEFAULT_DISPLAY))) return true;
  for (EGLDisplay d : software) if (tryDisplay(d)) return true;
  err = "OpenGL 3.3 is not available through EGL";
  return false;
}
static bool hasContext() { return ctx != EGL_NO_CONTEXT; }
static void useContext() {
  eglBindAPI(EGL_OPENGL_API);
  eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx);
}

#endif

// ---------- shaders ----------

static const char* VS_FULL = R"(#version 330 core
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
})";

// Feedback: where each pixel of the new frame comes from in the old one.
static const char* FS_WARP = R"(#version 330 core
in vec2 uv;
out vec4 o;
uniform sampler2D prev;
uniform vec2 res;
uniform float time, bass, mid, treb;
uniform float zoom, zoomBass, rot, swirl, warp, warpSpeed, warpScale, decay, dx, dy, cx, cy, kaleido, blur, hueShift;
uniform float ripple, rippleFreq, mirror;
vec3 hueRotate(vec3 c, float a) {
  const vec3 k = vec3(0.57735);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
void main() {
  vec2 asp = vec2(res.x / res.y, 1.0);
  vec2 p = (uv - vec2(cx, cy)) * asp;
  if (mirror > 0.5) p.x = abs(p.x);          // left / right symmetry
  if (mirror > 1.5) p.y = abs(p.y);          // and top / bottom
  float r = length(p);
  float a = atan(p.y, p.x);
  r += ripple * 0.01 * sin(r * rippleFreq - time * 3.0); // rings moving outward
  if (kaleido > 1.5) {
    float seg = 6.2831853 / kaleido;
    a = mod(a, seg);
    a = abs(a - seg * 0.5);
  }
  a += rot + swirl * (1.0 - min(r, 1.0)) * (0.6 + mid);
  r /= zoom + zoomBass * bass;
  vec2 q = vec2(cos(a), sin(a)) * r;
  q += warp * 0.012 * vec2(sin(q.y * warpScale + time * warpSpeed), cos(q.x * warpScale * 1.31 - time * warpSpeed * 0.87));
  vec2 s = q / asp + vec2(cx, cy) + vec2(dx, dy);
  vec3 c = texture(prev, s).rgb;
  if (blur > 0.0) {
    vec2 px = 1.0 / res;
    vec3 b = texture(prev, s + vec2(px.x, 0)).rgb + texture(prev, s - vec2(px.x, 0)).rgb
           + texture(prev, s + vec2(0, px.y)).rgb + texture(prev, s - vec2(0, px.y)).rgb;
    c = mix(c, b * 0.25, blur);
  }
  c = hueRotate(c, hueShift) * decay;
  o = vec4(max(c - 0.002, 0.0), 1.0);
})";

// Ribbon (waveform): soft across its width.
static const char* VS_RIBBON = R"(#version 330 core
layout(location = 0) in vec3 v;
out float across;
void main() { across = v.z; gl_Position = vec4(v.xy, 0.0, 1.0); })";
static const char* FS_RIBBON = R"(#version 330 core
in float across;
out vec4 o;
uniform vec3 color;
uniform float alpha;
void main() { float e = 1.0 - abs(across); o = vec4(color * alpha * e * e, 1.0); })";

// Bass ring and orbiting dots, added over the whole frame.
static const char* FS_SHAPES = R"(#version 330 core
in vec2 uv;
out vec4 o;
uniform vec2 res;
uniform float time, bass, mid, treb, vol;
uniform float ringAmount, dots, dotSize, cx, cy, lasers, laserSpeed;
uniform vec3 ringColor;
vec3 hsv(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
void main() {
  vec2 asp = vec2(res.x / res.y, 1.0);
  vec2 p = (uv - vec2(cx, cy)) * asp;
  float r = length(p);
  vec3 c = vec3(0.0);
  if (ringAmount > 0.0) {
    float R = 0.12 + 0.22 * bass;
    float w = 0.004 + 0.01 * bass;
    c += ringColor * ringAmount * bass * exp(-pow((r - R) / w, 2.0));
  }
  for (int i = 0; i < 12; i++) {
    if (float(i) >= dots) break;
    float a = time * (0.4 + 0.25 * mid) + 6.2831853 * float(i) / dots;
    vec2 d = vec2(cos(a), sin(a)) * (0.25 + 0.1 * sin(time * 0.7 + float(i)) + 0.15 * treb);
    float k = length(p - d);
    c += ringColor * (0.4 + vol) * exp(-pow(k / dotSize, 2.0));
  }
  // Lasers: thin beams from the centre, sweeping, each its own color, brighter on the beat.
  for (int i = 0; i < 16; i++) {
    if (float(i) >= lasers) break;
    float a = time * laserSpeed * (i % 2 == 0 ? 1.0 : -0.7) + 6.2831853 * float(i) / lasers + 0.3 * sin(time * 0.5 + float(i));
    vec2 dir = vec2(cos(a), sin(a));
    float along = dot(p, dir);
    if (along <= 0.0) continue;
    float d = abs(dot(p, vec2(-dir.y, dir.x)));
    float w = 0.0015 + 0.002 * bass;
    c += hsv(float(i) / lasers + time * 0.05) * (0.5 + bass) * exp(-pow(d / w, 2.0)) * min(1.0, along * 4.0);
  }
  o = vec4(c, 1.0);
})";

// The cover, mixed into the feedback loop: the effect then pulls it apart.
static const char* FS_MELT = R"(#version 330 core
in vec2 uv;
out vec4 o;
uniform sampler2D cover0, cover1;
uniform vec2 res;
uniform float time, bass, fade, amount, exposure;
void main() {
  vec2 p = (uv - 0.5) * vec2(res.x / res.y, 1.0);
  p += 0.012 * vec2(sin(p.y * 9.0 + time * 0.9), cos(p.x * 8.0 - time * 0.7));
  float size = 0.27 * (1.0 + 0.10 * min(bass, 2.0));
  vec2 s = p / size * 0.5 + 0.5;
  vec2 e = abs(s - 0.5) * 2.0;
  float mask = smoothstep(1.0, 0.82, e.x) * smoothstep(1.0, 0.82, e.y);
  vec2 t = vec2(s.x, 1.0 - s.y); // the cover's first row is its top; this picture's is its bottom
  vec3 c = mix(texture(cover0, t).rgb, texture(cover1, t).rgb, fade);
  // Undoes the tone mapping of pass 3, so the cover comes out in its own colors.
  o = vec4(-log(1.0 - c * 0.92) / max(exposure, 0.2), mask * amount);
})";

// Tone maps each layer, blends the second over the first, then adds the flashes.
static const char* FS_OUT = R"(#version 330 core
in vec2 uv;
out vec4 o;
uniform sampler2D img, img2;
uniform float exposure, vignette, flash, invert;
uniform float exposure2, vignette2, flash2, invert2;
uniform vec3 flashColor, flashColor2;
uniform int blend;      // same order as BLEND_MODES in src/visuals/background.ts
uniform float amount;   // of the second layer; 0 = there is none
uniform sampler2D cover0, cover1;
uniform int coverStyle; // same order as COVER_STYLES in src/visuals/background.ts
uniform float coverAmount, coverFade, time, bass, mid;
uniform vec2 res;
uniform vec3 palette[5];   // colors of the cover
uniform float paletteAmount;
vec3 coverAt(vec2 s, float lod) {
  return mix(textureLod(cover0, s, lod).rgb, textureLod(cover1, s, lod).rgb, coverFade);
}
// The cover over the whole picture, bent. uv is top-down here.
vec3 cover() {
  float wide = res.x / res.y;
  vec2 p = (uv - 0.5) * vec2(wide, 1.0);
  float hit = min(bass, 2.0);
  float lod = max(0.0, log2(512.0 / max(res.x, res.y)));
  if (coverStyle == 4) { // tunnel: around it and into the distance
    float r = length(p) + 1e-4;
    float a = atan(p.y, p.x) / 3.14159265 + 0.04 * sin(time * 0.3 + r * 3.0);
    float l = log2(512.0 * 0.3 / (r * r) / res.y + 1.0);
    return coverAt(vec2(a, 0.3 / r + time * 0.16), l) * smoothstep(0.03, 0.4 - 0.08 * hit, r);
  }
  if (coverStyle == 5) { // kaleidoscope
    float r = length(p) * (1.0 - 0.06 * hit);
    float seg = 6.2831853 / 8.0;
    float a = abs(mod(atan(p.y, p.x) + time * 0.08, seg) - seg * 0.5) + time * 0.05;
    return coverAt(vec2(cos(a), sin(a)) * r * 0.9 + 0.5 + 0.12 * vec2(sin(time * 0.21), cos(time * 0.17)), lod);
  }
  if (coverStyle == 3) { // swirl: wound up around the middle, and back
    float r = length(p);
    float a = 3.2 * sin(time * 0.22) * (1.0 - smoothstep(0.0, 0.95, r)) + 0.12 * (mid - 1.0) * (1.0 - min(r, 1.0));
    p = mat2(cos(a), sin(a), -sin(a), cos(a)) * p * (1.0 - 0.05 * hit);
  } else { // liquid: slow waves over waves
    float w = 0.05 + 0.02 * hit;
    for (float i = 1.0; i < 4.0; i++)
      p += w / i * vec2(sin(p.y * 3.1 * i + time * 0.55 + i * 1.7), cos(p.x * 2.7 * i - time * 0.43 + i * 2.3));
  }
  return coverAt(p / wide * 0.92 + 0.5, lod);
}
vec3 tone(vec3 c, float exposure, float vignette, float invert, vec2 t) {
  c = vec3(1.0) - exp(-c * exposure);
  vec2 d = t - 0.5;
  c *= 1.0 - vignette * dot(d, d) * 2.2;
  return clamp(mix(c, vec3(1.0) - c, invert), 0.0, 1.0); // negative on the beat
}
// The picture in the palette's colors: how warm, green and bright a spot is says where on it, without
// jumps. Brightness stays, and so do white cores.
vec3 recolor(vec3 c) {
  float v = max(c.r, max(c.g, c.b)), low = min(c.r, min(c.g, c.b));
  float at = fract(v * 0.5 + 0.4 * (c.r - c.b) + 0.35 * (c.g - 0.5 * (c.r + c.b)) + 1.0) * 5.0;
  int i = int(at) % 5;
  vec3 p = mix(palette[i], palette[(i + 1) % 5], smoothstep(0.0, 1.0, fract(at)));
  return mix(p * v, vec3(v), smoothstep(0.8, 1.0, low) * 0.7);
}
void main() {
  vec2 t = vec2(uv.x, 1.0 - uv.y); // top-down rows for the UI
  vec3 a = tone(texture(img, t).rgb, exposure, vignette, invert, t);
  if (amount > 0.0) {
    vec3 b = tone(texture(img2, t).rgb, exposure2, vignette2, invert2, t);
    vec3 c = b;                                                // mix: a plain crossfade
    if (blend == 1) c = 1.0 - (1.0 - a) * (1.0 - b);           // screen
    else if (blend == 2) c = a + b;                            // add
    else if (blend == 3) c = max(a, b);                        // lighten
    else if (blend == 4) c = mix(2.0 * a * b, 1.0 - 2.0 * (1.0 - a) * (1.0 - b), step(0.5, a)); // overlay
    else if (blend == 5) c = a * b;                            // multiply
    else if (blend == 6) c = abs(a - b);                       // difference
    a = mix(a, clamp(c, 0.0, 1.0), amount) + flashColor2 * flash2;
  }
  if (paletteAmount > 0.0) a = mix(a, recolor(clamp(a, 0.0, 1.0)), paletteAmount);
  if (coverStyle > 1 && coverAmount > 0.0) a = 1.0 - (1.0 - clamp(a, 0.0, 1.0)) * (1.0 - cover() * coverAmount * 0.85);
  o = vec4(clamp(a + flashColor * flash, 0.0, 1.0), 1.0);      // flash on the beat
})";

// ---------- parameters (same order as PARAMS in src/visuals/presets.ts) ----------

enum P {
  TIME, BASS, MID, TREB, VOL,
  ZOOM, ZOOM_BASS, ROT, SWIRL, WARP, WARP_SPEED, WARP_SCALE, DECAY, DX, DY, CX, CY, KALEIDO, BLUR, HUE_SHIFT,
  WAVE_MODE, WAVE_SCALE, WAVE_THICK, WAVE_ALPHA, WAVE_R, WAVE_G, WAVE_B, WAVE_Y,
  RING, RING_R, RING_G, RING_B, DOTS, DOT_SIZE,
  EXPOSURE, VIGNETTE,
  RIPPLE, RIPPLE_FREQ, MIRROR,
  FLASH, FLASH_R, FLASH_G, FLASH_B, INVERT, LASERS, LASER_SPEED,
  P_COUNT
};

// ---------- state ----------

struct Target {
  GLuint tex = 0, fbo = 0;
};

// Shared by all pictures.
static GLuint vao, ribbonVbo;
static GLuint progWarp, progRibbon, progShapes, progMelt, progOut;
static std::string glInfo;
static int pictures = 0;

static GLuint compile(GLenum type, const char* src, std::string& err) {
  GLuint s = glCreateShader(type);
  glShaderSource(s, 1, &src, nullptr);
  glCompileShader(s);
  GLint ok = 0;
  glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    char log[2048];
    glGetShaderInfoLog(s, sizeof log, nullptr, log);
    err = std::string("shader: ") + log;
    return 0;
  }
  return s;
}

static GLuint program(const char* vs, const char* fs, std::string& err) {
  GLuint v = compile(GL_VERTEX_SHADER, vs, err);
  if (!v) return 0;
  GLuint f = compile(GL_FRAGMENT_SHADER, fs, err);
  if (!f) return 0;
  GLuint p = glCreateProgram();
  glAttachShader(p, v);
  glAttachShader(p, f);
  glLinkProgram(p);
  glDeleteShader(v);
  glDeleteShader(f);
  GLint ok = 0;
  glGetProgramiv(p, GL_LINK_STATUS, &ok);
  if (!ok) {
    char log[2048];
    glGetProgramInfoLog(p, sizeof log, nullptr, log);
    err = std::string("link: ") + log;
    return 0;
  }
  return p;
}

static void freeTarget(Target& t) {
  if (t.fbo) glDeleteFramebuffers(1, &t.fbo);
  if (t.tex) glDeleteTextures(1, &t.tex);
  t = Target{};
}

static bool makeTarget(Target& t, int W, int H, bool hdr, std::string& err) {
  glGenTextures(1, &t.tex);
  glBindTexture(GL_TEXTURE_2D, t.tex);
  if (hdr) glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA16F, W, H, 0, GL_RGBA, GL_HALF_FLOAT, nullptr);
  else glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, W, H, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, hdr ? GL_MIRRORED_REPEAT : GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, hdr ? GL_MIRRORED_REPEAT : GL_CLAMP_TO_EDGE);
  glGenFramebuffers(1, &t.fbo);
  glBindFramebuffer(GL_FRAMEBUFFER, t.fbo);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, t.tex, 0);
  if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
    err = "framebuffer incomplete";
    return false;
  }
  glClearColor(0, 0, 0, 1);
  glClear(GL_COLOR_BUFFER_BIT);
  return true;
}

static void stopGl() {
  if (hasContext()) {
    useContext();
    if (vao) { // made together with the buffer
      glDeleteBuffers(1, &ribbonVbo);
      glDeleteVertexArrays(1, &vao);
    }
    for (GLuint p : {progWarp, progRibbon, progShapes, progMelt, progOut}) if (p) glDeleteProgram(p);
  }
  closeContext();
  vao = 0;
  progWarp = progRibbon = progShapes = progMelt = progOut = 0;
}

static bool startGl(std::string& err) {
  if (!openContext(err)) return false;
  glInfo = std::string((const char*)glGetString(GL_RENDERER)) + " | " + (const char*)glGetString(GL_VERSION);

  if (!(progWarp = program(VS_FULL, FS_WARP, err))) return false;
  if (!(progRibbon = program(VS_RIBBON, FS_RIBBON, err))) return false;
  if (!(progShapes = program(VS_FULL, FS_SHAPES, err))) return false;
  if (!(progMelt = program(VS_FULL, FS_MELT, err))) return false;
  if (!(progOut = program(VS_FULL, FS_OUT, err))) return false;
  glGenVertexArrays(1, &vao);
  glBindVertexArray(vao);
  glGenBuffers(1, &ribbonVbo);
  return true;
}

// ---------- one frame ----------

static void u1(GLuint p, const char* n, float v) { glUniform1f(glGetUniformLocation(p, n), v); }

static void fullscreen() { glDrawArrays(GL_TRIANGLES, 0, 3); }

/** Builds the waveform ribbon (triangle strip, x y across) for a wave mode. wave: n interleaved L,R. */
static void buildRibbon(int W, int H, std::vector<float>& out, const float* P, const float* wave, int n) {
  out.clear();
  int mode = (int)P[WAVE_MODE];
  float scale = P[WAVE_SCALE], thick = P[WAVE_THICK] / H * 2.0f;
  float aspect = (float)W / H;
  std::vector<float> xs(n), ys(n);
  for (int i = 0; i < n; i++) {
    float l = wave[i * 2], r = wave[i * 2 + 1], m = (l + r) * 0.5f;
    float t = (float)i / (n - 1);
    if (mode == 1) { // circle
      float a = t * 6.2831853f, rad = 0.32f + m * scale * 0.5f;
      xs[i] = std::cos(a) * rad / aspect + (P[CX] - 0.5f) * 2.0f;
      ys[i] = std::sin(a) * rad + (P[CY] - 0.5f) * 2.0f;
    } else if (mode == 2) { // X-Y: left across, right up
      xs[i] = l * scale * 0.8f / aspect;
      ys[i] = r * scale * 0.8f;
    } else if (mode == 3) { // mirrored pair of lines
      xs[i] = t * 2.0f - 1.0f;
      ys[i] = (i & 1 ? 1.0f : -1.0f) * (0.25f + std::fabs(m) * scale);
    } else { // line across
      xs[i] = t * 2.0f - 1.0f;
      ys[i] = P[WAVE_Y] + m * scale;
    }
  }
  if (mode == 3) { // the alternating points above make a zigzag; split it into two smooth lines instead
    std::vector<float> top, bottom;
    for (int i = 0; i < n; i++) {
      float m = (wave[i * 2] + wave[i * 2 + 1]) * 0.5f;
      float x = (float)i / (n - 1) * 2.0f - 1.0f;
      top.push_back(x), top.push_back(0.35f + m * scale);
      bottom.push_back(x), bottom.push_back(-0.35f - m * scale);
    }
    xs.clear(), ys.clear();
    for (size_t i = 0; i < top.size(); i += 2) xs.push_back(top[i]), ys.push_back(top[i + 1]);
    // a break between the two lines: repeat the last and first points (degenerate triangles)
    size_t half = xs.size();
    for (size_t i = 0; i < bottom.size(); i += 2) xs.push_back(bottom[i]), ys.push_back(bottom[i + 1]);
    n = (int)xs.size();
    for (int i = 0; i < n; i++) {
      int a = i > 0 ? i - 1 : i, b = i < n - 1 ? i + 1 : i;
      if ((size_t)i == half - 1) b = i;
      if ((size_t)i == half) a = i;
      float tx = (xs[b] - xs[a]) * aspect, ty = ys[b] - ys[a];
      float len = std::sqrt(tx * tx + ty * ty) + 1e-6f;
      float nx = -ty / len / aspect * thick, ny = tx / len * thick;
      if ((size_t)i == half) { // degenerate joins
        out.insert(out.end(), {out[out.size() - 3], out[out.size() - 2], 0});
        out.insert(out.end(), {xs[i] + nx, ys[i] + ny, 1});
      }
      out.insert(out.end(), {xs[i] + nx, ys[i] + ny, 1, xs[i] - nx, ys[i] - ny, -1});
    }
    return;
  }
  for (int i = 0; i < n; i++) {
    int a = i > 0 ? i - 1 : i, b = i < n - 1 ? i + 1 : i;
    float tx = (xs[b] - xs[a]) * aspect, ty = ys[b] - ys[a];
    float len = std::sqrt(tx * tx + ty * ty) + 1e-6f;
    float nx = -ty / len / aspect * thick, ny = tx / len * thick;
    out.insert(out.end(), {xs[i] + nx, ys[i] + ny, 1, xs[i] - nx, ys[i] - ny, -1});
  }
}

// ---------- a picture ----------

/** The picture at the size of one of its places. */
struct View {
  int w, h;
  Target t;
  long long used; // the frame it was last asked for
};

struct Picture {
  bool ready = false;
  int W = 0, H = 0;
  GLuint pbo[2] = {0, 0};
  Target feed[2][2], outImg; // per layer; the second one's exist only while it is in use
  int cur = 0;
  // The song's cover and the one before it (fading from one to the other), and how it is shown.
  GLuint coverTex[2] = {0, 0};
  int coverNow = 0, coverStyle = 0;
  float coverAmount = 0, coverFade = 1;
  float palette[15] = {};
  float paletteAmount = 0;
  long long frameNo = 0;
  bool reading = false; // the frame before this one is on its way into a pixel buffer
  std::vector<View> views;

  void freeLayer(int layer) {
    for (auto& t : feed[layer]) freeTarget(t);
  }

  bool makeLayer(int layer, std::string& err) {
    freeLayer(layer);
    return makeTarget(feed[layer][0], W, H, true, err) && makeTarget(feed[layer][1], W, H, true, err);
  }

  bool makeTargets(std::string& err) {
    freeTarget(outImg);
    if (!makeLayer(0, err) || !makeTarget(outImg, W, H, false, err)) return false;
    if (feed[1][0].tex && !makeLayer(1, err)) return false;
    for (GLuint b : pbo) {
      glBindBuffer(GL_PIXEL_PACK_BUFFER, b);
      glBufferData(GL_PIXEL_PACK_BUFFER, (GLsizeiptr)W * H * 4, nullptr, GL_STREAM_READ);
    }
    glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    reading = false;
    return true;
  }

  bool start(int w, int h, std::string& err) {
    if (!pictures && !startGl(err)) {
      stopGl();
      return false;
    }
    pictures++;
    useContext();
    glGenBuffers(2, pbo);
    W = w;
    H = h;
    ready = true;
    if (makeTargets(err)) return true;
    stop();
    return false;
  }

  void stop() {
    if (!ready) return;
    ready = false;
    useContext();
    freeLayer(0);
    freeLayer(1);
    freeTarget(outImg);
    for (View& v : views) freeTarget(v.t);
    views.clear();
    glDeleteBuffers(2, pbo);
    for (GLuint& t : coverTex) {
      if (t) glDeleteTextures(1, &t);
      t = 0;
    }
    if (!--pictures) stopGl();
  }

  bool hasCover() { return coverTex[coverNow] && coverStyle > 0 && coverAmount > 0; }

  /** Binds the old and the new cover to units 2 and 3 for this program. */
  void bindCovers(GLuint p) {
    GLuint now = coverTex[coverNow], old = coverTex[coverNow ^ 1];
    glActiveTexture(GL_TEXTURE0 + 2);
    glBindTexture(GL_TEXTURE_2D, old ? old : now);
    glActiveTexture(GL_TEXTURE0 + 3);
    glBindTexture(GL_TEXTURE_2D, now);
    glActiveTexture(GL_TEXTURE0);
    glUniform1i(glGetUniformLocation(p, "cover0"), 2);
    glUniform1i(glGetUniformLocation(p, "cover1"), 3);
  }

  /** Advances one layer's feedback loop by a frame: warp, then shapes. Returns the finished texture. */
  GLuint drawLayer(int layer, const float* P, const float* wave, int waveN) {
    Target& src = feed[layer][cur];
    Target& dst = feed[layer][cur ^ 1];

    // 1. warp the previous frame into the new one
    glBindFramebuffer(GL_FRAMEBUFFER, dst.fbo);
    glUseProgram(progWarp);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, src.tex);
    glUniform1i(glGetUniformLocation(progWarp, "prev"), 0);
    glUniform2f(glGetUniformLocation(progWarp, "res"), (float)W, (float)H);
    const char* names[] = {"time", "bass", "mid", "treb"};
    for (int i = 0; i < 4; i++) u1(progWarp, names[i], P[TIME + i]);
    const char* warpNames[] = {"zoom", "zoomBass", "rot", "swirl", "warp", "warpSpeed", "warpScale", "decay",
                               "dx", "dy", "cx", "cy", "kaleido", "blur", "hueShift"};
    for (int i = 0; i < 15; i++) u1(progWarp, warpNames[i], P[ZOOM + i]);
    u1(progWarp, "ripple", P[RIPPLE]);
    u1(progWarp, "rippleFreq", P[RIPPLE_FREQ]);
    u1(progWarp, "mirror", P[MIRROR]);
    fullscreen();

    // 2. shapes, added on top
    glEnable(GL_BLEND);
    if (layer == 0 && coverStyle == 1 && hasCover()) {
      glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
      glUseProgram(progMelt);
      bindCovers(progMelt);
      glUniform2f(glGetUniformLocation(progMelt, "res"), (float)W, (float)H);
      u1(progMelt, "time", P[TIME]);
      u1(progMelt, "bass", P[BASS]);
      u1(progMelt, "fade", coverFade);
      u1(progMelt, "amount", coverAmount * 0.22f);
      u1(progMelt, "exposure", P[EXPOSURE]);
      fullscreen();
    }
    glBlendFunc(GL_ONE, GL_ONE);
    if (P[RING] > 0 || P[DOTS] > 0 || P[LASERS] > 0) {
      glUseProgram(progShapes);
      glUniform2f(glGetUniformLocation(progShapes, "res"), (float)W, (float)H);
      for (int i = 0; i < 4; i++) u1(progShapes, names[i], P[TIME + i]);
      u1(progShapes, "vol", P[VOL]);
      u1(progShapes, "ringAmount", P[RING]);
      u1(progShapes, "dots", P[DOTS]);
      u1(progShapes, "dotSize", P[DOT_SIZE]);
      u1(progShapes, "cx", P[CX]);
      u1(progShapes, "cy", P[CY]);
      u1(progShapes, "lasers", P[LASERS]);
      u1(progShapes, "laserSpeed", P[LASER_SPEED]);
      glUniform3f(glGetUniformLocation(progShapes, "ringColor"), P[RING_R], P[RING_G], P[RING_B]);
      fullscreen();
    }
    if (P[WAVE_ALPHA] > 0 && waveN > 1) {
      static std::vector<float> verts; // kept for its memory
      buildRibbon(W, H, verts, P, wave, waveN);
      glUseProgram(progRibbon);
      glUniform3f(glGetUniformLocation(progRibbon, "color"), P[WAVE_R], P[WAVE_G], P[WAVE_B]);
      u1(progRibbon, "alpha", P[WAVE_ALPHA]);
      glBindBuffer(GL_ARRAY_BUFFER, ribbonVbo);
      glBufferData(GL_ARRAY_BUFFER, verts.size() * sizeof(float), verts.data(), GL_STREAM_DRAW);
      glEnableVertexAttribArray(0);
      glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, 0, nullptr);
      glDrawArrays(GL_TRIANGLE_STRIP, 0, (GLsizei)(verts.size() / 3));
    }
    glDisable(GL_BLEND);
    return dst.tex;
  }

  /** The newest frame at another size: filling it without stretching, so one way a little is cut off. */
  bool view(int w, int h, unsigned char* out, std::string& err) {
    useContext();
    if (!frameNo) return false;
    GLuint from = outImg.fbo;
    if (w != W || h != H) {
      View* v = nullptr;
      for (size_t i = 0; i < views.size();) {
        if (frameNo - views[i].used > 300) { // a size it no longer has
          freeTarget(views[i].t);
          views.erase(views.begin() + i);
        } else {
          i++;
        }
      }
      for (View& x : views) if (x.w == w && x.h == h) v = &x;
      if (!v) {
        View x{w, h, Target{}, frameNo};
        if (!makeTarget(x.t, w, h, false, err)) {
          freeTarget(x.t);
          return false;
        }
        views.push_back(x);
        v = &views.back();
      }
      v->used = frameNo;
      float k = std::max((float)w / W, (float)h / H);
      int sw = std::min(W, (int)std::ceil(w / k)), sh = std::min(H, (int)std::ceil(h / k));
      int x0 = (W - sw) / 2, y0 = (H - sh) / 2;
      glBindFramebuffer(GL_READ_FRAMEBUFFER, outImg.fbo);
      glBindFramebuffer(GL_DRAW_FRAMEBUFFER, v->t.fbo);
      glBlitFramebuffer(x0, y0, x0 + sw, y0 + sh, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_LINEAR);
      from = v->t.fbo;
    }
    glBindFramebuffer(GL_FRAMEBUFFER, from);
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glReadPixels(0, 0, w, h, GL_BGRA, GL_UNSIGNED_BYTE, out);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    return true;
  }

  /** P2 (with blend and amount) is the second layer's parameters, or null without one. */
  bool renderFrame(const float* P, const float* P2, int blend, float amount, const float* wave, int waveN,
                          unsigned char* out, size_t outLen, std::string& err) {
    useContext();
    if (P2 && !feed[1][0].tex && !makeLayer(1, err)) {
      freeLayer(1);
      return false;
    }
    if (!P2) freeLayer(1);
    glViewport(0, 0, W, H);
    glBindVertexArray(vao);
    glDisable(GL_BLEND);
    GLuint tex = drawLayer(0, P, wave, waveN);
    GLuint tex2 = P2 ? drawLayer(1, P2, wave, waveN) : 0;
    cur ^= 1;

    // 3. composite into 8 bits, then read back (this frame starts; the previous one is copied out)
    glBindFramebuffer(GL_FRAMEBUFFER, outImg.fbo);
    glUseProgram(progOut);
    glBindTexture(GL_TEXTURE_2D, tex);
    glUniform1i(glGetUniformLocation(progOut, "img"), 0);
    glUniform1i(glGetUniformLocation(progOut, "img2"), 1);
    glUniform1i(glGetUniformLocation(progOut, "blend"), blend);
    u1(progOut, "amount", P2 ? amount : 0.0f);
    if (P2) {
      glActiveTexture(GL_TEXTURE0 + 1);
      glBindTexture(GL_TEXTURE_2D, tex2);
      glActiveTexture(GL_TEXTURE0);
      u1(progOut, "exposure2", P2[EXPOSURE]);
      u1(progOut, "vignette2", P2[VIGNETTE]);
      u1(progOut, "flash2", P2[FLASH]);
      u1(progOut, "invert2", P2[INVERT]);
      glUniform3f(glGetUniformLocation(progOut, "flashColor2"), P2[FLASH_R], P2[FLASH_G], P2[FLASH_B]);
    }
    bool cover = hasCover();
    bindCovers(progOut);
    glUniform1i(glGetUniformLocation(progOut, "coverStyle"), cover ? coverStyle : 0);
    u1(progOut, "coverAmount", coverAmount);
    u1(progOut, "coverFade", coverFade);
    u1(progOut, "paletteAmount", paletteAmount);
    glUniform3fv(glGetUniformLocation(progOut, "palette"), 5, palette);
    u1(progOut, "time", P[TIME]);
    u1(progOut, "bass", P[BASS]);
    u1(progOut, "mid", P[MID]);
    glUniform2f(glGetUniformLocation(progOut, "res"), (float)W, (float)H);
    u1(progOut, "exposure", P[EXPOSURE]);
    u1(progOut, "vignette", P[VIGNETTE]);
    u1(progOut, "flash", P[FLASH]);
    u1(progOut, "invert", P[INVERT]);
    glUniform3f(glGetUniformLocation(progOut, "flashColor"), P[FLASH_R], P[FLASH_G], P[FLASH_B]);
    fullscreen();

    frameNo++;
    if (!out) { // only wanted at other sizes
      reading = false;
      glBindFramebuffer(GL_FRAMEBUFFER, 0);
      glFlush();
      return true;
    }
    int now = (int)(frameNo & 1);
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, pbo[now]);
    glReadPixels(0, 0, W, H, GL_BGRA, GL_UNSIGNED_BYTE, nullptr);
    bool got = false;
    if (reading) {
      glBindBuffer(GL_PIXEL_PACK_BUFFER, pbo[now ^ 1]);
      void* p = glMapBufferRange(GL_PIXEL_PACK_BUFFER, 0, (GLsizeiptr)W * H * 4, GL_MAP_READ_BIT);
      if (p) {
        memcpy(out, p, std::min(outLen, (size_t)W * H * 4));
        glUnmapBuffer(GL_PIXEL_PACK_BUFFER);
        got = true;
      }
    }
    reading = true;
    glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    return got;
  }
};

// ---------- Node-API ----------

#define CHECK(call) if ((call) != napi_ok) { napi_throw_error(env, nullptr, "glviz: bad arguments"); return nullptr; }

static napi_value boolean(napi_env env, bool b) {
  napi_value v;
  napi_get_boolean(env, b, &v);
  return v;
}

/** The arguments, and the picture the method belongs to (none once it is destroyed). */
static Picture* self(napi_env env, napi_callback_info info, size_t& argc, napi_value* argv) {
  void* data = nullptr;
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, &data) != napi_ok) return nullptr;
  Picture* p = (Picture*)data;
  return p && p->ready ? p : nullptr;
}

static bool size(napi_env env, size_t argc, napi_value* argv, int& w, int& h) {
  if (argc < 2) return false;
  if (napi_get_value_int32(env, argv[0], &w) != napi_ok || napi_get_value_int32(env, argv[1], &h) != napi_ok) return false;
  w = std::max(16, std::min(w, 4096));
  h = std::max(16, std::min(h, 4096));
  return true;
}

static napi_value Resize(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  int w, h;
  Picture* p = self(env, info, argc, argv);
  if (!p || !size(env, argc, argv, w, h)) return boolean(env, false);
  if (w == p->W && h == p->H) return boolean(env, true);
  useContext();
  p->W = w;
  p->H = h;
  std::string err;
  if (!p->makeTargets(err)) { napi_throw_error(env, nullptr, ("glviz: " + err).c_str()); return nullptr; }
  return boolean(env, true);
}

/**
 * render(out: Buffer (w*h*4 BGRA) or null, params: Float32Array, wave: Float32Array (L,R pairs)
 *        [, params2: Float32Array, blend: int, amount: 0..1]) -> got a frame (without `out`: drew one, for view())
 */
static napi_value Render(napi_env env, napi_callback_info info) {
  size_t argc = 6;
  napi_value argv[6];
  Picture* pic = self(env, info, argc, argv);
  if (!pic) return boolean(env, false);
  if (argc < 3) { napi_throw_error(env, nullptr, "glviz.render(out, params, wave)"); return nullptr; }
  void* out = nullptr;
  size_t outLen = 0;
  napi_valuetype kind;
  CHECK(napi_typeof(env, argv[0], &kind));
  if (kind != napi_null) CHECK(napi_get_buffer_info(env, argv[0], &out, &outLen));
  napi_typedarray_type type;
  size_t len, offset;
  void* data;
  napi_value ab;
  CHECK(napi_get_typedarray_info(env, argv[1], &type, &len, &data, &ab, &offset));
  if (type != napi_float32_array || len < P_COUNT) { napi_throw_error(env, nullptr, "glviz: params too short"); return nullptr; }
  const float* P = (const float*)data;
  CHECK(napi_get_typedarray_info(env, argv[2], &type, &len, &data, &ab, &offset));
  if (type != napi_float32_array) { napi_throw_error(env, nullptr, "glviz: wave must be a Float32Array"); return nullptr; }
  if (out && outLen < (size_t)pic->W * pic->H * 4) { napi_throw_error(env, nullptr, "glviz: output buffer too small"); return nullptr; }
  const float* wave = (const float*)data;
  int waveN = (int)(len / 2);
  const float* P2 = nullptr;
  int32_t blend = 0;
  double amount = 0;
  if (argc >= 6) {
    CHECK(napi_get_typedarray_info(env, argv[3], &type, &len, &data, &ab, &offset));
    if (type != napi_float32_array || len < P_COUNT) { napi_throw_error(env, nullptr, "glviz: params of layer 2 too short"); return nullptr; }
    P2 = (const float*)data;
    CHECK(napi_get_value_int32(env, argv[4], &blend));
    CHECK(napi_get_value_double(env, argv[5], &amount));
  }
  std::string err;
  bool got = pic->renderFrame(P, P2, blend, (float)amount, wave, waveN, (unsigned char*)out, outLen, err);
  if (!err.empty()) { napi_throw_error(env, nullptr, ("glviz: " + err).c_str()); return nullptr; }
  return boolean(env, got);
}

/** view(out: Buffer (w*h*4 BGRA), w, h): the newest frame at this size -> got it */
static napi_value ViewAt(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  Picture* pic = self(env, info, argc, argv);
  if (!pic) return boolean(env, false);
  void* out;
  size_t outLen;
  int32_t w = 0, h = 0;
  if (argc < 3) { napi_throw_error(env, nullptr, "glviz.view(out, w, h)"); return nullptr; }
  CHECK(napi_get_buffer_info(env, argv[0], &out, &outLen));
  CHECK(napi_get_value_int32(env, argv[1], &w));
  CHECK(napi_get_value_int32(env, argv[2], &h));
  if (w < 1 || h < 1 || w > 8192 || h > 8192 || outLen < (size_t)w * h * 4) {
    napi_throw_error(env, nullptr, "glviz: bad view size");
    return nullptr;
  }
  std::string err;
  bool got = pic->view(w, h, (unsigned char*)out, err);
  if (!err.empty()) { napi_throw_error(env, nullptr, ("glviz: " + err).c_str()); return nullptr; }
  return boolean(env, got);
}

/** setCover(bgra: Buffer (top row first), w, h): a new cover; coverLook's fade says how far it has come in. */
static napi_value SetCover(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  Picture* pic = self(env, info, argc, argv);
  if (!pic) return boolean(env, false);
  if (argc < 3) { napi_throw_error(env, nullptr, "glviz.setCover(bgra, w, h)"); return nullptr; }
  void* data;
  size_t len;
  int32_t w = 0, h = 0;
  CHECK(napi_get_buffer_info(env, argv[0], &data, &len));
  CHECK(napi_get_value_int32(env, argv[1], &w));
  CHECK(napi_get_value_int32(env, argv[2], &h));
  if (w < 1 || h < 1 || w > 2048 || h > 2048 || len < (size_t)w * h * 4) {
    napi_throw_error(env, nullptr, "glviz: bad cover size");
    return nullptr;
  }
  useContext();
  pic->coverNow ^= 1;
  GLuint& t = pic->coverTex[pic->coverNow];
  if (!t) glGenTextures(1, &t);
  glBindTexture(GL_TEXTURE_2D, t);
  glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_BGRA, GL_UNSIGNED_BYTE, data);
  glGenerateMipmap(GL_TEXTURE_2D);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_MIRRORED_REPEAT);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_MIRRORED_REPEAT);
  return boolean(env, true);
}

/** coverLook(style: int (0 = off), amount: 0..1, fade: 0 the previous cover .. 1 the new one), for the next frames. */
static napi_value CoverLook(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  Picture* pic = self(env, info, argc, argv);
  if (!pic) return boolean(env, false);
  if (argc < 3) { napi_throw_error(env, nullptr, "glviz.coverLook(style, amount, fade)"); return nullptr; }
  int32_t style;
  double amount, fade;
  CHECK(napi_get_value_int32(env, argv[0], &style));
  CHECK(napi_get_value_double(env, argv[1], &amount));
  CHECK(napi_get_value_double(env, argv[2], &fade));
  pic->coverStyle = style;
  pic->coverAmount = (float)amount;
  pic->coverFade = (float)fade;
  return boolean(env, true);
}

/** colors(palette: Float32Array of 5 RGB colors, amount: 0..1): the picture in these colors, from the next frame on. */
static napi_value Colors(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  Picture* pic = self(env, info, argc, argv);
  if (!pic) return boolean(env, false);
  napi_typedarray_type type;
  size_t n = 0;
  void* data = nullptr;
  double amount;
  if (argc < 2 || napi_get_typedarray_info(env, argv[0], &type, &n, &data, nullptr, nullptr) != napi_ok ||
      type != napi_float32_array || n != 15) {
    napi_throw_error(env, nullptr, "glviz.colors(palette, amount)");
    return nullptr;
  }
  CHECK(napi_get_value_double(env, argv[1], &amount));
  memcpy(pic->palette, data, sizeof pic->palette);
  pic->paletteAmount = (float)amount;
  return boolean(env, true);
}

static napi_value Info(napi_env env, napi_callback_info) {
  napi_value v;
  napi_create_string_utf8(env, glInfo.c_str(), glInfo.size(), &v);
  return v;
}

static napi_value Destroy(napi_env env, napi_callback_info info) {
  size_t argc = 0;
  Picture* p = self(env, info, argc, nullptr);
  if (p) p->stop();
  return boolean(env, true);
}

/** create(w, h) -> a picture */
static napi_value Create(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  int w, h;
  CHECK(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  if (!size(env, argc, argv, w, h)) { napi_throw_error(env, nullptr, "glviz.create(width, height)"); return nullptr; }
  Picture* p = new Picture();
  std::string err;
  if (!p->start(w, h, err)) {
    delete p;
    napi_throw_error(env, nullptr, ("glviz: " + err).c_str());
    return nullptr;
  }
  // The methods point at it, so once destroyed it stays as an empty shell (there are only a few).
  napi_property_descriptor props[] = {
      {"resize", nullptr, Resize, nullptr, nullptr, nullptr, napi_default, p},
      {"render", nullptr, Render, nullptr, nullptr, nullptr, napi_default, p},
      {"view", nullptr, ViewAt, nullptr, nullptr, nullptr, napi_default, p},
      {"setCover", nullptr, SetCover, nullptr, nullptr, nullptr, napi_default, p},
      {"coverLook", nullptr, CoverLook, nullptr, nullptr, nullptr, napi_default, p},
      {"colors", nullptr, Colors, nullptr, nullptr, nullptr, napi_default, p},
      {"destroy", nullptr, Destroy, nullptr, nullptr, nullptr, napi_default, p},
  };
  napi_value v;
  CHECK(napi_create_object(env, &v));
  CHECK(napi_define_properties(env, v, sizeof props / sizeof props[0], props));
  return v;
}

static napi_value ModuleInit(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"create", nullptr, Create, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"info", nullptr, Info, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof props / sizeof props[0], props);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, ModuleInit)
