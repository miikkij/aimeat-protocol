/**
 * @file living/describe-data.js
 * @description GENERATED — do not edit. Every node type's summary, inputs, outputs, options,
 *   language-map fields, expression vocabulary and worked example, read out of the node modules'
 *   own JSDoc by tools/build-living-nodes.ts.
 *   `AIMEAT.living.describe(type)` answers from this, so what an AI reads at run time and what
 *   the source says are the same thing by construction. Run `pnpm build:living-nodes` after
 *   changing an @node / @inputs / @outputs / @options / @languages / @functions / @example line;
 *   `pnpm check:living-nodes` refuses a commit where the two have drifted.
 * @structure NODES: one entry per node type
 * @usage  import { NODES } from './describe-data.js';
 * @version-history
 *   v1.2.0 — 2026-09-06 — Generated: `functions` joins each entry.
 *   v1.1.0 — 2026-09-06 — Generated: `languages` joins each entry.
 *   v1.0.0 — 2026-09-05 — Generated (the living document, stage 1).
 */
export const NODES = {
  "binding": {
    summary: "One block prop on this screen reads one node.",
    inputs: ["from (the node whose output the prop takes)"],
    outputs: ["value — the same value, so the chain view can show where it went"],
    options: ["block (a layout block id)","prop (a prop path on that block, dots allowed)"],
    languages: [],
    functions: [],
    example: {"type":"binding","block":"dial","prop":"value","from":"t"},
    file: "nodes/binding.js",
  },
  "control": {
    summary: "A slider, switch, pick, number or text field bound to one value node.",
    inputs: ["target (the value node this control moves)"],
    outputs: ["value — what the target holds now, so a template can read the control by name"],
    options: ["kind=slider|toggle|pick|number|text|area (several lines of text)","label","options (for pick)","block (a section to put it in)"],
    languages: ["label","options[].label"],
    functions: [],
    example: {"type":"control","kind":"slider","target":"t","label":{"fi":"Lämpötila","en":"Temperature"},"block":"controls"},
    file: "nodes/control.js",
  },
  "decide": {
    summary: "Asks the decision model closed questions about a text and exposes the answers; can move a machine by its own events.",
    inputs: ["input (the node id whose text is judged, or a list of ids sent as named fields)","names (node ids or strings: the people the text may mention, removed before it leaves)"],
    outputs: ["value — \"\" before the first answer, then asking","moved","stayed","person","unavailable","failed","<question id> — the answer: a probability for yesNo, the option name for pickOne, the level for scale (\"\" until answered)","<question id>.confidence","<question id>.passed","pending — the event waiting for a person","reason — why it did not ask, in words","decision — the recorded decision id","review — \"refused\" when the node did not record the person's answer on the decision, else empty","removed — how many pieces of personal data were taken out of the text before it left (removed.person, removed.email, … per kind)"],
    options: ["questions { id: { yesNo, meaning? } | { pickOne, options } | { scale, levels } } (English)","thresholds { id: 0..1 } (the event question needs one)","gates (English: what the answer decides; required)","machine (a machine id)","event (the pickOne question whose options are that machine's events)","wait (ms the text must rest before asking; default 1500, floor 300)","subject","label","block (a section to draw it in)"],
    languages: ["label"],
    functions: [],
    example: {"type":"decide","input":"message","machine":"ticket","event":"next","gates":"which step the support ticket takes next","questions":{"next":{"pickOne":"Which step does this customer message call for?","options":{"URGENT":"The customer cannot work at all or loses money now.","RESOLVE":"The customer says the problem is solved.","NONE":"None of the steps above."}},"angry":{"yesNo":"The customer is angry or threatens to leave."}},"thresholds":{"next":0.7,"angry":0.8},"label":{"fi":"Viestin arvio","en":"Reading the message"},"block":"judge"},
    file: "nodes/decide.js",
  },
  "formula": {
    summary: "A spreadsheet expression over the other nodes, worked out with its units.",
    inputs: ["expr (an expression naming other nodes; it may hold a whole ROW of values, and every operation goes down one)"],
    outputs: ["value — the result, with its unit","tex — the same expression set as mathematics"],
    options: ["unit (convert the result, or name a plain one)","format (how the answer is printed: 1","\"int\"","\"unit\"","{ decimals, group, locale, style, currency, unit, prefix, suffix }; `locale: \"auto\"` writes the number in the page's language)","label","block (a section to print it in)"],
    languages: ["label"],
    functions: ["if(cond, a, b)","and","or","not","= <> < <= > >=","& joins text","+ - * / ^","min(xs) and max(xs) reduce a row to one value; min(a, b, …) and max(a, b, …) with two or more arguments go element by element, which is how a surplus is written: max(0, pv - load)","sum","avg","count","first","last","abs","sqrt","pow","exp","ln","log","log10","round(x, decimals)","floor","ceil","clamp(x, lo, hi)","convert(x, \"K\")","fraction(x) and percent(x), the two functions of the percentage rule","text","number","sin","cos","tan","asin","acos","atan","atan2(y, x)","deg(radians) and rad(degrees), because every angle in this language is in RADIANS","pi","ROWS — a list is an ordinary value and every operation above goes down one, a plain number repeating against it and two lists of different lengths refused by name: range(n)","range(from, to)","range(from, to, step), counted from the first and stopping BEFORE the last","map(xs, expr), where the element is `x` and its position `i`","fold(xs, start, expr), where what is being built is `acc`, answering with the last one","scan(xs, start, expr), the same step answering with EVERY accumulator INCLUDING the one it started from, so it is ONE LONGER than the list and a 24-hour battery gives 25 readings","cumsum(xs)","index(xs, i), counted from 0","at(xs, t), which reads BETWEEN two positions and stops at the ends","where(cond, a, b), the element-wise if"],
    example: {"type":"formula","expr":"t * 9/5 + 32","unit":"°F","format":1,"label":{"fi":"Fahrenheit","en":"Fahrenheit"},"block":"maths"},
    file: "nodes/formula.js",
  },
  "machine": {
    summary: "A statechart in XState's vocabulary; its output is the state it is in.",
    inputs: ["initial","states (nested allowed)","when (crossings that send events)"],
    outputs: ["value — the current state as a dotted path, e.g. \"hot\" or \"hot.rising\""],
    options: ["on { EVENT: { target, guard } }","entry","exit","after { ms: target }","block (a section to show it in)"],
    languages: ["label","the entry and exit assignments that write words"],
    functions: [],
    example: {"type":"machine","initial":"fine","states":{"cold":{"on":{"WARM":"fine"}},"fine":{"on":{"HOT":"hot","COLD":"cold"}},"hot":{"entry":{"note":{"fi":"\"jäähdytä\"","en":"\"cool it down\""}},"on":{"COOL":{"target":"fine","guard":"t < 30"}}}},"when":[{"expr":"t > 30","send":"HOT"},{"expr":"t < 30","send":"COOL"},{"expr":"t < 5","send":"COLD"}]},
    file: "nodes/machine-node.js",
  },
  "source": {
    summary: "A live value from a memory key or a URL, or a constant when the page cannot read one.",
    inputs: ["key (a memory key)","url (an address, read through the node's living-hooks extension)","path (a path inside the answer, dots and brackets)","raw (take the body itself as the value)","value (the fallback)"],
    outputs: ["value — what the key or the address holds now, with the node's unit on it","stale — the words a failed read left, empty while it is fresh"],
    options: ["unit","headers (sent with a url read; a value may name a secret of the owner's as {{secret:NAME}}, which the node puts in as the call leaves, so no key is written into the document)","every (seconds between reads of a url; the floor is 10)","format (how it is printed: 1","\"int\"","\"unit\"","an object; `locale: \"auto\"` writes the number in the page's language)","scope=own|public","owner (for a public read)","label"],
    languages: ["label"],
    functions: [],
    example: {"type":"source","url":"https://api.porssisahko.net/v1/latest-prices.json","path":"prices[0].price","every":900,"unit":"EUR/kWh","value":0.042,"label":{"fi":"Pörssihinta","en":"Spot price"}},
    file: "nodes/source.js",
  },
  "text": {
    summary: "A sentence over the graph: it changes when the numbers do.",
    inputs: ["template (with {{ node }}, {{ node | format }} and {{ if expr }}…{{ else }}…{{ end }})"],
    outputs: ["value — the rendered sentence"],
    options: ["block (a section to render it into)","label"],
    languages: ["template","label"],
    functions: [],
    example: {"type":"text","template":{"fi":"Lämpötila on {{ t | 1 }} °C, {{ if t > 30 }}liian kuuma{{ else }}hyvä{{ end }}.","en":"It is {{ t | 1 }} °C, {{ if t > 30 }}too hot{{ else }}fine{{ end }}."},"block":"note"},
    file: "nodes/text-node.js",
  },
  "trigger": {
    summary: "When a machine moves, the document tells somebody: a URL, or one of your own agents.",
    inputs: ["on (the machine id it watches, or { node, when } for a crossing that turns true)"],
    outputs: ["value — the time of the last delivery, empty before the first"],
    options: ["target { kind: \"url\", url, method, headers } or { kind: \"agent\", agent }","headers (sent with a url delivery; a value may name a secret of the owner's as {{secret:NAME}}, which the node puts in as the call leaves, so no key is written into the document)","enabled","include (\"all\", or a list of node ids whose rows then go whole)","label"],
    languages: ["label"],
    functions: [],
    example: {"type":"trigger","on":"phase","enabled":true,"target":{"kind":"url","url":"https://example.org/hook","method":"POST"},"include":"all","label":{"fi":"Kerro invertterille","en":"Tell the inverter"}},
    file: "nodes/trigger.js",
  },
  "value": {
    summary: "A named quantity: the writable ground the rest of the document stands on.",
    inputs: ["value (the quantity itself, a literal — never a reference)"],
    outputs: ["value — the number with its unit, or the text, truth or list it holds"],
    options: ["unit","min","max","step","format (how it is printed: 1","\"int\"","\"unit\"","an object; `locale: \"auto\"` writes the number in the page's language)","label"],
    languages: ["label"],
    functions: [],
    example: {"type":"value","value":22,"unit":"°C","min":-20,"max":40,"step":0.5,"format":1,"label":{"fi":"Lämpötila","en":"Temperature"}},
    file: "nodes/value.js",
  },
};
