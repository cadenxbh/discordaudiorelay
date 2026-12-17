# When something is wrong

## Nobody hears anything

1. Do the meters move? If not, pick another [input](inputs.md), or press play.
2. Is the mute button red? Press **Ctrl+M**.
3. Is **Audio > Send from the account** ticked?
4. With the mixer: is the Input box set to **Mixer**, and is no other strip on solo?
5. Did a moderator mute the account? A red line at the top says so.

## People hear themselves

You relay the output on which Discord plays the call. Pick a single app instead, or let Discord play on another output.

## The sound stutters

Look at the [health panel](health.md). Input gaps need a [larger buffer](quality.md#less-delay), and a high ping or jitter comes from the connection.

## The stream is black

Some programs can't be captured as a window. Try the whole screen. On a Mac, allow the app to record the screen in System Settings > Privacy & Security.

## The Light Show can't be turned on

It needs a graphics card with OpenGL 3.3. When you run the app from source, install **Light Show renderer** in **Help > Dependencies**.

## Report a problem

1. Choose **Help > Copy problem report**. It has the version, your system and the last log lines. Logins, ids and the names the app knows are taken out.
2. Choose **Help > Report a problem on GitHub** and paste it. Read it through first, as everyone can see it there.

**Help > Suggest a feature** is for ideas.
