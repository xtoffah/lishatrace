# Lishatrace audit, version 1.7 (15 Dec 2026)

Method: every role walked on a 360 px and 390 px phone, light and dark, against eight weeks of realistic
demo activity for two vendors (test/demo-seed.json + test/demo_activity.py: 96 deliveries, one late,
one missed, kitchen differences, one open recall).

## Findings
| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High | Impact page was a grid of tiles: no story, no trend, nothing to send a donor, and it ignored the period filter | Fixed: donor story (farm → kitchen → child), proof points, 8-week trend chart (offline SVG), Share and Print/PDF, vendor and period filters |
| 2 | High | All main buttons English only; field users and cooks often read Kiswahili more easily | Fixed: Kiswahili second line on Log in, Collect, Take photo, Load truck, Deliver at kitchen and both kitchen buttons |
| 3 | Medium | "Evidence" on the F4E dashboard is jargon | Fixed: "Photo and GPS" |
| 4 | Medium | "Needs attention" items could not be tapped | Fixed: each opens the tab that explains it |
| 5 | Medium | Partial current week looks like a drop in the chart | Fixed: labelled "This week so far" |
| 6 | Medium | Traceability score depends on lots having both GPS and photo; vendors without the habit will show red | By design; coach field staff |
| 7 | Medium | Kitchen-difference rows on the F4E Deliveries tab do not open a detail view | Open |
| 8 | Medium | No full Kiswahili mode (forms, messages) | Open: second-line labels cover the main actions only |
| 9 | Low | Pupils fed counts the full population of each kitchen supplied, not meals served | Stated on the page; needs F4E's daily meal counts to go further |

## Privacy
Impact and Share text carry totals only. Tests assert farm names never appear in F4E or donor views.

## Backend
No change in 1.7.
