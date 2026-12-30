# Compare individual requests

Use `compare` to inspect changes to independent prompts. For multi-step agents, [run the whole app](guide.md). A per-request comparison keeps the original conversation history, even when the replacement would have taken a different path.

```sh
# From a clone of the PromptParity repository, compare saved replies offline.
npx promptparity compare examples/support-bot.json

# Preview the destination and request count for a live candidate.
npx promptparity compare examples/support-bot.json --candidate NEW_MODEL --dry-run
```

Pass a suite or a legacy JSONL recording. An old recording with only baseline replies needs a live candidate. To change just one route, use `--from OLD_MODEL`. Override a top-level setting with `--set max_tokens=2000` or remove it with `--set temperature=null`. These switches affect candidate requests. Keep one API per live comparison.

[Review](#review-patterns) · [Checks](#what-counts-as-a-regression) · [CI](#github-actions) · [Evidence](#review-the-evidence)

## Review patterns

Run `npx promptparity review` in a terminal. For automation, use `review --json`, then `review --fine ID`, `review --problem ID` or `review --reset ID`. Pass the report JSON path after `review` for another run.

| Pattern | What happens by default |
| --- | --- |
| Broke | Rejected calls and unusable responses are incomplete. Cutoffs, malformed tool arguments, unexpected refusals and invalid JSON block the comparison. |
| Acted differently | A change in tool name, argument or call count needs review. |
| Changed a value | A field was added, removed or changed. Review before accepting it. |
| Worded differently | Prose changes are advisory. Mark a pattern as a problem to block it. |

Only differences appear in the HTML list. Select a pattern to inspect affected calls. Use `--include-outputs` on a private run for the actual replies, tool names and JSON paths. The default report hides them.

Patterns are grouped by API, model pair and change. Field patterns use the path and value types. Array indices share a pattern. Prose edits for the same route share one pattern. Review all occurrences before accepting a broad pattern. **Fine** accepts a reviewable change. It cannot waive invalid output, failed checks or API errors. **Problem** blocks the pattern.

The CLI saves decisions in `promptparity.decisions.json`. Re-run the saved pairs offline to apply them. Share this file with CI or select another with `--decisions FILE`. HTML choices are drafts in the current browser when local storage is available. Choose **Save decisions**, then run `npx promptparity review --import DOWNLOADED_FILE` to merge them. A decision never rewrites past evidence.

## Optional rules

The remaining examples use files from a clone of [the repository](https://github.com/ritiksahni/promptparity). `npx promptparity init` creates a starter suite. For automation, [use the JSON interface](../AGENTS.md#read-the-result).

## Write a case

Start with a decision your code acts on. A review bot might read `decision` to decide whether to approve a pull request. If a PR removes a required response field, the bot must request changes.

Save this case as `review.json`.

```json
[
  {
    "id": "removed-api-field",
    "request": {
      "model": "pr-reviewer",
      "messages": [
        { "role": "system", "content": "Flag breaking API changes. Return JSON with decision set to approve or request_changes." },
        { "role": "user", "content": "This PR removes the required email field from GET /users/{id}." }
      ]
    },
    "baseline": { "model": "reviewer-v1", "content": "{\"decision\":\"request_changes\"}" },
    "candidate": { "model": "reviewer-v2", "content": "{\"decision\":\"approve\"}" },
    "checks": [
      { "type": "json", "path": "/decision", "equals": "request_changes", "label": "Flag removal of a required API field" }
    ]
  }
]
```

Run `npx promptparity review.json`. Both responses contain valid JSON, but only the baseline flags the breaking change. PromptParity blocks the switch. Change `approve` to `request_changes` in the candidate response and rerun to see the test pass.

### Use your own data

Replace the example with a sanitized request, the answers you observed, and the rules your app depends on. Synthetic answers test your checks. Only actual model responses tell you how a model behaved.

- Save a JSON array or one case per line in JSONL. Give each case a unique ID of up to 128 characters. Start with a letter or digit. Dots, underscores and hyphens are allowed after that.
- Put the conversation in `request.messages`. Include the tool definitions and parameters your app sends. The default format is Chat Completions with one choice.
- Each recording can be a full response or a compact object with `model`, `content` and optional `tool_calls`, `refusal` or `finish_reason`. Use the returned model ID. Encode structured content as a JSON string.
- Omit the recording for each side you intend to run live. Specify its model on the command line. Keep credentials out of the case file.

The [support bot suite](../examples/support-bot.json) shows how to check a one-word answer, a JSON value, a tool call and its arguments, and that no tool was called. Its answers came from live models.

### What counts as a regression?

Every check runs against both sides. If only the candidate fails, that's a **regression**. If both fail, the report calls out an **existing failure**. Either blocks the run. Fixes are reported separately and never cancel out regressions.

| Check | What must hold |
| --- | --- |
| `{"type":"json","path":"/decision","equals":"request_changes"}` | The JSON Pointer resolves and the value matches exactly, including its type. Omit `path` to compare the entire JSON value. |
| `{"type":"tool","name":"get_diff","arguments":{"repo":"api","pr":184}}` | Exactly one function call with matching name and arguments. Omit `arguments` to check just the name and a valid argument object. |
| `{"type":"no-tools"}` | No tool calls. The runner never executes a tool. |
| `{"type":"exact","value":"APPROVE"}` | Exact text, including whitespace. |
| `{"type":"contains","value":"src/users.ts"}` | The text contains the case-sensitive substring. |
| `{"type":"not-contains","value":"internal-only"}` | Nonempty text excludes the substring. |
| `{"type":"refusal"}` | The assistant set the structured `refusal` field. |
| `{"type":"model","oneOf":["build-1","build-2"]}` | The returned model ID is allowed. Useful when a router can fall back. |
| `{"type":"same"}` | Match the baseline's normalized content, ordered tool calls, refusal and finish reason. Ignores JSON key order, JSON formatting, call IDs, usage and model name. |

Omit `checks` for a behavior diff. Use `compare` to show patterns alongside explicit rules. Plain suite runs with checks on every case retain the original rule-based verdict. Add `{"type":"same"}` if you do need an identical answer. All cases also require a complete response and valid tool arguments. A truncated answer fails even if it contains the right words. Give checks a public-safe `label` so reviewers can understand a failure without seeing the underlying text.

## Run live

Each side defaults to recorded data. Supplying `--baseline` or `--candidate` sends that side's requests to its configured endpoint and ignores any recording for that side. Live calls send the request data to the selected server and may incur charges.

**Check your plan first.** These commands validate the suite and show the selected routes, endpoint origins and maximum number of requests. They make no calls, require no credentials and write no files.

```sh
npx promptparity examples/support-bot.json --candidate claude-haiku-5-5 --dry-run
npx promptparity examples/support-bot.json --baseline @request --candidate @request --repeat 3 --dry-run --json
```

The first plan previews 8 candidate requests, one per case. The second previews 8 baseline requests and 24 candidate requests. A successful plan does not check endpoint availability, model access or provider-specific options. Review the plan and configure credentials before removing `--dry-run`. The following live examples use placeholder model IDs and endpoints, which you should replace with your own.

```sh
# Test a candidate against a saved baseline after the old model shuts down.
npx promptparity examples/pass.json --candidate my-replacement

# Compare a production route with a self-hosted candidate over three trials.
BASELINE_BASE_URL=https://router.example.com/v1 \
CANDIDATE_BASE_URL=http://127.0.0.1:8000/v1 \
npx promptparity examples/pass.json --baseline @request --candidate local-v2 --repeat 3
```

| Setting | Meaning |
| --- | --- |
| `BASELINE_BASE_URL`, `CANDIDATE_BASE_URL` | Chat Completions defaults to `https://api.openai.com/v1`. The runner appends the API path. Use HTTPS, or HTTP on loopback. Redirects are disabled. |
| `BASELINE_API_KEY`, `CANDIDATE_API_KEY` | Optional credentials for each side. Provider defaults apply only to their own origins. |
| `--baseline MODEL`, `--candidate MODEL` | Fixed model ID or `@request` for each case's route. The report records both requested and returned IDs for live calls. A router may hide the actual backend. |
| `--repeat N` | One baseline per case and 1–20 sequential live candidate attempts against it. Every attempt must pass. Each call has a 60-second timeout. |

Use `candidateParams` for migration-specific changes. The runner overlays these top-level fields on the original request, removing keys set to `null`. It keeps `messages`, `stream` and `n` fixed. A literal CLI model overrides both model fields. With `@request`, `candidateParams.model` can select a different route for each case.

To repeat the support bot comparison, point the candidate at Anthropic's OpenAI-compatible endpoint. This makes 24 paid calls.

```sh
CANDIDATE_BASE_URL=https://api.anthropic.com/v1 \
CANDIDATE_API_KEY=$ANTHROPIC_API_KEY \
npx promptparity examples/support-bot.json --candidate claude-haiku-5-5 --repeat 3
```

The suite's `candidateParams` sets `temperature` to `null` because Claude Haiku 5.5 rejects `temperature: 0`. Add `"max_tokens": 2000` there to stop the answers being cut off. Model answers vary, so your results may differ.

### When a call fails

A rate limit (429) or a temporary server error (500, 502, 503, 504, 529) is retried up to twice. PromptParity follows the server's `Retry-After` header, but gives up if the wait is longer than 30 seconds. Timeouts and other errors are not retried.

When the provider explains an error, the CLI prints the explanation, for example `Candidate HTTP 400: temperature is deprecated for this model`. Provider explanations can quote your prompt. Reports and Action summaries use the status and may identify a known setting.

### Save a private comparison

```sh
npx promptparity examples/pass.json --candidate my-replacement --save-replay sample.replay.json
npx promptparity sample.replay.json
```

The saved comparison contains **full requests and raw responses**. It is written outside the report directory, with exclusive creation and owner-only permissions on Unix. Each repeated trial becomes its own case. Store replays privately and keep them out of CI artifacts. Pass the file to `compare` to evaluate those replies offline. Whole-run replay requires a run ID.

If some calls fail, the file keeps every answer that did arrive and leaves out the missing ones. PromptParity won't compare that file until you add the missing recordings or remove those cases, so a partial run can't pass by mistake.

## GitHub Actions

The Action reads review decisions from `promptparity.decisions.json` when present. Set its `decisions` input to choose another file. To reproduce an app failure, run the CLI with [`replay`](guide.md#replay-a-run) in an isolated CI job using trusted recordings.

For a first test in a clone of the PromptParity repository, save the workflow below as `.github/workflows/migration.yml`. It checks the passing fixture and uploads evidence even for blocked runs. The [project workflow](../.github/workflows/ci.yml) exercises both pass and failure paths.

**In another repository**, change `suite` to your file and replace `uses: ./` with `uses: ritiksahni/promptparity@<commit-sha>` using a full commit you trust. A private action requires [GitHub Actions repository access](https://docs.github.com/en/actions/how-tos/reuse-automations/share-across-private-repositories). If you already vendor the action in your checkout, use its relative directory instead.

```yaml
name: Model migration
on: [pull_request, workflow_dispatch]
permissions:
  contents: read
jobs:
  compare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - id: migration
        uses: ./
        with:
          suite: examples/pass.json
      - uses: actions/upload-artifact@v7
        if: always() && steps.migration.outputs.report-sha256 != ''
        with:
          name: migration-evidence
          path: migration-report/
          if-no-files-found: error
```

For a live run, set the `candidate` input and optionally `baseline` and `repeat`. Configure credentials with step-level `env` on a trusted workflow. Keep untrusted pull requests offline. The Action writes a job summary and exposes `verdict`, `regressions` and `report-sha256` even when the comparison blocks CI.

## Review the evidence

| Exit | Interpretation |
| --- | --- |
| `0` | All candidate requirements passed. |
| `1` | A check failed, a pattern needs review or a reviewer marked a problem. |
| `2` | Incomplete run or setup error. A timeout, invalid response or HTTP failure cannot establish behavior. The runner validates the suite structure before live requests. Each provider validates its own parameters. |

A comparison writes four files to `migration-report/`. Choose another directory with `--out` or the Action’s `out` input. It replaces its own earlier reports, but stops before making any calls if the directory has an `index.html` or other report file it didn't write. The legacy `npm run replay:demo` example writes to `migration-report/quickstart/`.

- `index.html` opens offline. Press `/` to search cases. **Needs attention** shows failures and errors. **Output changed** also shows rewrites that passed. Expand a case to inspect its checks.
- `report.json` contains the verdict, timestamps, GitHub commit when available, live or recorded modes, check outcomes, request and output hashes, and available latency and token counts.
- `junit.xml` gives CI one test per case and trial, separating failures from errors.
- `SHA256SUMS` identifies the three artifacts. Run `(cd migration-report && sha256sum -c SHA256SUMS)` and compare the JSON digest with the CI summary. Hashes detect changes relative to a trusted copy. They do not authenticate a model provider.

**Export** saves the full JSON or JUnit file from the HTML report, even offline. You can also print the visible cases or save them as a PDF. Filtering hides cases on screen. It never removes them from the HTML or the embedded files.

To inspect saved pairs locally, run `npx promptparity compare sample.replay.json --include-outputs`. The default report includes IDs, check labels and fingerprints. Use non-sensitive names. `--include-outputs` adds normalized responses to HTML and JSON for local debugging. Review those files before sharing. Comparisons do not execute tools. Commands launched by `run` and `replay` can execute tools.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `npx` cannot run PromptParity | Check `node --version` for v22 or newer. |
| Missing or invalid recording | Check the returned model and message shape. To use an endpoint for that side, add `--baseline MODEL` or `--candidate MODEL` with `--dry-run` first. |
| Exit 1 from `npm run demo` in the repository | This is expected. In the saved answers, the new model was cut off in two of the eight cases. The legacy `npm run replay:demo` example uses all three trials and an example app. |
| Every candidate call returns HTTP 400 | Read the explanation under the results. The new model may not accept a parameter your app sends. Remove it for the candidate by setting it to `null` in `candidateParams`. |
| Answers fail the completeness check | The model may have reached `max_tokens`. Models that think before answering can need a higher limit. |
| Exit 2 or missing report | Read the setup error first. Check file paths, the selected endpoint and credentials. If a response failed, review the incomplete report. An older report in the output directory may belong to a previous run. |
