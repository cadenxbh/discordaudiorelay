{
  "targets": [
    {
      "target_name": "glviz",
      "sources": ["src/glviz.cc"],
      "defines": ["NAPI_VERSION=8"],
      "conditions": [
        ["OS=='win'", {
          "libraries": ["opengl32.lib", "user32.lib", "gdi32.lib", "winmm.lib"],
          "defines": ["WIN32_LEAN_AND_MEAN", "NOMINMAX"],
          "msvs_settings": {
            "VCCLCompilerTool": { "AdditionalOptions": ["/std:c++17", "/O2"] }
          }
        }],
        ["OS=='mac'", {
          "libraries": ["-framework OpenGL"],
          "xcode_settings": {
            "CLANG_CXX_LANGUAGE_STANDARD": "c++17",
            "GCC_OPTIMIZATION_LEVEL": "2",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }],
        ["OS=='linux'", {
          "libraries": ["-lEGL", "-lOpenGL"],
          "cflags_cc": ["-std=c++17", "-O2"]
        }]
      ]
    }
  ]
}
