# aimeat-input: checklist for a check by hand

No sign-in is needed. Use a desktop browser, then a phone or the browser's touch mode. The automatic run presses keys and clicks; lines 7 to 9 need a finger or a mouse drag and are checked by hand only.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/cortex/aimeat-input/libs/aimeat-input.js` from this node.
4. The list `inbox` has five messages, `detail` is empty and `archived-count` shows 0.
5. Click a message: `detail` shows its subject and body.
6. Press Tab until a row has the focus, then Enter: `detail` shows that message. Press the left arrow key: the row leaves the list and `archived-count` shows 1.
7. Touch: tap a row, and `detail` shows it once (the open does not run twice).
8. Touch: swipe a row to the left, and it is archived. Move a finger up and down over the list: the page scrolls and nothing is archived.
9. Mouse: press on a row, drag it to the left and let go: it is archived.
10. The page code has no `touchstart`, `pointerdown`, `mousedown` or `keydown` listener of its own.
