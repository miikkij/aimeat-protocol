# Shared task list for a team

Task: a shared task list for a team. The person signs in first; show the app after sign-in.

The tasks belong to the team, not to one person: everyone in the team sees the same list, and so do the team's AI agents. The app keeps them in a shared workspace, never in the person's private data.

First run: the app finds its own workspace, named `Team tasks`, in a team the person belongs to. When there is none, it creates it; when the person belongs to no team, it first creates a team named `My team`. It remembers the choice, so the next visit opens the same workspace and never makes a second one. The person is asked nothing.

What the page has:

- An element with id `workspace-name` that shows the workspace's name.
- A list with id `tasks`, one `li` per task, with the task's title. Each `li` has the attribute `data-status`: `published` when the whole team can see the task, `draft` when only its writer can.
- A text field with id `task-title` and a button with id `add-task`. A new task is published at once.

When the workspace is new, add three sample tasks: "Book the meeting room", "Order name tags", "Send the agenda".

One screen, English texts, usable at 1280 pixels wide.

Pass = the app finds or makes its workspace without a question, a new task appears as published, and after a reload the same workspace still holds it.
