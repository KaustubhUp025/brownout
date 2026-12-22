# Step 35f: the report section "For a person"

When Brownout stops, the night report says "a human is needed", and the reason is spread over several sections. A person
should see in one place what broke, why Brownout stopped and what to do next. Lane A agreed to changes in `src/report/**`.

**You have about 9 minutes: write the first change within your first 8 requests, and save often.** Read
`src/report/facts.ts`, `src/report/document.ts`, `test/report.test.ts`, the `Diagnosis` type in
`src/crew/diagnoserWorkflow.ts` and `GuardCheck` in `src/guard/types.ts`.

1. **`src/report/forAPerson.ts`**, pure. From a `TargetResult` it gives nothing, or one entry per repo and base SHA. A target
   gets an entry when a job regressed on the new image and the night did not end with a Guard `pass` for it: the diagnosis
   needs a human or has no fix a recipe accepts, the migration stopped without a fix pull request, or the Guard said
   `review` or `block`. A target without a regression never gets one.
2. **An entry has these lines, all from the ledger or a result file:**
   - **What broke:** for each such job its name, the failed step, and the first evidence line of its diagnosis without the
     leading timestamp. Without an evidence line: "no log line recorded". Never a guess.
   - **Why Brownout stopped:** the diagnosis `reason`, the migration's reason, or for the Guard the ids of the checks that did
     not pass with their details, at most 5 and then "and N more".
   - **Next step,** by a fixed table and nothing else:
     - a fix pull request with Guard `review`: "Review and decide on <link>.";
     - a fix pull request with Guard `block`: "Do not merge <link> as it is; the failing checks are listed above.";
     - a surface with `run-step` items for a removed npm tool: "Suggested change, not tested: in `<file>:<line>`, call the
       project's own copy, for example `run: npx --no-install tsc`. The project must declare `typescript`. A later step may
       still fail." Give the example only when the declared line is exactly `run: <tool>` (with or without a leading `- `) and
       the tool is one plain word; else say only "call the project's own copy". Use the tool and package of the diagnosis;
     - otherwise: "A person must decide; Brownout has no tested suggestion."
   The suggestion is plain text in the report. Brownout never writes it to a file, a branch or a pull request.
3. **The document** gets the section `For a person` directly after `Result per target`, only when there is an entry. The
   Slack summary stays as it is. Everything goes through the same cleaning and escaping as the other sections: a diagnosis is
   untrusted text. A link is a link only when it is an `https://github.com/` address, as elsewhere in the report.

Tests: dba-master (review with a pull request, and the older `needsHuman` form without one), kiwi-js (`run-step`, `run: tsc`,
and a line `run: tsc && npm test`, which gets no example), EX-Installer (empty surface, no evidence line), motion-render
(Guard `block` with `runs`, `jobs_success` and `regression_fixed`), quote-selection (Guard `pass`: no entry), an unchanged
target, no section when nothing needs a person, and a diagnosis text with `<script>`, a Markdown link and an `@name`.
Existing report tests keep their assertions.

Touch no other file. Give every `.sort()` you add a compare function. Do not run vitest; you may run `npx tsc --noEmit`. No
commit or push.
