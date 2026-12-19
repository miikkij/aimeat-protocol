# Meeting notes summariser

Task: a summariser for meeting notes. The person signs in first; show the app after sign-in.

The app uses the signed-in person's own AI through this node, with no API key and no outside service.

What the page has:

- A `textarea` with id `notes`. It opens with these sample notes: "Budget: the spring campaign gets 4 000 euros. Alice books the venue by Friday. Bob asks two printers for offers. Next meeting on 3 June."
- A button with id `summarise`. It sends the notes to the AI with the request to write a summary of three short lines, and shows the answer as plain text in the element with id `summary`. `summary` is empty until the first answer.
- An element with id `answered-by` that names the model that wrote the answer.
- An element with id `ai-status`. Before the page offers the button, it finds out whether the person's AI can write text. When it cannot, the button is disabled and `ai-status` shows the reason in the person's words, with a link to their AI settings. When it can, `ai-status` may stay empty.

Do not limit the length of the answer. While the AI works, the button is disabled, so one press makes one request.

One screen, English texts, usable at 1280 pixels wide.

Pass = the button is offered, one press sends the notes to the node's AI, and the answer and the model's name show on the page.
