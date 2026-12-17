# Dependencies

What Discord Audio Relay needs on your computer that is not part of it.

The first time the app starts, a window lists them all, and whether each is installed and working. **Help > Dependencies**
opens the same list later.

- **Install** gets a missing one with the command shown below. **Install all** does that for every missing one.
- **Reinstall updated version** appears when it is there but lacks something the app needs, such as an ffmpeg without the
  Opus encoder.
- **Copy** copies the command, to run it yourself. That is the only button where the app can't install it.

Windows uses winget for this (part of Windows 11, and of Windows 10 as "App Installer" from the Microsoft Store), macOS
[Homebrew](https://brew.sh), and Debian and Ubuntu apt, which asks for your password. Without them, use the commands below
or the programs' own websites. Nothing is installed until you press a button.

If a required one is missing later, a yellow line at the top says so, and goes away by itself once it is installed.

- [Windows](#windows)
- [Linux](#linux)
- [macOS](#macos)
- [Updating the app](#updating-the-app)
- [Running from source](#running-from-source)
- [Working on the app](#working-on-the-app)
- [If something is not found](#if-something-is-not-found)

## Windows

Windows 10 or 11, x64.

| | Needed for | Install |
|---|---|---|
| **ffmpeg** (required) | Capturing and encoding the sound, and the video of the screenshare and camera | `winget install ffmpeg` |
| Chrome, Edge, Brave or Chromium | "Log in with your browser" | Edge comes with Windows. Or `winget install Google.Chrome` |

VoiceMeeter or a virtual cable is not needed: the app captures outputs and single apps itself. If you have one, its
buses are listed like any other input. ASIO devices need the driver that came with them.

## Linux

x64, Ubuntu 24.04, Debian 13 or as new. The commands are for Debian and Ubuntu; other distributions have the same
programs under similar names.

| | Needed for | Install |
|---|---|---|
| **ffmpeg** (required) | Capturing and encoding the sound, and the video of the screenshare and camera | `sudo apt install ffmpeg` |
| **libxcb-cursor0** (required) | Opening the window on X11 | `sudo apt install libxcb-cursor0` |
| PulseAudio, or PipeWire with its PulseAudio service | Audio input. Desktop systems have one of them | `sudo apt install pipewire-pulse` |
| pactl, parec and pacat | Capturing the sound of one app, and the mixer's monitor | `sudo apt install pulseaudio-utils` |
| secret-tool | Keeping the key of your saved login in the desktop keyring. Without it, the key is in a file only your user can read | `sudo apt install libsecret-tools` |
| busctl | Now Playing and lyrics | Part of systemd: `sudo apt install systemd` |
| xdg-open | Opening pages in your browser, such as a download | `sudo apt install xdg-utils` |
| xrandr, xprop and xwininfo | Screens and windows as a source of the screenshare or camera (X11 only) | `sudo apt install x11-xserver-utils x11-utils` |
| Chrome, Edge, Brave or Chromium | "Log in with your browser" | `sudo apt install chromium`, or `sudo snap install chromium` on Ubuntu |

Everything at once:

```
sudo apt install ffmpeg libxcb-cursor0 libsecret-tools pulseaudio-utils xdg-utils x11-xserver-utils x11-utils
```

Without libxcb-cursor0 the app can close before its window opens. It then says so in the terminal, or in a
message box if it was not started from one.

## macOS

macOS 13 or newer, Apple Silicon or Intel. The commands use [Homebrew](https://brew.sh).

| | Needed for | Install |
|---|---|---|
| **ffmpeg** (required) | Capturing and encoding the sound, and the video of the screenshare and camera | `brew install ffmpeg` |
| BlackHole | Relaying what the Mac plays on macOS before 14.4. Newer ones can capture outputs and apps without it | `brew install blackhole-2ch` |
| Chrome, Edge, Brave or Chromium | "Log in with your browser" | `brew install --cask google-chrome` |

On an Intel Mac, Homebrew can take very long to install ffmpeg. A ready-made one is at
[evermeet.cx](https://evermeet.cx/ffmpeg/): put it in `/usr/local/bin`.

## Updating the app

A downloaded copy can update itself. That needs nothing more: it uses what comes with the system (tar and PowerShell on
Windows, tar on Linux, ditto on macOS). It does need to be allowed to write to its own folder and the one around it;
otherwise it offers the download.

## Running from source

Also needed, besides the programs above. The list in the app has these too when it runs from source, and whether the
compiled parts are older than their source:

| | Needed for | Windows | Debian / Ubuntu | macOS |
|---|---|---|---|---|
| **Node.js** (required) | Installing the packages and compiling the app | [nodejs.org](https://nodejs.org) | [nodejs.org](https://nodejs.org) | [nodejs.org](https://nodejs.org) |
| C++ compiler and Python 3 | Compiling the two parts below | `winget install Microsoft.VisualStudio.2022.BuildTools`, with "Desktop development with C++" (several GB), and `winget install Python.Python.3.13` | `sudo apt install build-essential python3 libegl-dev libopengl-dev` | `xcode-select --install` |

`npm run build:native` then compiles these:

| | Needed for |
|---|---|
| Light Show renderer | The Light Show, also on the screenshare and camera |
| Audio helper (Windows and macOS) | Capturing outputs, apps and ASIO devices |

Run it again after getting a newer version of the source. The app says when they are out of date.

`npm ci` installs the rest:

| Package | Used for |
|---|---|
| [@discordjs/voice](https://www.npmjs.com/package/@discordjs/voice) | The voice connection |
| [@snazzah/davey](https://www.npmjs.com/package/@snazzah/davey) | Discord's end-to-end encryption (DAVE) |
| [@nodegui/nodegui](https://www.npmjs.com/package/@nodegui/nodegui) | The window (Qt) |
| [typescript](https://www.npmjs.com/package/typescript), [@types/node](https://www.npmjs.com/package/@types/node) | Compiling |
| [rcedit](https://www.npmjs.com/package/rcedit) | The icon of the packaged Windows program |

The downloads have all of this built in.

## Working on the app

| | Needed for |
|---|---|
| ffmpeg, and the song named in [maintaining-docs.md](maintaining-docs.md#make-the-pictures-again) | Making the pictures of the guide and the README again (`scripts/guide-pictures.js`) |
| A screen, or `xvfb` on a Linux server | Testing a packaged copy (`npm run smoke`, `npm run test:update`) |

`npm run check:docs` needs only Node.js.

On Windows, `npm ci` also corrects a mistake in qode, the program that runs the app: it crashed at the start in
folders whose path had an unlucky length. See `scripts/fix-qode.js`, which says so if a newer qode needs a look.

## If something is not found

- **ffmpeg is installed, but the app does not find it:** it must be on the PATH. Or set the environment variable
  `FFMPEG_PATH` to the program file and start the app again.
- **"Built without ...":** some small ffmpeg builds leave parts out. The app needs the Opus encoder (`libopus`) and
  the system's audio input: `dshow` on Windows, `pulse` on Linux, `avfoundation` on macOS. The builds above have them. To replace the one you have:
  `winget install ffmpeg --force`, `sudo apt install --reinstall ffmpeg` or `brew reinstall ffmpeg`.
- **Only inputs are listed, no outputs or apps:** run from source, the capture program has to be compiled first
  (`npm run build:native`). On macOS it needs 14.4 or newer.
- **The Light Show can't be turned on:** it needs a graphics card with OpenGL 3.3. Run from source, it also has to be
  compiled first (`npm run build:native`).
