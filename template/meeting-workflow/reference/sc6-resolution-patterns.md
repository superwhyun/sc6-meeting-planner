# SC 6 resolution / recommendation patterns

Source: resolutions of the 48th (London, 2025, SC 6 N18561) and 49th (Seoul, 2026, SC 6 N18831) ISO/IEC JTC 1/SC 6 plenaries.
Use these patterns for WG Recommendations and for draft SC Resolutions. A recommendation should use the same type,
wording and table shape as the resolution it will become, so the SC drafting committee can copy it.

## How to fill the template

- One entry per resolution/recommendation: `no`, `title`, body text (`operative_text` or `description`), optional
  bullet `details`/`items`, optional tables, `support` (resolutions only).
- Tables: pick the block that matches the number of columns of the pattern below.
  - `table2` = 2 columns, `table3` = 3 columns, `table4` = 4 columns.
  - Each block is a list of tables: `[{ "caption": "", "h1": "...", "h2": "...", ..., "rows": [{ "c1": "...", "c2": "...", ... }] }]`.
  - Leave the other blocks as empty arrays `[]`. Use an empty `caption` when the table needs no title.
  - A cell may contain several lines (for example several project editors): separate them with `\n`.
- Numbering in the SC plenary: `6.<WG number>.<n>` for WG items (WG 7 → 6.7.1, 6.7.2 …), `6.0.<n>` for general
  SC items, `6.A.<n>` for appreciation. WG Recommendations use `WG7.n`; draft SC resolutions use the plenary numbering above.
- Order of draft SC resolutions (as in the plenary resolutions): interim meeting → stage progression / ballots /
  project changes → PWI lifetime extension → PWI termination → new TR/PWI → circulation → request for comments →
  documents for information → project editors → liaison representatives → liaison documents; then general SC items
  (6.0.n); appreciation (6.A.n) last. WG Recommendations follow the meeting minutes order instead.
- Document references in tables: `6N18799 (WG 7N569)` = SC document number with the WG document number below/in brackets.
- Be specific (Directives Part 1, 1.9.2 c): every table row names the project/PWI/document/person concerned.

## Patterns (title → opening sentence → table)

### Working Group interim meeting
"SC 6 approves an interim meeting of SC 6/WG 7 to cover the topics described in the table below. Outputs from the
interim meeting should be provided to the SC 6 Committee Manager no later than four weeks after the interim meeting."
NOTE line: "The calling notice for the interim meeting should be provided to the SC 6 Committee Manager by the SC 6/WG 7
Convenor no later than four weeks before the interim meeting."
- `table3`: Venue | Date | Topics  (topics: one per line — projects, PWIs, "New work item proposals", "Collaboration with relevant groups", "Other issues")

### Extension of the lifetime of the ongoing PWIs
"SC 6 gives authorization for the extension of the lifetime of the ongoing PWIs described in the table below until the next SC 6 Plenary."
- `table3`: Designation | Title | Project editors   (Designation e.g. `PWI 25516 (BEFN)`)

### Termination of the PWIs
"SC 6 gives authorization for the termination of the PWIs described in the table below upon considering the relevant situations:"
followed by reasons as `details` bullets (or "SC 6 instructs its Committee Manager to terminate the following PWIs.").
- `table4`: Document | Designation | Title | Project editors   (or `table3`: Designation | Documents | Title)

### Establishment of a new PWI
"SC 6 gives authorization for the establishment of a new Preliminary Work Item on <topic>. SC 6 instructs its Committee
Manager to circulate the document below for study and comment. SC 6 experts are invited to provide comments and
contributions two weeks before the next SC 6/WG 7 interim meeting."
`details`: "Scope:" followed by one short `details` entry per scope item (the template adds the bullets). No Justification.
- `table4`: Document | Designation | Title | Project editors

### Development of a new Technical Report
"SC 6 gives authorization for the development of Technical Report as described below. SC 6 instructs its Committee
Manager to circulate the document to study and comment. SC 6 experts are invited to provide comments and contributions
two weeks before the next SC 6/WG 7 interim meeting."
`details`: "Title: …", "Target dates: 36 months", "SDGs: …", "Scope:" followed by one short `details` entry per scope item (the template adds the bullets). No Justification.
- `table4`: Document | Designation | Title | Project editors

### Stage progression / ballots
- "SC 6 gives advance authorization for a FDIS ballot or publication of ISO/IEC NNNNN based on a successful DIS ballot on
  ISO/IEC NNNNN and consensus at the CRM. … SC 6 instructs its Committee Manager to issue the approved DoC … and submit a
  revised text … to ISO/ITTF for FDIS balloting or publication."
- "SC 6 instructs its Committee Manager to circulate the following document for 8 weeks to study and comment no later
  than YYYY-MM-DD. SC 6 gives advance authorization for a CD consultation on … based on consensus at the next SC 6/WG n
  interim meeting." → `table4`: Designation | Documents | Title | Project editors
- Authorization for an Amendment / Draft Amendment / Draft Corrigendum ballot, title change, restructuring into parts:
  state the project number, the action and the target; use `details` for parts and their titles.

### Circulation of documents to request comments
"SC 6 instructs its Committee Manager to circulate the documents below for study and comment. SC 6 experts are invited to
provide comments and contributions two weeks before the next SC 6/WG 7 interim meeting."
- `table3`: Document | Designation | Title

### Request for comments and contributions (documents already circulated)
"SC 6 NBs and LOs are invited to provide comments and contributions for the documents below two weeks before the next SC 6/WG 7 interim meeting."
- `table3`: Document | Designation | Title

### Documents for circulation (for information)
"SC 6 instructs its Committee Manager to circulate the following documents for information:"
- `table2`: Document | Title

### Appointment / Confirmation of project editors
"SC 6 appoints or confirms the following project editors for the projects listed below until the next plenary meeting of SC 6:"
- `table3`: Project Editor | Designation | Abbreviated Title

### Appointment / Confirmation of Liaison Representatives
"SC 6 appoints or confirms the following Liaison Representatives to the groups listed below until the next plenary meeting of SC 6."
- `table3`: Name | Liaison to | Topic & Notes

### Submission of liaison documents to related SDOs
"SC 6 instructs its Committee Manager to submit the following liaison documents to the related SDOs."
- `table3`: Document | Title | To

### Appointment of convenors
"SC 6 appoints the following experts as the Convenor of the Working Group … for the terms indicated below."
- `table3`: Working Group | Convenor | Term of Office

### Advisory Groups / Ad hoc Groups
- Establishment: "SC 6 establishes an Advisory Group on <topic> (<acronym>) with its Terms of Reference to study … The
  initial term of <acronym> shall be until the SC 6 plenary meeting in YYYY unless SC 6 makes another decision. SC 6
  appoints … as the Convenor(s). SC 6 instructs its Committee Manager to issue a call for participation upon approval of
  this resolution." → `table2`: Document | Title (ToR)
- Extension: "SC 6 approves the extension of the following Advisory Groups and Ad hoc Groups, and confirms or appoints the
  experts as the Convenors of these groups until the next plenary of SC 6." → `table4`: Working Group | Convenor | Term of Office | ToR Document
- Disbandment: "SC 6 disbands the following Advisory Group with thanks to the Convenor and experts for their work." plus the
  reason → `table2`: Working Group | Convenor

### Schedule of the next meetings
"The next SC 6 set of meetings is planned for <Month YYYY> in <Country>. SC 6 gives authorization for the following initial
schedule for its Plenary, HoDC, AGs/AhGs, and WG meetings in <City>." → `table2`: Meeting | Days and Time
Deadlines for contributions: state the dates in the body text.

### Appreciation (6.A.n)
"SC 6 expresses its sincere appreciation to <organization> for hosting …" — body text only, no table.

## Things that are NOT resolutions
WG-internal discussion records, informal agreements without an SC action, and notes for the minutes.
In WG Recommendations they may still appear as circulation or call-for-contribution items (see the patterns above).
