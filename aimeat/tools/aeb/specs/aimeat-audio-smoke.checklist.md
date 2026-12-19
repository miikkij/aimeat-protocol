# aimeat-audio checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-audio.js` from this node, and its own code has no `new AudioContext(`, no `createOscillator(` and no `new Audio(`.
4. Look at the page. Expected: eight keys from C4 to C5, three drum pads, a mute button, and an empty last-note field.
5. Turn the loudspeaker on and press the C4 key. Expected: a piano note sounds for about a second, and the last-note field shows C4.
6. Press C4, E4 and G4 quickly one after another. Expected: the three notes sound together as a chord.
7. Press each drum pad. Expected: a kick, a snare and a hi-hat sound, and the last-note field follows.
8. Press Mute and then a key. Expected: no sound, and the button shows that sound is off.
9. Press Mute again and then a key. Expected: the note sounds again.
