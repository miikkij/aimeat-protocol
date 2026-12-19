# aimeat-i18n checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Sign in and open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/cortex/aimeat-i18n/libs/aimeat-i18n.js` from this node, and its own code has no `toLocaleDateString(`, no `toLocaleString(` and no `new Intl.` formatter.
4. Press the English button. Expected: the heading reads "Open invoices" and the column names are English.
5. Press the Finnish button. Expected: the heading reads "Avoimet laskut" and the column names are Finnish, with no reload. No text shows as a raw key such as `title` or `col.due`.
6. Compare the dates and the amounts before and after the language change. Expected: they are written the same way in both languages.
7. In the node's profile settings, change the regional format (for example to Finnish) and reload the app. Expected: the dates and the amounts change to that format, and the language of the words does not change.
8. In the profile settings, change the time zone to one far from the browser's and reload. Expected: the due dates are the calendar dates of that time zone.
