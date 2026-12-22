# Step 35g: one wrong expectation in the new report test

`escapeMarkdown` puts a zero-width space (U+200B) after `#`, so that GitHub makes no reference of it. In
`test/report.test.ts`, "puts the section directly after Result per target, and only when a person is needed" expects the
label `[#3]`; expect `[#\u200b3](` followed by the address instead, written with the escape, not with the invisible
character. Change only that assertion. Do not run vitest. No commit or push.
