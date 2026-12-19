# Practice keyboard with drum pads

Task: a one-screen music toy: a small piano keyboard and three drum pads that sound when pressed.
No sign-in. No sound files of your own and no recording. English texts. It must work at 1280 pixels
wide.

The page has:

- An element with id `keys` that holds eight buttons, one per note of the C major scale from C4 to
  C5. Their ids are `key-C4`, `key-D4`, `key-E4`, `key-F4`, `key-G4`, `key-A4`, `key-B4` and
  `key-C5`. Pressing a key plays that note with a piano sound for about one second.
- Three drum pads: buttons with ids `pad-kick`, `pad-snare` and `pad-hihat`. Pressing a pad plays
  that drum once.
- An element with id `last-note`. It shows the name of the note or drum played last, for example
  `C4` or `kick`. It is empty when the page opens.
- A button with id `mute`. The first press silences all sound of the page, the second press brings
  it back. The button shows which state it is in.

Keys pressed quickly one after another sound together; one note does not cut off another.

Pass = pressing a key and a pad asks the node's own sound engine for that piano note and that drum,
`last-note` follows, the mute button mutes that engine, and the page's own code builds no sound
with the browser's audio interface. A check cannot hear, so it checks the requests, not the sound.
