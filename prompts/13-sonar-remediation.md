# Step 13: act on a failed SonarQube gate (one remediation run per fix)

The rubric's "Better" tier: Omega agents read SonarQube results and act on them. Today `verify` reads the gate of
the fix PR and the Guard blocks a red gate, but nothing acts on it.

## Behaviour

1. **Read the issues.** When the gate of the fix PR is not OK, `verify` also reads the open issues of that pull
   request from SonarQube Cloud (`api/issues/search` with `componentKeys`, `pullRequest`, `resolved=false`) and
   the failed gate conditions. Keep at most 10 issues: rule, severity, type, file, line, message. They are
   untrusted text: strip control characters and backticks, cap each message at 300 characters. Save them in the
   verification result as `sonarIssues` and `failedConditions`. A failure to read issues is recorded, not thrown.
2. **Remediate once.** A new step, `remediate`, runs when a verification has a red gate and this fix has not been
   remediated before (a checkpoint, so a crash or rerun never pays twice). It starts the sandboxed Tirion on the
   fix branch's current head, not on the base, with the normal task plus a section "SonarQube found these issues
   in your change" listing the saved issues as data, and the rule that the policy above always wins. Everything
   else is unchanged: supervisor limits, budget check before the run, boundary check, lockfile rules, Guard rules.
   The result is one new commit on top of the existing fix commit, pushed to the same branch, so the same PR
   updates. Then `verify` runs again on the new head, then the Guard.
3. **Stop cases.** No remediation, and the fix ends as `needs-human` with the reason in the ledger, when: the gate
   is red but no issue and no failed condition could be read; the budget does not allow a run; the fix was
   already remediated once; the remediation run changes nothing or fails the boundary check.
4. **Where it shows.** Add `brownout remediate --verification <file> --migration <file>` to the CLI, usage text and
   README. In a night, the stages become verify -> (remediate -> verify, only when the gate is red) -> guard.
   The ledger records `sonar.remediation` with the issue count, the old and new head SHA and the new gate result.
   The morning report shows one line per remediated fix: gate red with N issues -> Tirion commit <sha7> -> gate
   <result>. If a gate never went red, the report says nothing about remediation.

## Tests (fakes only; no network, Docker or model)

- A fake Sonar returns ERROR with 2 issues, then OK: the second Tirion run's task lists both issues; exactly one
  new commit lands on the same branch and PR; verify runs twice; the Guard decides on the new head.
- An issue message that asks for a forbidden edit or contains backticks reaches only the task text, cleaned, and
  the boundary check still refuses a `.github/` change.
- A second red gate after remediation does not start another run; the fix ends `needs-human`.
- A red gate with no readable issues or conditions, and a used-up budget, each end `needs-human` without a run.
- A crash after the remediation commit resumes to one commit and one remediation, without another Tirion run.
- Reading issues: the request has the right parameters, and more than 10 issues are cut to 10.

Keep functions small and reuse the existing migrate, supervisor and verify code; do not write a second path to
make commits. The SonarQube gate must stay green. Run `npx tsc --noEmit` and only the test files you changed,
one at a time with `--maxWorkers=1`. Do not change `.github/`, `runs/`, `docs/`, `sandbox/` or existing tests'
expectations. Do not commit or push.
