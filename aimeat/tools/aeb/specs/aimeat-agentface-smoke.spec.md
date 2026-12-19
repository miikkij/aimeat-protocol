# Opening hours page for a bakery

Task: an opening-hours page for a small bakery. The person signs in first; show the app after sign-in. The app is published as the file `opening-hours.html`.

The owner of the bakery keeps the page. Customers ask their AI assistants "is the bakery open on Saturday?". So an AI that asks the app's address for text, not for a web page, must get a short public description of what the app is and what it shows now: the opening hours and today's notice. The app writes that description again each time the notice changes. Only the owner's sign-in writes it; it holds nothing private.

What the page has:

- A table with id `hours` with three rows, written in the page: Monday to Friday 07:00 to 17:00, Saturday 08:00 to 14:00, Sunday closed.
- An element with id `notice-text` that shows today's notice. It starts as "No notice today."
- A text field with id `notice-input` and a button with id `save-notice`. Saving shows the new notice in `notice-text` and brings the description for AIs up to date. In this version the notice need not survive a reload.

The description for AIs has a title, a section with the opening hours and a section with today's notice.

One screen, English texts, usable at 1280 pixels wide.

Pass = after the owner saves a notice, the app's public description for AIs holds the opening hours and that notice, and anyone can read it.
