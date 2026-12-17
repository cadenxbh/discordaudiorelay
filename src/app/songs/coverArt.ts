import type { AppContext } from '../context';
import type { NowPlaying } from './nowPlaying';

/** A cover arrives a moment after its song: the last one stays this long. */
const WAIT_MS = 5000;

/** Gives the Light Show the current song's cover, while it has a use for it. */
export class CoverArt {
  private waiting?: NodeJS.Timeout;

  constructor(private readonly ctx: AppContext, private readonly songs: NowPlaying) {
    songs.onSong = () => this.update();
  }

  /** The Light Show started, stopped or was set differently. */
  apply(): void {
    this.songs.setNeeded('light show', this.ctx.ui.background.wantsCover);
    this.update();
  }

  private update(): void {
    const { background } = this.ctx.ui;
    const song = background.wantsCover ? this.songs.overlaySong() : undefined;
    if (song?.coverKey && !song.cover) {
      this.waiting ??= setTimeout(() => {
        this.waiting = undefined;
        if (!this.songs.overlaySong()?.cover) background.setCover('', undefined);
      }, WAIT_MS);
      return;
    }
    clearTimeout(this.waiting);
    this.waiting = undefined;
    background.setCover(song?.coverKey ?? '', song?.cover);
  }
}
