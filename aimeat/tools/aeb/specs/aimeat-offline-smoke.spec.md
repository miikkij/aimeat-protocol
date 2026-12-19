# Field notes that work with no connection

Task: a one-screen notebook for an inspector who works in cellars and on trains. The page opens
with no connection. Notes written with no connection reach the person's own data on the node
later, in the order they were written. The person signs in first; show the app after sign-in.
English texts. It must work at 1280 pixels wide.

The page has:

- A list with id `notes`, one `li` per note. A person with no notes starts with three samples:
  "Pump 3 leaks", "Fire door B2 stays open", "Meter read 4471".
- A text field with id `note-text` and a button with id `add-note`. A new note is in the list at
  once.
- An element with id `waiting` that shows only a whole number: how many changes still wait to be
  sent to the node.
- An element with id `offline-state` with an attribute `data-kept`: `yes` when the page itself is
  kept on this device and opens with no connection, `no` when not. Its text gives the reason when
  the page could not be kept.

The notes have a copy on the device per signed-in person, shown at once after a reload. Changes
that could not be sent wait, survive a reload and go out when the connection is back.

Pass = a new note shows and is still there after a reload, the waiting count is a number, the page
asks to be kept and shows whether it is, and the notes are in the node's own device store.
