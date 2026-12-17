# What to update when the app changes

For whoever changes the app. Find what you changed below, and update the pages and pictures in its row. The guide is in
[docs/guide](guide/README.md), its pictures in `docs/guide/images`, and the app shows the same files under Help > Guide.

- [By part of the app](#by-part-of-the-app)
- [By picture](#by-picture)
- [Make the pictures again](#make-the-pictures-again)
- [The README's own pictures](#the-readmes-own-pictures)
- [What else has to match](#what-else-has-to-match)

## By part of the app

Settings appear twice: in the page about the feature, and in its picture of the Preferences page
(`src/ui/preferences/pages`). Changing a label there, or in a menu, can affect both.

| Changed | Source | Guide pages | Pictures | README section |
|---|---|---|---|---|
| Main window, menus, panel look | `src/ui/windows/appWindow.ts`, `src/ui/menus/mainMenu.ts`, `src/ui/panels/streamPanel.ts`, `src/ui/common/theme.ts` | main-window, overview, shortcuts | window, overview, streamer-mode, and nearly all others if the look changed | Dark and light mode (its own pictures) |
| First-run window, dependency list | `src/app/support/setup.ts`, `src/ui/guide/guideWindow.ts`, `dependencyList.ts`, `src/system/dependencies/dependencies.ts`, `install.ts` | installing, quick-start | dependencies | Dependencies, Download. Also [dependencies.md](dependencies.md) |
| Guide window | `src/ui/guide/tutorials.ts`, `markdown.ts` | preferences | none | Settings |
| Logging in | `src/ui/login/loginView.ts`, `src/app/call/accounts.ts`, `src/discord` | log-in, quick-start | login | Download |
| Input box, kinds of sources | `src/app/audio/sources.ts`, `src/audio/sources/choices.ts`, `feeds.ts` | inputs, problems | inputs | Choosing the sound to relay |
| Mixer, monitor | `src/ui/windows/mixerWindow.ts`, `src/app/audio/mixer.ts`, `src/audio/mixing/mixer.ts` | mixer, monitor | mixer, monitor | Audio |
| Gain, leveller, limiter, silence gate | `src/app/audio/audioSettings.ts`, `src/audio/mixing` | loudness | gain, levelling | Audio |
| Bitrate, mono, buffers | `src/app/audio/audioSettings.ts`, `src/audio/capture.ts` | quality | buffers | Audio |
| Server and channel list, call buttons | `src/ui/channels/channelBrowser.ts`, `serverRail.ts`, `voicePanel.ts`, `src/app/call/call.ts`, `rejoin.ts` | calls, quick-start | join, voice-panel | none |
| Follow | `src/app/call/follow.ts`, `src/ui/channels/followMenu.ts` | follow | follow-menu, follow-options | Follow |
| Status | `src/ui/channels/accountPanel.ts`, `src/app/call/accounts.ts` | status | status | Now Playing |
| Video menu, sources, transitions | `src/ui/menus/videoMenu.ts`, `src/video/mixing/sources.ts`, `src/app/video/videoOutput.ts` | screenshare, camera, sources | video-menu, sources, camera-same | Screenshare, Camera |
| Video quality | `src/app/video/screenshare.ts`, `src/video/encoding/h264.ts` | video-quality | video-quality | Screenshare |
| Song card and lyrics on the stream | `src/visuals/overlays` | overlays, lyrics | overlay | Screenshare |
| Light Show: effects, layers, cover, beat | `src/visuals/lightShow`, `src/visuals/native/src` | light-show, layers, cover-art, beat | light-show, light-show-preview, layers, cover-art | Light Show (number of effects) |
| Panels: adding, moving, sizing, right-click | `src/ui/panels/panelGrid.ts` | panels | panels, right-click | Visualizers and meters |
| A meter or view, a new one too | `src/ui/views` | meters | meters, bpm, window, overview | Visualizers and meters (the list) |
| Now Playing, allowed apps | `src/ui/panels/mediaPanel.ts`, `src/media` | now-playing | now-playing, allowed-apps | Now Playing |
| Lyrics in the app | `src/lyrics`, `src/visuals/overlays` | lyrics | lyrics | Now Playing |
| Health panel and its graphs | `src/ui/panels/healthPanel.ts`, `netGraph.ts`, `src/app/support/health.ts` | health, problems | health, window, overview | Health panel |
| Preferences window | `src/ui/preferences/preferencesWindow.ts`, `src/ui/preferences/pages` | preferences, and the page of that setting | search, and the picture of that page | Settings |
| Presets | `src/app/settings/presets.ts` | presets | presets | Settings |
| Streamer mode | `src/app/settings/streamerMode.ts` | streamer-mode | streamer-mode, streamer-options | Settings |
| Banners | `src/ui/windows/banners.ts` | banners | banners | Settings |
| Update check, self-update | `src/app/support/updates.ts`, `src/system/updates/update.ts`, `selfUpdate.ts`, `src/ui/windows/notesWindow.ts` | upkeep | banners | Download |
| Startup, export and import | `src/system/desktop/autostart.ts`, `src/settings/transfer.ts` | upkeep | none | Download, Settings |
| Keyboard shortcuts | `src/ui/menus/mainMenu.ts` | shortcuts | none | Settings |
| Problem report, logs | `src/system/monitoring/report.ts`, `src/shared/log.ts` | problems | none | Report a problem, Troubleshooting |

## By picture

The name is also what the script takes. "Moving" ones are GIFs.

| Picture | Used in | Shows |
|---|---|---|
| allowed-apps | now-playing | Preferences: allowed apps |
| banners | banners | The top of the window with two messages |
| bpm (moving) | beat | The BPM panel |
| buffers | quality | Preferences: buffers |
| camera-same | camera | Preferences: camera, using the screenshare's settings |
| cover-art | cover-art | Preferences: cover art |
| dependencies | installing | The first-run window |
| follow-menu, follow-options | follow | The menu, and Preferences: Follow |
| gain | loudness | Gain, peak meter and loudness |
| health | health | The health panel |
| inputs | inputs | The Input box, opened |
| join (moving) | calls, quick-start | Clicking a channel |
| layers (moving) | layers | Two effects |
| levelling | loudness | Preferences: loudness levelling |
| light-show (moving), light-show-preview | light-show | One effect, and its Preferences page |
| login | log-in | The sign-in card |
| lyrics (moving) | lyrics | Lyrics above the player |
| meters (moving) | meters | Spectrum, goniometer and levels |
| mixer (moving) | mixer | Four strips |
| monitor | monitor | The monitor's output and volume |
| now-playing | now-playing | The player |
| overlay (moving) | overlays | Song card and lyrics on a stream |
| overview | overview | The whole window |
| panels (moving), right-click | panels | Dragging a panel, and its menu |
| presets | presets | The Presets menu |
| search (moving) | preferences | Searching in Preferences |
| sources, video-menu | sources, screenshare | The Video menu and its source menus |
| status | status | The status menu |
| voice-panel | calls | The call at the bottom left, with its buttons |
| streamer-mode, streamer-options | streamer-mode | The window, and its Preferences page |
| video-quality | video-quality | Preferences: quality |
| window | main-window | The whole window with six numbers, which that page explains |

## Make the pictures again

```
node scripts/guide-pictures.js --song 04_discipline.flac                  all of them, about 5 minutes
node scripts/guide-pictures.js --song 04_discipline.flac health window    only these
```

Get the song from [archive.org](https://archive.org/details/nine_inch_nails_the_slip). Don't add it to the repository.
The script needs ffmpeg and the compiled renderer (`npm run build:native`), and the internet for the lyrics. It compiles a copy of the app in
the temporary folder and runs that without opening a window, playing a sound or touching your settings, so the app can
stay open meanwhile. The result replaces the files in `docs/guide/images`, and the README's in `docs`. Look at them before you commit.

Rules for them, which the script follows:

- **Nobody real.** Invented people, servers and devices. Streamer mode is on: names by initial, no profile
  pictures, the privacy code hidden.
- **A real song that may be shown.** Its license (CC BY-NC-SA) needs the credit in `docs/guide/images/CREDITS.md` and at the
  end of `docs/guide/overview.md`. With another song, change both.
- **Numbers as in a real call.** The meters show the real recording. The send rate is what the app's encoder makes of it.
  The ping, jitter and encoder delay were measured in a real call; ping changes only at each heartbeat, about every 41
  seconds. Don't replace them with made-up curves.
- **Full graphs.** The script waits until the spectrogram and the health graphs have their whole history.
- **Cropped** to what the page is about. Stills are drawn at twice the size, so give `<img width>` at most half of the
  file's width, and at most 640. GIFs are at normal size and should stay below 4 MB.

After renaming a menu, setting or class the script may stop: it reaches into the app's parts by name.

## The README's own pictures

The same script makes these, into `docs`: `dark`, `light`, `light-show-panels`, `spectrum`, `preferences` and
`stream-lyrics`. They follow the same rules, so they go out of date with the same changes as `overview` (`dark`, `light`,
`light-show-panels`), `meters` (`spectrum`), `light-show-preview` (`preferences`) and `overlay` (`stream-lyrics`).

`light-show.webp` is a recording of the stream in Discord, made by hand. It shows only an effect, so it seldom has to change.

## What else has to match

- **`npm run check:docs`** finds broken links and headings, pictures that are missing, unused or too wide, pages and pictures
  that are not in these tables, and source files named here that are gone. Every build runs it.
- **Links from the Preferences window** into the guide are in `src/ui/preferences/guideLinks.ts`, by the page's id. A new page needs a line there,
  unless the one of the page it is in fits.
- **A new guide page** needs a line in [guide/README.md](guide/README.md). That list makes the tree in the app, in that order:
  `## Category`, then `- [Title](file.md): what it is about`. Add it to the tables here too.
- **Links between pages** are `file.md` or `file.md#heading`; renaming a heading breaks them. The app understands
  headings, lists, tables, bold, code, links and `<img>`, and nothing more.
- **Dependencies** are in three places: `src/system/dependencies/dependencies.ts`, [dependencies.md](dependencies.md) and the README.
  `npm run check:docs` compares the install commands of the first two.
- **`scripts/package.js`** puts the guide into the downloads. Its archive names are what the self-update looks for, and its
  folder layout what `src/system/updates/selfUpdate.ts` replaces.
- **The release notes on GitHub** are shown in the app after an update (`releaseNotes` in `src/system/updates/update.ts`), without the lines that start
  with "To update, close the app" and "**Full Changelog**". They can use what the guide can, except pictures.
- **Banner examples** in `src/ui/windows/banners.ts` should say what the real ones say.
