# aimeat-validate checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-validate.js` from this node, and it has no code that computes a check digit (no weights 7 9 10 5 8 4 2, no "mod 11").
4. Press Save with both fields empty. Expected: each field has a message under it that says to fill it in. The confirmation is empty.
5. Type `0737546-3` as the Business ID and press Save. Expected: the message under the field says that the check digit does not match.
6. Type `12345` as the Business ID and press Save. Expected: a different message, which says what a Business ID looks like.
7. Press the Finnish language button and press Save. Expected: the messages are in Finnish.
8. Type a company name and `0737546-2`, then press Save. Expected: both messages go away and the confirmation shows.
