# Quality and delay

## Bitrate

The box next to the input. 510 kbps is the most Opus can do, and 128 kbps is already fine for music. A channel has a bitrate of its own, set by its server. To stay within it, turn on **Preferences > Audio > Sending > Use the channel's bitrate**.

**Mono** is in the same place. Both sides then carry the same sound.

## Less delay

**Preferences > Audio > Buffers** decides how far the relay runs behind.

<img src="images/buffers.png" width="640" alt="The buffer settings in Preferences">

Lower is less delay. Go down one step at a time and watch **input gaps** in the [health panel](health.md): when that number keeps rising, go back up one step.

## Where the sound goes

In the **Audio** menu:

- **Send from the account:** as if the account was talking. This is the usual way.
- **Send through the screenshare:** as the sound of the stream. Only people who watch it hear it, and they can turn it down on its own.

You can use either one, both, or neither.
