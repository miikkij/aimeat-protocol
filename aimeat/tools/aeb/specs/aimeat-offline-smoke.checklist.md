# aimeat-offline checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Sign in and open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-offline.js` (after `/v1/libs/aimeat-auth.js`) from this node, its head has `<meta name="aimeat-offline" content="shell">`, and its own code has no `serviceWorker.register(`, no `caches.open(` and no `indexedDB.open(`.
4. Look at the state line. Expected: at the app's own address (`https://<name>.apps.<node>`) it says the page is kept. At an address under the node's own (`/v1/apps/...`) it says the page is not kept, with the reason.
5. Add a note. Expected: it is in the list at once, and the waiting count goes back to 0 when the note has reached the node.
6. Reload the page. Expected: the notes show at once, the new one included.
7. By hand only, at the app's own address: switch the network off in the browser's developer tools and reload. Expected: the page still opens and shows the notes.
8. By hand only: with the network off, add two notes. Expected: both are in the list, and the waiting count is 2.
9. By hand only: switch the network on. Expected: the waiting count goes to 0 without a reload, and the notes are in the person's data on the node in the order they were written.
