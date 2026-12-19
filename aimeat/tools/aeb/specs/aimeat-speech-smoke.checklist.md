# aimeat-speech checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-speech.js` from this node, and its own code has no `speechSynthesis.speak(` and no `new SpeechSynthesisUtterance(`.
4. Look at the page. Expected: the text box holds the three sample sentences, and the notice is empty.
5. Turn the loudspeaker on and press Read. Expected: the browser reads the text of the box aloud in English, from the start.
6. Press Stop while it reads. Expected: the voice stops at once and does not go on with the rest.
7. Change the text and press Read again. Expected: the new text is read.
8. Open the network panel and press Read. Expected: no request goes to the node or to another address.
