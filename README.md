# Discord Audio Relay

### [Guide](docs/guide/README.md) | [Quick start](docs/guide/quick-start.md) | [Download](#download) | [Features](#features) | [Report a problem](#report-a-problem-or-suggest-a-feature)

Relays a microphone or other input, what an output or a single app plays, an ASIO device, or a mix of them into a
Discord voice channel as 48 kHz stereo Opus, with meters, visuals, screenshare, camera and synced lyrics.

Runs on Windows (x64), Linux (x64) and macOS (Apple Silicon and Intel).


> **Use a spare account, not your own.** This logs in as a normal user account, not a bot. Discord's
> rules don't allow automating user accounts, and it can ban an account for it. Only use an account you
> can afford to lose. This project is not connected with Discord.

## [Guide](docs/guide/README.md)

How to do everything, one task at a time, with pictures. **[Open the guide](docs/guide/README.md)**, or go straight to a part
of it. The app has it too, with a search box: **Help > Guide**, or **F1**.

| | |
|---|---|
| **Getting started** | [Overview](docs/guide/overview.md), [Quick start](docs/guide/quick-start.md), [Log in](docs/guide/log-in.md), [What has to be installed](docs/guide/installing.md) |
| **Sound** | [Pick what to relay](docs/guide/inputs.md), [Mix several sources](docs/guide/mixer.md), [Volume and loudness](docs/guide/loudness.md) |
| **Calls** | [Join, mute and leave](docs/guide/calls.md), [Follow someone](docs/guide/follow.md) |
| **Video** | [Screenshare](docs/guide/screenshare.md), [Camera](docs/guide/camera.md), [Song and lyrics on the picture](docs/guide/overlays.md) |
| **Light Show and panels** | [Light Show](docs/guide/light-show.md), [Arrange the panels](docs/guide/panels.md), [What each panel shows](docs/guide/meters.md) |
| **Something is wrong** | [The usual causes](docs/guide/problems.md), [The health panel](docs/guide/health.md) |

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

Show the ones you want, drag them into any layout, and expand one to fill the window. Right-click one for its settings
(that works on the song panel, the lyrics and the small oscilloscope too).

- **Peak meter:** left and right level, with clipping and limiter gain reduction
- **RMS meter:** average level, left and right
- **Loudness (LUFS):** momentary, short-term and integrated
- **Spectrum analyzer:** level by frequency, optionally colored by band (sub, bass, low mid, mid, high mid,
  presence, air), with the decay of the bars up to you
- **Spectrogram:** frequencies over time as a scrolling heatmap
- **Waterfall:** the spectrum as 3D ridges moving back in time, in the scope color or as a heatmap
- **Chromagram:** how strong each of the 12 notes is, with the song's key
- **Mixer volumes:** each strip of the mixer with its level, volume, mute and solo, which you can change right there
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

Streams the Light Show, a camera (including virtual ones such as OBS), a screen or another program's window into the
call, encoded on the graphics card where possible.

- 480p to 1440p at 15, 30 or 60 fps, within what your account and the server allow
- The stream takes the shape of what it shows, such as a 4:3 camera, a vertical screen or a window, also when the
  window is resized. Or keep it always widescreen, with black bars. The Light Show is always widescreen
- The relayed audio can go out from the account as usual, as the sound of the screenshare, both or neither (Audio menu)
- A bitrate that adapts to your connection
- The current song in any corner, with your own margins: cover, title, artist and progress
- Synced lyrics that scroll and light up with the song, with background vocals in smaller text. Size, width,
  position, number of lines and animation can be changed
- A large flashing lights warning on the stream's preview image, so people see it before they start watching
  (on by default)
- The song and lyrics can be shown only over the visuals, so a camera or a window stays clear
- Smooth transitions between sources, and it can start by itself when you join a call

What can be picked as a source depends on the system:

| | Screens | Windows |
|---|---|---|
| Windows | Yes | Yes, also when other windows cover them. With an older ffmpeg some programs show up black |
| Linux | On X11, not on Wayland | On X11, not on Wayland |
| macOS | Yes, once the app may record the screen (System Settings > Privacy & Security) | No |

A window is remembered by its program and title. After a restart it is only shown again if a window with exactly that
title is open, so another window of the same program is never streamed by accident.

![A screenshare with synced lyrics and the current song](docs/stream-lyrics.jpg)

### Camera

Turns on the account's camera in the call, with the same sources as the screenshare: the Light Show, a real or
virtual camera, a screen or a window, with the song card and lyrics over it. Up to 720p at 30 fps. Both can be on at once, showing the same
thing or something different; the Light Show is still drawn only once. People see a camera without choosing to watch
it, so turn "Flashing on beats" down if that could be a problem for someone.

Tick "Use the screenshare's settings for the camera too" (Preferences > Video > Camera) to set up one source, one set of
overlays and one quality for both. The Video menu switches both on and off and picks what they show.

### Follow

Pick someone in the Follow menu (or right-click them) and the relay goes where they go: it joins their voice channel,
switches when they switch, and leaves when they leave, if you want. The menu lists the account's friends,
with their picture, name and user ID. Preferences > Calls > Follow also lists
people in calls, can be searched by name, and takes anyone's user ID.
The screenshare and the camera stay as they were when it moves: on in the next call if they were on, and off if not.
It does not go into a server's AFK channel, and when a channel is
full or closed to the relay it disconnects and says so in a line at the top. The channel list goes to the server it
follows them to. All of this can be changed in Preferences > Calls > Follow: follow into AFK channels too, stay in the
current call instead of disconnecting, leave the channel list where it is, or end the screenshare and the camera when
moving.

### Now Playing

Shows what is playing on your computer, with its cover, progress and playback controls, and the synced lyrics
above it.

- **Whitelist:** tick the apps that may be shown, and everything else stays hidden. It covers the panel, the
  screenshare, the camera, the lyrics, the cover art in the Light Show and your Discord status
- Can show the song as your Discord status ("Listening to ...")

### Audio

- **Any sound as the source:** an input, everything an output plays, one app, or an ASIO device (Windows). No virtual
  cable or VoiceMeeter needed. The Input box and the mixer say which kind each one is
- **Mixer:** a window where you add a strip for each source, of any kind, up to 16. Each has a fader, meter, mute, solo,
  pan, mono and a name of your own. Setups of strips can be saved as mixer presets
- **Monitor:** pick one output in the mixer and hear the strips that have Monitor on, also while they are muted for the
  call. It changes nothing about what is sent
- Up to 510 kbps stereo Opus, with gain, mono and fades on mute
- Loudness leveller, limiter and silence gate

### Settings

- **Guide** (Help > Guide, or F1): the tutorials with pictures, by category and with a search box
- **Preferences** (File > Preferences, or Ctrl+comma) has nearly all settings, by category and with a search box. Changes
  there count once you press Apply; Cancel drops them. The menus keep what you switch often, and those work at once
- **Light Show preview** in Preferences: what is playing now, next to any effect you pick, with your settings before you
  apply them. Auto-switch doesn't change the one you picked
- **Screenshare and camera previews** in Preferences: what people see, or will see once you press Apply, with the song
  and lyrics on it. A camera picked as the source is turned on while its preview is open
- **Presets** for the mixer (its strips), the layout (the panels), the settings (audio, visualizers, Light Show,
  screenshare, camera and lyrics), or everything together. Each kind has its own list in the Presets menu
- **Streamer mode** (Ctrl+Shift+S) hides names, pictures, servers and the privacy code in the app, each if you want.
  It can switch itself on while OBS or Streamlabs is running.
  Hidden people can be called "Person 1" or by their first letter ("C...")
- **Banners** for a new version, rejoining a call, being muted by a moderator and so on: pick which ones you want, where
  they are and when they go away, or switch them off
- **Export and import** all settings and presets as one file. Accounts and logins are never in it

![The Preferences window, with the Light Show preview](docs/preferences.png)

## [Dependencies](docs/dependencies.md)

Install ffmpeg. It is not included. The first time you start the app, a window lists everything it can use, and whether it is
installed and working. It has a button that installs each missing one, and one for all of them. Or install it yourself:

- Windows: `winget install ffmpeg`
- Debian / Ubuntu: `sudo apt install ffmpeg libxcb-cursor0 libsecret-tools`
- macOS: `brew install ffmpeg` (with [Homebrew](https://brew.sh)). On an Intel Mac that can take very
  long; a ready-made one is at [evermeet.cx](https://evermeet.cx/ffmpeg/): put it in `/usr/local/bin`.

The app also checks this every time it starts and tells you what is missing. Help > Dependencies opens the same list.

## Download

1. Get the file for your system from the Releases page and unpack it anywhere.
2. Start it:
   - **Windows:** `Discord Audio Relay.exe`. The program isn't signed, so Windows may warn about it the
     first time: choose "More info", then "Run anyway".
   - **Linux** (Ubuntu 24.04, Debian 13 or as new): `./discord-audio-relay`
   - **macOS** (13 or newer): `Discord Audio Relay.app`. It isn't signed by an Apple developer account, so
     macOS blocks it the first time. Open System Settings, Privacy & Security, scroll down and choose
     "Open Anyway".
3. The first time, a window checks what has to be installed and can install it for you (see
   [Dependencies](#dependencies)). After that it shows the guide. Close it to get to the app.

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
an Update button when there is one. That downloads it, checks that the file is complete and unchanged, puts it in place of the
old one and restarts the app, which then shows what is new. "What's new" next to it shows that before you update. Your login and settings stay. If the app can't write to its own folder, the button says
Download: close the app and replace its folder with the new one yourself. You can turn the check off in Preferences.

## Run from source

### [Dependencies](docs/dependencies.md#running-from-source)

You need [Node.js](https://nodejs.org) and ffmpeg. A C++ compiler is only needed for the Light Show and, on Windows and
macOS, to capture outputs, apps and ASIO devices.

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

Pick one source in the Input box, or "Mixer" to combine several (Audio > Mixer opens its window).

| Kind | What it is | Windows | Linux | macOS |
|---|---|---|---|---|
| Input | A microphone, line in, virtual cable or VoiceMeeter bus | Yes | Yes | Yes |
| Output | Everything that speakers or headphones are playing | Yes | Yes | 14.4 or newer, untested |
| App | What one program plays, also when it starts later | Yes | Yes, with `pulseaudio-utils` | 14.4 or newer, untested |
| ASIO | Channels of an ASIO device | Yes | - | - |

- **Don't relay the call to itself:** if you also listen to the call in Discord on the same output, the people in it
  hear themselves. Pick single apps instead of that output.
- **Monitoring** (in the mixer) works while the mixer is the input. An app that already plays on the monitor output is
  heard twice there. A strip that captures the monitor output can't be monitored, as that would go round in circles.
- An ASIO device can often be used by one program at a time, so another program may have to let go of it first.
- **macOS** asks for permission the first time, for inputs and for capturing sound. Capturing outputs and apps has not
  been tried on a real Mac yet. Before 14.4, install a virtual device such as
  [BlackHole](https://github.com/ExistentialAudio/BlackHole), play into it, and pick it here.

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

The pictures of the guide are made by a script; [docs/maintaining-docs.md](docs/maintaining-docs.md) says what to update when
something in the app changes.

## Licence

ISC, see [LICENSE](LICENSE). The downloads also contain Qt (LGPL version 3), Node.js, NodeGui and a few
JavaScript packages; their licences are in the `licenses` folder inside.

Sounds are by [Kenney](https://kenney.nl) (CC0). Icons are Google's Material icons (Apache License 2.0). See
[assets/CREDITS.md](assets/CREDITS.md). The song shown in the guide is "Discipline" by Nine Inch Nails (CC BY-NC-SA 3.0 US). See
[its credits](docs/guide/images/CREDITS.md).
