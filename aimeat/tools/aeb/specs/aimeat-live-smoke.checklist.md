# aimeat-live: checklist for a check by hand

Sign in on the test node first. Open the app in one tab and the node's own memory page (or a second browser signed in as the same person) beside it.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-live.js` from this node.
4. `note-text` shows the note, or "No note yet." when the record `fridge.note` does not exist.
5. Write a note in `note-input` and press `save-note`: `note-text` shows it at once.
6. Change the record `fridge.note` from the other place: the app's tab shows the new text within ten seconds, with no reload.
7. The network log shows one open request to `/v1/events` and no request that repeats while nothing changes. Watch it for 60 seconds.
8. The page code has no `setInterval(` and no `new EventSource(` of its own.
9. Change the note three times in five seconds from the other place: the page ends on the last text.
