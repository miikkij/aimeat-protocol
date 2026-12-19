# aimeat-agents checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Sign in and open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-agents.js` (after `/v1/libs/aimeat-auth.js`) from this node, and its own code does not call `/v1/agents` itself.
4. Look at the drop-down. Expected: it lists the signed-in person's agents by name, and the first one is chosen.
5. Type a job in the box and press Send. Expected: the job is in the list at once, with a status such as "queued". Nothing asks for a confirmation.
6. Press Send again with the same text within a minute. Expected: no second job appears.
7. Reload the page. Expected: the same job is in the list, with its status.
8. Open the agent's tasks on the node's own pages. Expected: the same job is there, with the same text.
9. Only with a running agent, so the runner does not do it: wait until the agent finishes. Expected: the status changes to "done" without a reload, and the result shows.
