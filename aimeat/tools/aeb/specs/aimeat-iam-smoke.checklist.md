# aimeat-iam checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Sign in as the owner and open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-iam.js` (after `/v1/libs/aimeat-auth.js`) from this node, and its own code does not call the node's member routes (`/v1/apps/.../members`) itself.
4. Look at the standing field. Expected: it says that the person is the owner.
5. Look at the agenda. Expected: the three sample items show, and the edit button shows.
6. Look at the member area. Expected: the member administration is there: the people who asked to join, the members, and a way to add a person with a role.
7. Look at the join area. Expected: it is empty. The owner is not asked to join.
8. Needs a second account, so the runner does not do it: sign in as another person and open the page. Expected: the standing field says "not a member", the edit button and the member administration do not show, and the join area holds the form.
9. Needs a second account: send the join form, then approve the person as `member` in the owner's member area. Expected: after a reload the second person sees the agenda and no edit button.
