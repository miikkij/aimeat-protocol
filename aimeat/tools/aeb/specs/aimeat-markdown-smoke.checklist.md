# aimeat-markdown: checklist for a check by hand

No sign-in is needed.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-markdown.js` from this node.
4. The sample shows in `doc` as a heading, a sentence with bold text, a list of three items, a table with two body rows and a link to `https://example.org/report`.
5. The last line of the sample shows as text that starts with `<img`. No broken picture shows, and `window.reportHacked` is undefined in the console.
6. The link opens in a new tab.
7. Replace the text of `source` with `**Stock** is low. See [the order form](javascript:window.reportHacked=2).` and press `show`: the old report is gone, "Stock" is bold, and "the order form" is plain text that cannot be pressed.
8. Press `copy`, then paste into a text editor: the markdown of `source` is there, and `copy-status` says that the copy worked.
9. The page code has no `navigator.clipboard.writeText(` and no markdown converter of its own.
