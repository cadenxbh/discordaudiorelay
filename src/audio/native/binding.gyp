{
  "targets": [
    {
      "target_name": "audiotap",
      "type": "executable",
      "win_delay_load_hook": "false",
      "conditions": [
        ["OS=='win'", {
          "sources": ["src/tap_win.cc"],
          "libraries": ["ole32.lib", "oleaut32.lib", "mmdevapi.lib", "avrt.lib", "advapi32.lib", "user32.lib", "version.lib"],
          "defines": ["WIN32_LEAN_AND_MEAN", "NOMINMAX", "UNICODE", "_UNICODE"],
          "msvs_settings": {
            "VCCLCompilerTool": { "AdditionalOptions": ["/std:c++17", "/O2", "/EHsc"], "ExceptionHandling": 1 },
            "VCLinkerTool": { "SubSystem": 1 }
          }
        }],
        ["OS=='mac'", {
          "sources": ["src/tap_mac.mm"],
          "libraries": ["-framework CoreAudio", "-framework AudioToolbox", "-framework AppKit", "-framework Foundation"],
          "xcode_settings": {
            "CLANG_CXX_LANGUAGE_STANDARD": "c++17",
            "CLANG_ENABLE_OBJC_ARC": "YES",
            "GCC_OPTIMIZATION_LEVEL": "2",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }],
        ["OS=='linux'", { "type": "none" }]
      ]
    }
  ]
}
