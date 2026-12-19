# aimeat-intake checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Sign in as the owner and open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-intake.js` from this node, and its own code does not call `/v1/intake/` itself.
4. Press the set-up button. Expected: the status says that the form is ready and shows where it is (team, workspace and form id).
5. Look at the form. Expected: a name field, a long message field and a rating choice with the values 1 to 5. No extra field shows that a person should not fill in.
6. Press Send with the name empty. Expected: the name field is marked, and no thank-you shows.
7. Fill in the name and a message and press Send. Expected: a thank-you shows.
8. Open the owner's workspace on the node's own pages. Expected: the message is there as a new record, with the name and the message.
9. By hand only: sign out, or open the page in a private window. Expected: the owner area does not show, the form shows, and a message can be sent the same way.
10. By hand only: press the set-up button a second time as the owner. Expected: the status still says ready, and there is still one form.
