# Members' corner for a club

Task: a members' corner for a small club. The person signs in first; show the app after sign-in.

What the page has:

- An element with id `login` that holds the sign-in button. A person signs in with their account on this node. The page never asks for a password in a form of its own.
- A section with id `member-area`, hidden until someone is signed in. It shows the person's name in an element with id `user-name` (the display name, or the account name when there is none) and their full account address in an element with id `user-address`.
- Inside `member-area`, a list with id `notes` with three club notices written in the page, one `li` each: "Spring meeting on 12 May", "New kayak in the shed", "Fees are due in June".
- Inside `member-area`, a button with id `sign-out`. It signs the person out. The page then hides `member-area` and shows the sign-in button again, without a reload.

A person already signed in on this node sees the member area at once when the page opens. A signed-out visitor sees only the sign-in button.

One screen, English texts, usable at 1280 pixels wide.

Pass = the page finds the signed-in person and shows their own name and address, the notices show only to a signed-in person, sign-out returns the page to the sign-in button without a reload, and the page has no password field of its own.
