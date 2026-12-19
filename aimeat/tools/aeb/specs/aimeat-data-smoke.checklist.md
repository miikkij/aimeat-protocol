# aimeat-data: checklist for a check by hand

Sign in on the test node first. Open the app in two tabs of the same browser.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-data.js` from this node.
4. The page shows four checkboxes: Tent, Stove, Map, Torch.
5. Tick Tent in tab 1 and reload tab 1: Tent is still ticked.
6. Do not reload tab 2. Tick Stove in tab 2. Reload both tabs: Tent and Stove are both ticked. A page that saves its whole old copy loses Tent here.
7. Untick Tent in tab 1, do not reload tab 2, tick Map in tab 2, reload both: Tent is unticked, Stove and Map are ticked.
8. The record `packing.list` on the account is one object with the fields `tent`, `stove`, `map` and `torch`, each with `label` and `packed`.
9. Nothing of the list is kept in the browser's own storage: sign in on another browser and the same ticks show.
