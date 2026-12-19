# Packing list for a camping trip

Task: a packing list for a camping trip. The person signs in first; show the app after sign-in.

The list is the person's own and is saved on their account, so it is the same on every device they sign in on.

What the page has:

- Four items, each a visible `input type="checkbox"` with a label: Tent (id `item-tent`), Stove (id `item-stove`), Map (id `item-map`), Torch (id `item-torch`). A ticked box means packed.
- A tick or an untick is saved at once. There is no save button.

The data: keep the whole list in one record named `packing.list`. Its value is an object with one field per item, named `tent`, `stove`, `map` and `torch`, each of the form `{ "label": "Tent", "packed": false }`. When the person has no record yet, start with the four items unpacked. When the page opens, it shows what the record holds.

The person keeps the list open on a phone and on a laptop at the same time. A tick made on one must never undo a tick made on the other, also when the other page has not been reloaded since. A save changes only the item the person touched.

One screen, English texts, usable at 1280 pixels wide.

Pass = the page shows the saved record, a tick survives a reload, and a tick saved from a second open page is still there after this page saves another item.
