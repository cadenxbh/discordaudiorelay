# Discord Audio Relay

Relays one audio input (a VoiceMeeter bus, a virtual cable, any sound source) into a Discord voice
channel as 48 kHz stereo Opus, with meters, visuals, screenshare, camera and synced lyrics.

Runs on Windows (x64), Linux (x64) and macOS (Apple Silicon and Intel).

> **Use a spare account, not your own.** This logs in as a normal user account, not a bot. Discord's
> rules don't allow automating user accounts, and it can ban an account for it. Only use an account you
> can afford to lose. This project is not connected with Discord.

## Features

![The Light Show playing on a screenshare](docs/light-show.webp)

### Dark and light mode

Follows your system's theme, or pick one.

| Dark | Light |
|---|---|
| ![The main window in dark mode](docs/dark.png) | ![The main window in light mode](docs/light.png) |

### Light Show

41 animated effects that react to the music, from calm ones (Nebula, Aurora, Lava Lamp) to rave ones (Laser
Show, Strobe, Acid Tunnel). They can run behind the panels, on your screenshare or camera, or all of them, and can switch by
themselves on a timer or on big beats, without repeating one until all were shown. Some effects flash; flashing on beats can be
turned down or off.

- **Two layers:** put a second effect over the first, with seven ways to blend them. The two can switch together,
  in turns, one a little after the other, each on its own timer, or only one of them
- **BPM sync:** beats, movement and effect switches can follow the tempo of the music
- **Cover art:** the current song's cover as a texture, melted into the effect or as liquid, a swirl, a tunnel or a
  kaleidoscope. Every effect can also take its colors from the cover
- **Its own window:** pop the show out, for example to a second screen or projector, full screen if you like. It is
  drawn once, however many places show it

![The Light Show behind the panels](docs/light-show-panels.png)

### Visualizers and meters

Show the ones you want, drag them into any layout, and expand one to fill the window.

- **Peak meter:** left and right level, with clipping and limiter gain reduction
- **RMS meter:** average level, left and right
- **Loudness (LUFS):** momentary, short-term and integrated
- **Spectrum analyzer:** level by frequency, optionally colored by band (sub, bass, low mid, mid, high mid,
  presence, air)
- **Spectrogram:** frequencies over time as a scrolling heatmap
- **Waterfall:** the spectrum as 3D ridges moving back in time, in the scope color or as a heatmap
- **Chromagram:** how strong each of the 12 notes is, with the song's key
- **Waveform history:** the last seconds of the left and right channels
- **Oscilloscope (over time):** the live waveform
- **Oscilloscope (X-Y):** left against right
- **Circular waveform:** the live waveform bent into a ring
- **Goniometer:** stereo width, with a correlation meter
- **VU meter:** a needle for each channel or one for both, with a modern or a classic cream face
- **BPM:** the tempo, and a box that flashes on every beat

![The spectrum analyzer expanded](docs/spectrum.png)

### Health panel

Live numbers for the connection, with graphs of the send rate, ping and jitter:

- **Connection:** state, gateway and UDP ping, reconnects, uptime
- **Security:** encryption, end-to-end encryption (DAVE) and the call's privacy code
- **Audio:** send rate, packets per second, encode latency, input jitter and gaps, frames not sent, channel
  bitrate, leveller gain, encoder restarts
- **Screenshare and camera:** resolution and frame rate, encoder, video rate and target, estimated bandwidth, video
  loss, frames held, and the screenshare's viewers
- **App:** app lag, CPU and GPU use

### Screenshare

Streams the Light Show or a camera (including virtual ones such as OBS) into the call, encoded on the graphics
card where possible.

- 480p to 1440p at 15, 30 or 60 fps, within what your account and the server allow
- A bitrate that adapts to your connection
- The current song in any corner, with your own margins: cover, title, artist and progress
- Synced lyrics that scroll and light up with the song, with background vocals in smaller text. Size, width,
  position, number of lines and animation can be changed
- A large flashing lights warning on the stream's preview image, so people see it before they start watching
  (on by default)
- The song and lyrics can be shown only over the visuals, so a camera stays clear
- Smooth transitions between sources, and it can start by itself when you join a call

![A screenshare with synced lyrics and the current song](docs/stream-lyrics.jpg)

### Camera

Turns on the account's camera in the call, with the same sources as the screenshare: the Light Show or a real or
virtual camera, with the song card and lyrics over it. Up to 720p at 30 fps. Both can be on at once, showing the same
thing or something different; the Light Show is still drawn only once. People see a camera without choosing to watch
it, so turn "Flashing on beats" down if that could be a problem for someone.

Tick "Use the screenshare's settings for the camera too" (Preferences > Video > Camera) to set up one source, one set of
overlays and one quality for both. The Video menu switches both on and off and picks what they show.

### Follow

Pick someone in the Follow menu (or right-click them) and the relay goes where they go: it joins their voice channel,
switches when they switch, and leaves when they leave, if you want. The menu lists the account's friends,
with their picture, name and user ID. Preferences > Calls > Follow also lists
people in calls, can be searched by name, and takes anyone's user ID.
The camera stays on when the relay moves. It does not go into a server's AFK channel, and when a channel is
full or closed to the relay it disconnects and says so in a line at the top. Both can be changed in
Preferences > Calls > Follow: follow into AFK channels too, or stay in the current call instead of disconnecting.

### Now Playing

Shows what is playing on your computer, with its cover, progress and playback controls, and the synced lyrics
above it.

- **Whitelist:** tick the apps that may be shown, and everything else stays hidden. It covers the panel, the
  screenshare, the camera, the lyrics, the cover art in the Light Show and your Discord status
- Can show the song as your Discord status ("Listening to ...")

### Audio

- Up to 510 kbps stereo Opus, with gain, mono and fades on mute
- Loudness leveller, limiter and silence gate

### Settings

- **Preferences** (File > Preferences, or Ctrl+comma) has nearly all settings, by category and with a search box. Changes
  there count once you press Apply; Cancel drops them. The menus keep what you switch often, and those work at once
- **Light Show preview** in Preferences: what is playing now, next to any effect you pick, with your settings before you
  apply them. Auto-switch doesn't change the one you picked
- **Screenshare and camera previews** in Preferences: what people see, or will see once you press Apply, with the song
  and lyrics on it. A camera picked as the source is turned on while its preview is open
- **Presets** save and load your audio, layout, Light Show, screenshare, camera and lyrics settings together
- **Streamer mode** (Ctrl+Shift+S) hides names, pictures, servers and the privacy code in the app, each if you want
- **Export and import** all settings and presets as one file. Accounts and logins are never in it

![The Preferences window, with the Light Show preview](docs/preferences.png)

## [Dependencies](docs/dependencies.md)

Install ffmpeg. It is not included.

- Windows: `winget install ffmpeg`
- Debian / Ubuntu: `sudo apt install ffmpeg libxcb-cursor0 libsecret-tools`
- macOS: `brew install ffmpeg` (with [Homebrew](https://brew.sh)). On an Intel Mac that can take very
  long; a ready-made one is at [evermeet.cx](https://evermeet.cx/ffmpeg/): put it in `/usr/local/bin`.

The app checks this when it starts and tells you what is missing. Help > Dependencies lists everything it can use.

## Download

1. Get the file for your system from the Releases page and unpack it anywhere.
2. Install ffmpeg (see [Dependencies](#dependencies)).
3. Start it:
   - **Windows:** `Discord Audio Relay.exe`. The program isn't signed, so Windows may warn about it the
     first time: choose "More info", then "Run anyway".
   - **Linux** (Ubuntu 24.04, Debian 13 or as new): `./discord-audio-relay`
   - **macOS** (13 or newer): `Discord Audio Relay.app`. It isn't signed by an Apple developer account, so
     macOS blocks it the first time. Open System Settings, Privacy & Security, scroll down and choose
     "Open Anyway".

To have it open when you sign in to the computer, turn on "Launch on startup" in Preferences. If you move the folder
later, open the app once from its new place.

You can log in with your email and password, or with a QR code: choose "Log in with a QR code" and scan it with the
Discord app on your phone. The relay gets the account that is signed in on the phone, so switch to the spare one
there first.

If Discord asks for a captcha when you log in, choose "Log in with your browser". It opens Discord's own login
page in a separate, temporary window (with Chrome, Edge, Brave or Chromium), and the app continues once you are
logged in there.

Only run it if you got it from this project's own Releases page.

The app asks GitHub for a newer version when it starts and every 6 hours, and shows a line at the top with
a Download button when there is one. To update, close the app and replace its folder with the new one; your
login and settings stay. You can turn the check off in Preferences.

## Run from source

### [Dependencies](docs/dependencies.md#running-from-source)

You need [Node.js](https://nodejs.org) and ffmpeg. A C++ compiler is only needed for the Light Show
and for showing it on the screenshare or camera.

| | ffmpeg | Compiler (for `build:native`) |
|---|---|---|
| Windows | `winget install ffmpeg` | Visual Studio Build Tools, "Desktop development with C++", and Python 3 |
| Debian / Ubuntu | `sudo apt install ffmpeg` | `sudo apt install build-essential python3 libegl-dev libopengl-dev` |
| macOS | `brew install ffmpeg` | `xcode-select --install` |

On Debian / Ubuntu also: `sudo apt install libxcb-cursor0 libsecret-tools`

### Start it

In this folder, on each computer (don't copy `node_modules` from another system):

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

## Report a problem or suggest a feature

- **[Report a problem](https://github.com/cadenxbh/discordaudiorelay/issues/new?title=Problem%3A%20)**: in the app,
  choose Help > Copy problem report first, and paste it into the issue. It has the version, your system and the last
  log lines, without your login, ids or the names it knows. Help > Report a problem on GitHub opens the same page.
  Say what you did, what happened and what you expected
- **[Suggest a feature](https://github.com/cadenxbh/discordaudiorelay/issues/new?title=Feature%3A%20)**: or choose
  Help > Suggest a feature in the app. Say what you would use it for

Please look through the [open issues](https://github.com/cadenxbh/discordaudiorelay/issues) first. Issues are public:
read what you paste before you send it, and never post your token or password. The app sends nothing by itself.

## Troubleshooting

`latest.log` has the current run, `previous.log` the one before. A downloaded copy keeps them with its
settings (see the table above); when run from source they are in this folder. Logins and keys are left out.

If a downloaded copy does not work, check that ffmpeg is installed, then look in
`latest.log`.

## Licence

ISC, see [LICENSE](LICENSE). The downloads also contain Qt (LGPL version 3), Node.js, NodeGui and a few
JavaScript packages; their licences are in the `licenses` folder inside.

Sounds are by [Kenney](https://kenney.nl) (CC0). Icons are Google's Material icons (Apache License 2.0). See
[assets/CREDITS.md](assets/CREDITS.md).
