# aimeat-ai: checklist for a check by hand

Sign in on the test node first. Its AI is a stand-in that answers with fixed text, so judge that an answer arrives, not what it says.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-ai.js` from this node.
4. The page's own code asks whether the person's AI can write text before it offers the button. Read the code for this: the sign-in pill sends its own request to `/v1/ai/capabilities`, so the network log does not show who asked.
5. `notes` holds the sample notes, `summary` is empty, and the button `summarise` can be pressed.
6. Press `summarise`: the button is disabled while the AI works, and the network log shows one request to `/v1/ai/complete` (or `/v1/ai/stream`), not two.
7. The answer shows in `summary` as plain text, and `answered-by` names a model.
8. The request body holds no `max_tokens`, and the page code holds no API key and no address of an outside AI service.
9. On an account with no AI provider: the button is disabled, and `ai-status` shows a sentence that says what to do and a link to the AI settings. (The test node cannot show this; check it on a node where the account has no provider.)
