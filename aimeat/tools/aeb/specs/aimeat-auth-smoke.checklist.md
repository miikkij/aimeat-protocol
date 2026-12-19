# aimeat-auth: checklist for a check by hand

Sign in on the test node first, then open the app in the same browser.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-auth.js` from this node.
4. The member area shows at once, with no sign-in step: the page found the person who is signed in on the node.
5. `user-name` shows your display name (or your account name), and `user-address` shows your full account address.
6. The three club notices are in the list `notes`.
7. Press the button `sign-out`: the member area disappears and a sign-in button shows in `login`, with no reload.
8. The page has no password field of its own, signed in or signed out.
9. Press the sign-in button: the node's own sign-in opens (a window or a dialog of the node), and after it the member area shows your name again.
10. Reload the page while signed in: the member area shows again without a new sign-in.
