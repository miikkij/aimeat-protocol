# aimeat-print checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Open the page with the browser console open. Expected: no console error from the app.
3. Read the page source. Expected: it loads `/v1/libs/aimeat-print.js` from this node and no print or PDF script from another address.
4. Look at the page. Expected: the heading "Weekly sales report" and a table with five rows, Monday to Friday.
5. Press the print button. Expected: a preview dialog opens on top of the page. The browser's own print dialog does not open.
6. Look at the preview. Expected: the report is on a paper page with the title at the top and a page number at the bottom, and all five rows are there. The print button of the page is not in it.
7. Press the control that prints or saves a PDF. Expected: now the browser's print dialog opens, with the same pages.
8. Cancel the print dialog and close the preview. Expected: the preview goes away and the page is as before.
