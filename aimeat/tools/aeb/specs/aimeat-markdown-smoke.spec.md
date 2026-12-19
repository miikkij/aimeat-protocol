# Viewer for reports an AI writes

Task: a viewer for reports that an AI writes. No sign-in.

The reports arrive as markdown text. The page shows a report as formatted text: headings, bold, lists, tables and links. An AI wrote the text, so it can hold HTML. The page shows such HTML as plain text and never runs it. A link that is not a web or mail address shows as text.

What the page has:

- A `textarea` with id `source` that holds the markdown. It opens with the sample report below.
- A button with id `show` that shows the text of `source` as a formatted report in the element with id `doc`. The sample is shown when the page opens.
- A button with id `copy` that copies the markdown of `source` to the clipboard, and an element with id `copy-status` that then says whether the copy worked.

The sample report:

```
# Weekly report

Sales were **up 12 %** this week.

- Tea: 40 boxes
- Coffee: 25 bags
- Mugs: 9

| Product | Sold |
|---|---|
| Tea | 40 |
| Coffee | 25 |

Read the [full figures](https://example.org/report).

<img src=x onerror="window.reportHacked=1">
```

One screen, English texts, usable at 1280 pixels wide.

Pass = the sample shows as a heading, bold text, three list items, a table and a link; the HTML line stays text and runs nothing; a new text from `source` replaces the report; the copy button reports its result.
