# Message inbox

Task: a message inbox that a person works through on a phone, with a mouse, or with the keyboard alone. No sign-in. Nothing is saved.

What the page has:

- A list with id `inbox`, one `li` per message, in this order: "Team lunch on Friday", "Invoice 1042 is due", "Your parcel has shipped", "Dentist appointment moved", "Welcome to the book club". Each has a short body text of your own.
- An element with id `detail` that shows the subject and the body of the opened message. It is empty until a message is opened.
- An element with id `archived-count` that shows the number of archived messages, as a number only. It starts at 0.

Two actions, the same for a finger, a mouse and the keyboard. The person touches, clicks and focuses the `li` itself:

- Open a message: tap it, click it, or press Enter on the focused row.
- Archive a message: swipe the row left with a finger, drag it left with the mouse, or press the left arrow key on the focused row. The row leaves the list and the count goes up by one.

A finger that moves up or down over the list scrolls the page and archives nothing. One touch never opens a message twice.

One screen, English texts, usable at 1280 pixels wide.

Pass = a click opens a message, Enter on a focused row opens it, and the left arrow key on a focused row archives it.
