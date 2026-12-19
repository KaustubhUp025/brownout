# Build step 5k: absolute paths in three tests

Edit only `test/realRepo.test.ts`. The tests whose temp folders are named `real-repo-test-5-`,
`real-repo-test-6-` and `real-repo-test-7-` use `path.join(".brownout-state", ...)`. That makes the
bare remote's path relative, so `git push` from the clean clone cannot find it and the pre-receive
hook never runs.

Change those three lines to `path.resolve(".brownout-state", ...)`. Change nothing else. Do not run
any tests or the build. Do not commit. Stop after the edit.
