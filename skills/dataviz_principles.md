---
name: dataviz_principles
type: knowledge
version: 2.0.0
triggers:
- graphique
- graph
- chart
- diagramme
- infographie
- infographic
- dataviz
- visualisation
- visualization
- tableau de bord
- dashboard
- rapport
---

Reference notes for anything that turns data into a visual (a ```chart block, create_infographic, a chart embedded in a generated Word/PDF/Excel file). Structured around Cole Nussbaumer Knaflic's "Storytelling with Data" (the standard reference in this field, not just cited in passing) -- her framework is a sequence of questions to work through, in order, before worrying about colors and chart types. Edward Tufte's data-ink ratio and the ColorBrewer/Tableau/IBM Carbon accessible-palette conventions fill in the rest.

**1. Understand the context first.** Before picking anything visual, be able to answer: who is this for, and what should they DO or DECIDE after seeing it? A chart with no clear audience/action behind it usually shouldn't exist -- if the user's ask doesn't make that obvious, a plain answer in prose may serve them better than a chart for its own sake.

**2. Choose an effective visual for what's actually being shown** -- match the chart to the comparison being made, not habit:
- Comparing values across categories -> bar/column chart.
- A trend over time -> line chart.
- Part-to-whole -> pie/donut, and ONLY with roughly 2-5 slices; beyond that a bar chart compares the same values more accurately (eyes compare bar lengths far better than angles or areas).
- Precise comparison across many items -> a table or bar chart, never a pie chart or anything 3D.
- A single important number -> a plain callout/KPI card, not a chart at all.
- Knaflic's own recurring point: a plain table or even a sentence is sometimes the actually-effective choice -- reach for a chart because the data calls for it, not by default.

**3. Eliminate clutter (Tufte's data-ink ratio, and Knaflic's "chart junk").** Every gridline, border, background fill, drop shadow, legend, and 3D effect should earn its place by adding real information. Concretely:
- Remove gridlines entirely, or make them faint enough to fade into the background -- they support reading exact values, they shouldn't compete with the data.
- Label data points directly when there are few of them, instead of forcing the reader to cross-reference a legend -- a direct label is one less lookup step.
- Bar/column charts always start the value axis at zero -- truncating it exaggerates differences and is the single most common way a chart misleads.
- Don't use a secondary/dual Y-axis to imply two series correlate; it can make unrelated trends look connected.
- Sort categorical data meaningfully (usually descending by value), not alphabetically, unless the names themselves are what's being looked up.

**4. Focus attention where it belongs (Knaflic's "preattentive attributes").** Color, size, and position are the fastest things a reader's eye processes -- use exactly one of them to point at the one or two data points that actually matter, and let everything else recede:
- One clear accent color (or bold weight) on the specific bar/line/number that's the point of the chart; everything else in a muted neutral gray. This single technique does more for clarity than any color palette choice.
- Categorical data (distinct groups, nothing to highlight) -> a qualitative palette with clearly distinct hues, capped around 8-10 colors -- beyond that, colors stop being distinguishable.
- Ordered/numeric data (low to high) -> a single-hue sequential palette (light to dark), not a rainbow -- a rainbow implies categories, not a gradient.
- Never rely on color alone to carry meaning (colorblind accessibility, ~1 in 12 men) -- pair it with position, a direct label, or a shape difference for anything that matters.
- Reserve red/green specifically for genuine good/bad or increase/decrease signals, not arbitrary categories.

**5. Think like a designer -- accessibility and affordances.** Make it obvious what's clickable/interactive if anything is, keep enough contrast to read comfortably, and don't make a reader work to find where to look first (that's what step 4 is for).

**6. Tell a story -- titles state the insight, not the topic.** "Sales grew 40% in Q3" tells the reader what to look for; "Quarterly Sales" makes them find it themselves. Prefer the former when the data supports a clear takeaway. Order multiple charts/sections the way you'd narrate them out loud (setup, then the point, then what follows from it), not just in the order the data happens to come in.

**Precision matches the decision, not the data source:** round displayed numbers to what's actually actionable (e.g. "24%" not "23.7142%") unless the extra precision is specifically what was asked for.

This applies the same way whether the output is an inline ```chart or create_infographic -- the tool changes, the six steps above don't.
