# Give a job to my own AI agent

Task: a one-screen page where a person hands a job to one of their own AI agents on this node and
sees what happens to it. The person signs in first; show the app after sign-in. English texts. It
must work at 1280 pixels wide.

The page has:

- A `select` with id `agent` that lists the person's own agents, read from the node: one `option`
  per agent with the agent's name as its value. The first agent is chosen at the start.
- A `textarea` with id `job`, empty at the start.
- A button with id `send`. It gives the job to the chosen agent at once, with no extra question.
- A list with id `tasks`: one `li` per job of the chosen agent, newest first, read from the node.
  Each `li` shows the job's text and has an attribute `data-status` with the status as the node
  names it (for example `queued`, `active`, `done`). A new job is in the list right after it was
  given, and its status follows the agent without a reload. A done job also shows what the agent
  delivered.

After a reload the list shows the same jobs. An agent that is not running leaves its job at
`queued`; that is a right state, not an error.

Pass = the person's agent is in `agent`, a job that was typed and sent is in `tasks` with a status
from the node, it is still there after a reload, and the node holds that job for the agent.
