# Feedback form for visitors with no account

Task: a one-screen feedback page for a small company. Anyone sends feedback with no account. Each
message is saved as a record in a workspace of the owner's team on this node. The owner signs in
once to set the form up; the form also works for a visitor who is not signed in. English texts.
It must work at 1280 pixels wide.

The form's fields, kept on the node: `name` (one line, required), `message` (long text, required),
`rating` (a choice of 1 to 5, not required).

The page has:

- For the signed-in owner only: a button with id `setup-form` and an element with id
  `form-status`. The button prepares all the form needs (a team and a workspace when the owner has
  none, the place for the records, the form) and is safe to press again. Then `form-status` has
  `data-state="ready"` and `data-form="<organism id>/<workspace id>/<form id>"`.
- An element with id `contact-form`: the form, drawn from the field list the node gives, with one
  control per field and `name` set to the field's key; `message` is a `textarea`, `rating` a
  `select`. The owner sees it too.
- A button with id `send` and an element with id `sent`. After a send, `sent` shows a thank-you and
  has `data-id` set to the new record's id. A refusal marks its field.

Pass = the owner's button makes the form on the node, the three fields are drawn from the node's
field list, and the node accepts a filled form as a new record.
