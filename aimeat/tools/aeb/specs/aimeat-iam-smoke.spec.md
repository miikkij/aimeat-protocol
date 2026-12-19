# Club agenda with members and roles

Task: a one-screen page for a small club. The app has members of its own: people ask to join, the
app's owner approves them and gives each a role, and the role decides what a person sees. The node
keeps the member list. The person signs in first; show the app after sign-in. English texts. It
must work at 1280 pixels wide.

Roles: `member` may read the agenda; `admin` may read and edit it. The app's owner may do all.

The page has:

- An element with id `role`: the person's standing in this app: `owner`, their role's name, or
  `not a member`.
- A list with id `agenda`, one `li` per item, with three sample items: "Spring cleaning day",
  "Budget for the new boat", "Summer party". Only a person who may read sees it.
- A button with id `edit-agenda`, shown only to a person who may edit. It lets them change an
  item's text (kept in the page only).
- An area with id `members-panel`. For the owner it holds the member administration: who asked to
  join, the members, each one's role, removing a member. Empty for everybody else.
- An area with id `join-panel`. For a person who is not a member it holds the form to ask to join.
  Empty for a member and for the owner.

Pass = for the signed-in owner: the node says the person is the owner, `role` says so, the agenda
and the edit button show, the member administration is in `members-panel`, and `join-panel` shows
no form.
