# aimeat-organism: checklist for a check by hand

Sign in on the test node first. The test node has one person, so nothing here needs a second team member.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-organism.js` from this node.
4. On the first open the page asks nothing and `workspace-name` shows `Team tasks`.
5. On a node where the workspace did not exist before, the list `tasks` holds the three sample tasks, each with `data-status="published"`.
6. Type a title in `task-title` and press `add-task`: the task appears in the list with `data-status="published"`.
7. Reload: the same task is still in the list, and `workspace-name` is unchanged.
8. On the node, the person's team has exactly one workspace named `Team tasks` after two reloads, not two or three.
9. On the node, the new task is a published record of that workspace, not a record in the person's private memory.
