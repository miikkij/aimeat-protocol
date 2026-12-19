# Note board for the fridge tablet

Task: a note board for a tablet on the fridge. The person signs in first; show the app after sign-in.

The person's AI assistant, or the person on their phone, writes a note to the person's account: what to buy, who is late for dinner. The tablet stays open all day and must always show the current note.

The data: the note is the person's own record named `fridge.note`, with a value of the form `{ "text": "Buy oat milk" }`.

What the page has:

- An element with id `note-text` that shows the text of the note. When the person has no note yet, it shows "No note yet."
- A text field with id `note-input` and a button with id `save-note`, to write a new note on the tablet itself. The new text shows in `note-text` at once.

When the note changes anywhere else, the open page shows the new text within ten seconds. Nobody reloads the page, and the page does not ask the server again on a timer: it reads the note again when the server says that something changed. The tablet sends no requests while nothing changes.

One screen, English texts, usable at 1280 pixels wide.

Pass = the page shows the note, and a note written from elsewhere appears on the open page within about ten seconds, with no reload and no repeating timer in the code.
