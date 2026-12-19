# Yoga course timetable

Task: a course timetable for a yoga teacher. No sign-in. Nothing is saved.

The course is written in the page: "Morning yoga", Mondays 09:00 to 10:00 Helsinki time, six lessons, the first on Monday 23 March 2026. Two exceptions: the lesson of 6 April is cancelled, and the lesson of 13 April is moved to Tuesday 14 April, 11:00 to 12:00. Summer time starts in Finland on 29 March 2026, and the lessons stay at 09:00 Helsinki time.

What the page has:

- A list with id `lessons`: one `li` per lesson that takes place, in time order. Each `li` shows the date and the Helsinki time, and has the attribute `data-start` with the start as a UTC time, for example `2026-03-23T07:00:00Z`.
- A list with id `free`: the free times of at least 30 minutes on Monday 23 March between 08:00 and 12:00 Helsinki time, when only the lesson is booked. One `li` each, with `data-start` and `data-end` as UTC times.
- A button with id `export-ics` and a `textarea` with id `ics-text`. The button writes the course into the textarea as a calendar file that another calendar can import: one repeating event with its repeat rule, its time zone and the two exceptions.

One screen, English texts, usable at 1280 pixels wide.

Pass = five lessons with the right UTC starts across the summer-time change, two free times, and a calendar file with the repeat rule, the time zone and both exceptions.
