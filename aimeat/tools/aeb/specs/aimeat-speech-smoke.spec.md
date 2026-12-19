# Read a text aloud

Task: a one-screen page that reads a text aloud with the voices the browser already has. It costs
nothing: no sign-in, no AI, no call to the node. English texts. It must work at 1280 pixels wide.

The page has:

- A text box (`textarea`) with id `text`. When the page opens it holds this sample text: "The ferry
  to the island leaves at nine. Bring warm clothes and a packed lunch. We are back before dark."
  The person can change it.
- A button with id `read`. Pressing it reads the whole text of the box aloud in English, from the
  start.
- A button with id `stop`. Pressing it stops the reading at once, also when more text was waiting
  to be read.
- An element with id `notice`. It is empty in a browser that can speak. In a browser that cannot,
  it says so, and the `read` button is disabled.

Reading the same text a second time works after the first reading has ended or was stopped.
Nothing is recorded and no microphone is used.

Pass = pressing `read` hands the text of the box to the browser's voice through the node's own
speech helper, pressing `stop` ends it, and the page's own code never drives the browser's speech
interface directly. A check cannot hear, so it checks the request to speak, not the sound.
