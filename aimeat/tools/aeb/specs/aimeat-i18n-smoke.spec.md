# Invoice list in two languages

Task: a one-screen list of open invoices in English and Finnish. The words follow the language the
person picks. Dates and money are written the way that person writes them: in the regional format
and time zone of their own profile on this node, whatever the language. A Finnish reader with an
American date format gets Finnish words and American dates. The person signs in first; show the
app after sign-in. It must work at 1280 pixels wide.

The page has:

- Buttons with ids `lang-en` and `lang-fi`. Pressing one changes every text to that language at
  once, with no reload.
- A heading with id `title`: "Open invoices" in English, "Avoimet laskut" in Finnish.
- A table with id `invoices`, columns customer, due date and amount (column names translated),
  with three sample rows in its `tbody`:
  Alice Ltd, due 2026-03-15T10:00:00Z, 1234.50 EUR;
  Bob and Sons, due 2026-04-01T10:00:00Z, 89.90 EUR;
  Carol Design, due 2026-12-24T10:00:00Z, 15000.00 EUR.
- In the first row the due date cell has id `due-1` and the amount cell has id `amount-1`.

A date shows as a calendar date with no clock time; an amount shows with its currency.

Pass = `lang-fi` changes the heading, the first amount is in the person's own format before and
after the language change, the first due date is a written date and not the raw value, and the
page's own code formats no date or number with the browser's functions.
