# Build step 5m: fix two test inputs

Edit only `test/adversarial/adversarial.test.ts`, tests "19." and "20.". They pass `fixSurface` as
strings, but it takes objects, so they crash. Use
`{ path: "<file>", line: 1, declared: "test", kind: "run-step" }` for each entry. Change nothing else.
Do not run tests or the build. Do not commit. Stop after the edit.
