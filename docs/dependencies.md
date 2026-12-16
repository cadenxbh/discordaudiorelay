# Dependencies

What Discord Audio Relay needs on your computer that is not part of it.

The app checks these when it starts. If a required one is missing, a yellow line at the top says so, with the
command that installs it, and goes away by itself once it is installed. **Help > Dependencies** lists them all with
their state.

- [Windows](#windows)
- [Linux](#linux)
- [macOS](#macos)
- [Running from source](#running-from-source)
- [If something is not found](#if-something-is-not-found)

## Windows

Windows 10 or 11, x64.

| | Needed for | Install |
|---|---|---|
| **ffmpeg** (required) | Capturing and encoding the sound, and the video of the screenshare and camera | `winget install ffmpeg` |
| VoiceMeeter or VB-CABLE | Relaying what the computer plays. Not needed for a microphone or another input | `winget install VB-Audio.Voicemeeter.Banana`, or from [vb-audio.com](https://vb-audio.com) |
| Chrome, Edge, Brave or Chromium | "Log in with your browser" | Edge comes with Windows |

VoiceMeeter needs a restart of the computer after it is installed.

## Linux

x64, Ubuntu 24.04, Debian 13 or as new. The commands are for Debian and Ubuntu; other distributions have the same
programs under similar names.

| | Needed for | Install |
|---|---|---|
| **ffmpeg** (required) | Capturing and encoding the sound, and the video of the screenshare and camera | `sudo apt install ffmpeg` |
| **libxcb-cursor0** (required) | Opening the window on X11 | `sudo apt install libxcb-cursor0` |
| PulseAudio, or PipeWire with its PulseAudio service | Audio input. Desktop systems have one of them | `sudo apt install pipewire-pulse` |
| secret-tool | Keeping the key of your saved login in the desktop keyring. Without it, the key is in a file only your user can read | `sudo apt install libsecret-tools` |
| busctl | Now Playing and lyrics | Part of systemd |
| xdg-open | Opening pages in your browser | `sudo apt install xdg-utils` |
| Chrome, Edge, Brave or Chromium | "Log in with your browser" | From your distribution or the browser's website |

Everything at once:

```
sudo apt install ffmpeg libxcb-cursor0 libsecret-tools xdg-utils
```

Without libxcb-cursor0 the app can close before its window opens. It then says so in the terminal, or in a
message box if it was not started from one.

## macOS

macOS 13 or newer, Apple Silicon or Intel. The commands use [Homebrew](https://brew.sh).

| | Needed for | Install |
|---|---|---|
| **ffmpeg** (required) | Capturing and encoding the sound, and the video of the screenshare and camera | `brew install ffmpeg` |
| BlackHole | Relaying what the Mac plays. Not needed for a microphone or another input | `brew install blackhole-2ch` |
| Chrome, Edge, Brave or Chromium | "Log in with your browser" | From the browser's website |

On an Intel Mac, Homebrew can take very long to install ffmpeg. A ready-made one is at
[evermeet.cx](https://evermeet.cx/ffmpeg/): put it in `/usr/local/bin`.

## Running from source

Also needed, besides the programs above:

| | Needed for | Windows | Debian / Ubuntu | macOS |
|---|---|---|---|---|
| **Node.js** (required) | Installing the packages and compiling the app | [nodejs.org](https://nodejs.org) | [nodejs.org](https://nodejs.org) | [nodejs.org](https://nodejs.org) |
| C++ compiler and Python 3 | The Light Show, also on the screenshare and camera (`npm run build:native`) | Visual Studio Build Tools with "Desktop development with C++", and Python 3 | `sudo apt install build-essential python3 libegl-dev libopengl-dev` | `xcode-select --install` |

`npm ci` installs the rest:

| Package | Used for |
|---|---|
| [@discordjs/voice](https://www.npmjs.com/package/@discordjs/voice) | The voice connection |
| [@snazzah/davey](https://www.npmjs.com/package/@snazzah/davey) | Discord's end-to-end encryption (DAVE) |
| [@nodegui/nodegui](https://www.npmjs.com/package/@nodegui/nodegui) | The window (Qt) |
| [typescript](https://www.npmjs.com/package/typescript), [@types/node](https://www.npmjs.com/package/@types/node) | Compiling |
| [rcedit](https://www.npmjs.com/package/rcedit) | The icon of the packaged Windows program |

The downloads have all of this built in.

## If something is not found

- **ffmpeg is installed, but the app does not find it:** it must be on the PATH. Or set the environment variable
  `FFMPEG_PATH` to the program file and start the app again.
- **"Built without ...":** some small ffmpeg builds leave parts out. The app needs the Opus encoder (`libopus`) and
  the system's audio input: `dshow` on Windows, `pulse` on Linux, `avfoundation` on macOS. The builds above have them.
- **The Light Show can't be turned on:** it needs a graphics card with OpenGL 3.3. Run from source, it also has to be
  compiled first (`npm run build:native`).
