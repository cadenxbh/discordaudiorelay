# Discord Audio Relay

Relays one audio input (a VoiceMeeter bus, a virtual cable, any sound source) into a Discord voice
channel as 48 kHz stereo Opus, with meters, visuals, screenshare and synced lyrics.

Runs on Windows (x64), Linux (x64) and macOS (Apple Silicon and Intel).

> **Use a spare account, not your own.** This logs in as a normal user account, not a bot. Discord's
> rules don't allow automating user accounts, and it can ban an account for it. Only use an account you
> can afford to lose. This project is not connected with Discord.

## Download

1. Get the file for your system from the Releases page and unpack it anywhere.
2. Install ffmpeg. It is not included.
   - Windows: `winget install ffmpeg`
   - Debian / Ubuntu: `sudo apt install ffmpeg libxcb-cursor0 libsecret-tools`
   - macOS: `brew install ffmpeg` (with [Homebrew](https://brew.sh)). On an Intel Mac that can take very
     long; a ready-made one is at [evermeet.cx](https://evermeet.cx/ffmpeg/): put it in `/usr/local/bin`.
3. Start it:
   - **Windows:** `Discord Audio Relay.exe`. The program isn't signed, so Windows may warn about it the
     first time: choose "More info", then "Run anyway".
   - **Linux** (Ubuntu 24.04, Debian 13 or as new): `./discord-audio-relay`
   - **macOS** (13 or newer): `Discord Audio Relay.app`. It isn't signed by an Apple developer account, so
     macOS blocks it the first time. Open System Settings, Privacy & Security, scroll down and choose
     "Open Anyway".

To have it open when you sign in to the computer, turn on File > Launch on startup. If you move the folder
later, open the app once from its new place.

Only run it if you got it from this project's own Releases page.

The app asks GitHub for a newer version when it starts and every 6 hours, and shows a line at the top with
a Download button when there is one. To update, close the app and replace its folder with the new one; your
login and settings stay. You can turn the check off in the File menu.

## Run from source

You need [Node.js](https://nodejs.org) and ffmpeg. A C++ compiler is only needed for the Light Show
and for streaming the visuals.

| | ffmpeg | Compiler (for `build:native`) |
|---|---|---|
| Windows | `winget install ffmpeg` | Visual Studio Build Tools, "Desktop development with C++", and Python 3 |
| Debian / Ubuntu | `sudo apt install ffmpeg` | `sudo apt install build-essential python3 libegl-dev libopengl-dev` |
| macOS | `brew install ffmpeg` | `xcode-select --install` |

On Debian / Ubuntu also: `sudo apt install libxcb-cursor0 libsecret-tools`

Then, in this folder, on each computer (don't copy `node_modules` from another system):

```
npm ci
npm run build:native
npm start
```

If ffmpeg is not on the PATH, set `FFMPEG_PATH` to the program file.

## Choosing the sound to relay

- **Windows:** a VoiceMeeter output bus, e.g. "Voicemeeter Out B3".
- **Linux:** "Monitor of ..." entries carry what that output is playing. To relay only some apps, make a
  virtual output and send them to it (in pavucontrol, for example):
  `pactl load-module module-null-sink sink_name=relay sink_properties=device.description=Relay`
- **macOS:** the system can't record its own output. Install a virtual device such as
  [BlackHole](https://github.com/ExistentialAudio/BlackHole), play into it, and pick it here. macOS asks
  for microphone access the first time; that covers every audio input.

## What differs between systems

| | Windows | Linux | macOS |
|---|---|---|---|
| Now Playing | Any app in the media flyout | Any app with MPRIS (needs systemd) | Spotify and Music only |
| Video encoder | NVENC, Quick Sync, AMF | NVENC, VAAPI | VideoToolbox |
| GPU use in the status bar | Yes | Intel and AMD | No |
| Capture buffer setting | Yes | Yes | No effect |
| Login is encrypted with | Windows DPAPI | Desktop keyring | Login keychain |
| Settings are in | `%APPDATA%\DiscordAudioRelay` | `~/.config/DiscordAudioRelay` | `~/Library/Application Support/DiscordAudioRelay` |

All of them fall back to x264 on the CPU when no GPU encoder works.

On Linux without a keyring (or without `secret-tool`), the encryption key is kept in a file that only
your user can read, next to the settings. Anyone who can read your files could then read the login.

## Problems

`latest.log` has the current run, `previous.log` the one before. A downloaded copy keeps them with its
settings (see the table above); when run from source they are in this folder. Logins and keys are left out.

If a downloaded copy does not work, check that ffmpeg is installed, then look in
`latest.log`.

## Making a release

`npm run package` makes the download for the system you are on, in `release/`, and `npm run smoke` starts
it and checks that it works. GitHub does both for every system when a version tag is pushed, and puts the
files in a draft release:

```
npm version patch
git push --follow-tags
```

The app only tells people about a release once you publish the draft, and only while the repository is public.

To only test the builds, run the "Build" workflow by hand from the Actions tab.

## Licence

ISC, see [LICENSE](LICENSE). The downloads also contain Qt (LGPL version 3), Node.js, NodeGui and a few
JavaScript packages; their licences are in the `licenses` folder inside.

Sounds are by [Kenney](https://kenney.nl) (CC0). Icons are Google's Material icons (Apache License 2.0). See
[assets/CREDITS.md](assets/CREDITS.md).
