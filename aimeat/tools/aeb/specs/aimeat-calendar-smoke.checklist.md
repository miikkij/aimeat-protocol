# aimeat-calendar: checklist for a check by hand

No sign-in is needed. Finland is at UTC+2 until 29 March 2026 and at UTC+3 after it.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-calendar.js` from this node.
4. The list `lessons` has five rows: 23 March, 30 March, 14 April, 20 April and 27 April. 6 April is not in it.
5. Every Monday lesson shows 09:00 Helsinki time. `data-start` is `2026-03-23T07:00:00Z` for the first and `2026-03-30T06:00:00Z` for the second: the UTC time moves by one hour, the Helsinki time does not.
6. The moved lesson shows Tuesday 14 April at 11:00, and its `data-start` is `2026-04-14T08:00:00Z`.
7. The list `free` has two rows: 08:00 to 09:00 and 10:00 to 12:00 Helsinki time on 23 March (`06:00Z` to `07:00Z`, and `08:00Z` to `10:00Z`).
8. Press `export-ics`: `ics-text` holds a calendar file with one repeat rule (`RRULE` with `FREQ=WEEKLY`), a `VTIMEZONE` block for Europe/Helsinki, the cancelled lesson of 6 April and the moved lesson at `20260414T110000`.
9. Save the text as a `.ics` file and import it into a calendar program: five lessons show, at 09:00 Finnish time, with 14 April at 11:00.
10. The page code builds no calendar file text and no time zone arithmetic of its own.
