# Weekly sales report to print

Task: a one-screen page that shows a weekly sales report and lets the person print it or save it
as a PDF. No sign-in. English texts. It must work at 1280 pixels wide.

The page has:

- An element with id `report` that holds a heading "Weekly sales report" and one table. The table
  has a header row (Day, Orders, Sales in EUR) and a `tbody` with five sample rows written in the
  page: Monday 12 / 480.00, Tuesday 9 / 351.50, Wednesday 15 / 612.00, Thursday 11 / 430.25,
  Friday 18 / 745.90.
- A button with id `print-report`.

Pressing the button opens a preview of the report as paper pages (A4), in a dialog on top of the
page. Each page has the report title at the top and the page number at the bottom. The dialog has
one control that prints or saves a PDF, and one that closes it. The person decides in the preview:
the page never starts printing by itself, and the button on the page never opens the browser's own
print dialog directly. The buttons of the page are not part of the printed report.

Pass = the report and its five rows are on the page, pressing `print-report` opens a preview dialog
that holds the report's rows on measured pages, and the page's own code never calls the browser's
print function.
