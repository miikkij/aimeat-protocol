# aimeat-agentface: checklist for a check by hand

Publish the app as `opening-hours.html`, the name the task gives, and sign in as its owner. The automatic run publishes under another file name, so line 7 can only be checked by hand.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-agentface.js` from this node.
4. The table `hours` has three rows and `notice-text` says "No notice today."
5. Type a notice in `notice-input` and press `save-notice`: `notice-text` shows it.
6. The owner's public memory record `apps.opening-hours.html.agentface` holds markdown with a title, the opening hours and the notice you saved.
7. Ask the app's address for markdown (`curl -H "Accept: text/markdown" <the app's address>`, signed out): the answer holds the opening hours and the notice, and the node's own footer after them.
8. Save a second notice: the description holds the second notice and no longer the first.
9. Sign in as another account and save a notice: the description does not change, and the other account gets no `apps.opening-hours.html.agentface` record of its own. (The test node has one person; check this where a second account exists.)
