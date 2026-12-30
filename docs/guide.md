# Debug an agent run

PromptParity starts your command, records the model traffic it sends through a local proxy and saves the process exit code. Each repetition gets a fresh process and its own recording. Later, `replay` launches the command again and answers matching requests from one recording.

[Offline demo](#try-the-billing-agent) · [Live runs](#capture-a-run) · [Replay](#replay-a-run) · [Model overrides](#try-another-model) · [Troubleshooting](#when-replay-stops) · [CI](#use-the-cli-in-ci) · [Older commands](#upgrading)

## Try the billing agent

From a clone of this repository, run `npx promptparity demo` with Node.js 22+. The [billing agent](../examples/billing/agent.js) handles two emails. The [fake provider](../examples/billing/provider.js) deliberately queues a second, ineligible refund on run two.

```text
8/8 calls matched · 0 provider requests
Recorded failed → now passed (exit 0)
```

The demo stops the provider, repeats the failed command and verifies a fix. The fix checks invoice age before settling the queue. The model already saw the same queue receipts, so all eight requests still match. The demo exits 0 only when both replays behave as expected.

To repeat either step, use the ID the demo prints.

```sh
npx promptparity replay run-2 -- node examples/billing/agent.js --queue
npx promptparity replay run-2 -- node examples/billing/agent.js --queue --check-policy
```

## Capture a run

**Use test data and isolated tools.** Both live runs and offline replays can send emails, change a database or issue refunds. Reset test state between runs. Mock external side effects and leave the model client connected to the proxy.

From your application directory, run `npm install --save-dev /path/to/promptparity` with the path to your local clone. For tested clients see the [compatibility matrix](compatibility.md).

```sh
npx promptparity run --max-calls 12 -- npm test
```

Use your usual model credentials. Everything after `--` is the command to execute. Use the smallest test that exercises the workflow. It must exit nonzero when the behavior you care about breaks. If it silently accepts an incorrect answer, PromptParity will too.

Once the test reaches the proxy, look for an intermittent failure.

```sh
npx promptparity run --repeat 5 --max-calls 60 --stop-on-failure -- npm test
```

- `--repeat` counts app executions. The default is one. Without `--stop-on-failure`, ordinary nonzero exits do not stop the batch. A signal or incomplete capture stops it.
- `--parallel N` runs N copies of the app at once. Use it only when runs don't share a database, port or file.
- With several runs, the terminal shows one mark per run instead of the app's output. The end of each run's output is saved in `.promptparity/runs/run-N-output.log`. Failures are grouped by the error line the app printed, so a clear message in your test makes the result easier to read.
- `--max-calls` caps forwarded requests across the whole batch. It includes parallel calls, SDK retries and other models in the app. A run can need an unpredictable number of calls. Reaching the limit before finishing returns exit 2. Without this option there is no practical call limit.
- A call limit does not cap spending. Check token limits and provider prices. The summary totals reported usage and counts responses without usage separately. Missing usage does not imply a free request.
- The app’s original model and settings apply unless you override them. A provider error the app handles successfully can be part of a passing run.

## Inspect a recording

```sh
npx promptparity list --limit 10
npx promptparity list --status failed --json
npx promptparity inspect last-failed --open
```

IDs belong to the working directory. `last` selects the highest ID, even if incomplete. `last-failed` selects the most recent failed capture. Pin its ID before debugging. A passing replay leaves the original recording unchanged.

The list shows the newest 20 runs by default. Filter by `passed`, `failed` or `incomplete`. Inspection runs no app code. It writes a separate HTML report. Open the printed path or use `--open` with a desktop opener on macOS or Linux.

Choose a run from the header. Select a call to see its model, route, status and usage. Press `/` to search, Enter to select the first match, then ↑ or ↓ to move between calls. The inspector opens on a mismatch or provider issue first. Otherwise it selects the last tool request or final reply. Selection alone says nothing about the cause of a failure.

In a replay, the two rows above the calls line up each recorded request with its replay status. Select a segment to jump to that call. The inspector shows its position in the replay, which can differ for parallel requests.

Open **Replay command** and add your app command to copy the full invocation. The report omits app arguments because they may contain secrets. Tool names show what the model requested. Verify actual writes in your app.

**Private inspection.** Add `--reveal` to `inspect` or `replay` to embed original requests, forwarded requests, responses and available tool data in a new HTML file. Inspection with `--json --reveal` also prints the saved calls. A revealed replay can include the recorded and current values at the first difference. Anyone with the file can read them. Avoid shared terminals and CI logs.

Delete a recording with `npx promptparity delete run-17 --yes`. This removes the recording and its inspection and replay reports. It also removes the batch summary if this ID started the batch. Other batch summaries can retain metadata. An empty marker prevents ID reuse.

## Replay a run

Run the printed command from the same directory. Substitute the ID of a saved run.

```sh
npx promptparity replay run-17 -- npm test
```

Replay uses the original app request to find a response. For example, if you recorded with `--model replacement`, keep the app configured for its original model during replay. The saved replacement’s tool IDs and wording naturally enter the next turn.

## Verify a fix

A replay creates its own private report. It compares the recorded exit with the new exit and shows which requests matched in arrival order. Provider timings and token usage belong to the original capture.

If a billing app rejects an ineligible refund **before** reporting the result to the model, the next request may say “declined” where the recording said “refunded”. The previous reply no longer fits. Expect a local 409, exit 2 and a highlighted tool result. Earlier requests matched. The rest of the workflow remains unverified. Capture a new run to exercise that branch.

Fix code that parses or handles the response, reset the fixture and run the same replay again. A pass means the command exited 0 and consumed the entire recording. If the fix changes a later request, skips a model call or adds one, capture a new live run. A changed prompt or tool definition also needs a new recording.

The proxy never sends a replay miss upstream. Your command still has network access. Hard-coded endpoints, clients that ignore the base URL variables and other tools can contact external services. Use network isolation if the whole process must stay offline.

## Try another model

Use a model available at the app’s current endpoint. A model override does not switch providers or translate protocols.

```sh
# All proxied calls use the replacement.
npx promptparity run --model NEW_MODEL --max-calls 12 -- node agent.js

# Change one route in a multi-model app.
npx promptparity run --from OLD_MODEL --model NEW_MODEL \
  --set temperature=null --set max_tokens=2000 --max-calls 20 -- node agent.js
```

`--from` selects the original model by exact ID. Other models still make live calls. A run with no match for `--from` is incomplete. Repeat `--set KEY=JSON` to override top-level settings. Use `null` to remove a setting. Quote string values as JSON, for example `--set 'reasoning_effort="low"'`.

The report separates the model the app specified, the ID sent to the endpoint and the ID returned in the response when available. A gateway can map both IDs to a different backend. Check its routing configuration before attributing results to a model. An HTTP 401 means the request was rejected. It provides no evidence about the model’s decisions.

### Run the example live

The billing agent uses Chat Completions. Set `OPENAI_BASE_URL` and `OPENAI_API_KEY` for a compatible route. From a clone of the repository, replace `MODEL_ID` with a model that supports tools. This command can incur charges.

```sh
npx promptparity run --model MODEL_ID --max-calls 12 -- node examples/billing/agent.js
```

Both email scenarios use the same prompt and tools as the demo. The live command never starts the fake provider. The application limits each email to six requests and sets `max_tokens` to 2,000. On December 30, 2026, we ran the example once with `claude-opus-5-6` at Anthropic’s [OpenAI-compatible endpoint](https://platform.claude.com/docs/en/api/openai-sdk). It refunded only the eligible invoice. The run used seven calls, 5,510 input tokens and 495 output tokens. Ten offline replays of that recording matched all seven calls and passed. Only the original execution tested the live model. One run cannot establish a failure rate.

## When replay stops

The proxy checks the API route, query, supported version and beta headers, and the entire original JSON body. Object key order and whitespace outside JSON strings do not matter. A mismatch returns HTTP 409 locally and makes the result incomplete, even if the app ignores it. The CLI prints the first differing field against a pending request without printing its value.

| Symptom | What to check |
| --- | --- |
| Zero calls recorded | A mocked model, hard-coded endpoint or client that ignores the SDK base URL bypasses capture. Run an integration test that reaches the model. |
| Changing timestamps or random IDs | Freeze the clock and seed generated values in your test. Tool IDs returned by the recorded model already replay unchanged. |
| Different message content | Restore the same test data. Sort unstable tool results and reset the database or fixture before each run. |
| Different tool definition or prompt | Record a new live run. Never loosen matching to force an old reply into a new conversation. |
| Parallel calls | Distinct requests match independently. Identical requests consume responses in recorded request order. Serialize indistinguishable calls if their ordering matters. Replay cannot reproduce thread scheduling. |
| An extra or unused request | Check retries, tool state and control flow. A different call count means the new execution diverged. |
| Provider error or broken stream | Replay preserves the HTTP error or partial response and connection failure. It does not reproduce network timing or TCP packet boundaries. |
| A command crashes | Completed model calls survive the child process exiting. An incomplete or damaged recording cannot be replayed. Killing the recorder itself can lose the active run. |

## Supported traffic and privacy

The child inherits your environment with temporary loopback URLs for `OPENAI_BASE_URL` and `ANTHROPIC_BASE_URL`. Live traffic goes to the original bases or the standard provider endpoints. Use HTTPS or loopback HTTP. Keep credentials out of URLs. Replay substitutes dummy provider credentials.

Supported POST routes are OpenAI-compatible Chat Completions and Responses, and Anthropic Messages. Use UTF-8 JSON requests with a model ID. The proxy captures JSON and event-stream responses, including 400s, 429s and interrupted connections. Request and response bodies are limited to 32 MiB each. The upstream timeout is 120 seconds. Custom transports, WebSockets and operations outside the proxy are outside the recording.

Each run writes `.promptparity/runs/run-N.json`. A batch report uses the first run’s ID, for example `run-3-report.html`. Run IDs increase within the current directory. The recorder creates Git ignore files and restricts new recordings and reports to the owner on Unix.

- Treat recordings as private. They include original and forwarded request bodies, model responses, tool results and error bodies. The proxy omits authorization headers and rejects recognized credentials in captured data. Keep secrets out of messages, command arguments and tool results. Secret detection cannot recognize every private value.
- Reports and CLI JSON include model IDs, endpoint origins, tool names and usage. PromptParity removes lines with recognized credentials from saved app logs and grouped failures. Direct app output passes through unfiltered. Keep secrets out of logs. Avoid uploading recordings or raw logs to CI artifacts.
- Only replay trusted files. The integrity check catches accidental damage. It cannot authenticate whoever created a recording.

## Use with Codex or Claude Code

Run `npx promptparity skill codex` or `npx promptparity skill claude` in your project. Then ask your coding agent:

> Use PromptParity to inspect my last failed run. Reproduce it with `npm test`, fix the handler and replay it. Tell me how many calls matched. Make no live model calls.

## Use the CLI in CI

Install PromptParity from a pinned checkout. Restore a trusted recording into the job’s private `.promptparity/runs/` directory. Use a test environment and a command that resets state. Keep untrusted pull requests away from private recordings.

```sh
npx promptparity replay run-17 --json -- npm test > result.json
```

`--json` writes one result to stdout. Warnings go to stderr. Child output goes to stderr for sequential runs and to per-run logs for parallel runs. Capture stdout even when the process fails. Inspect `exitCode` and `summary.verdict`. Setup errors have `error` and `exitCode`.

| Exit | Meaning |
| --- | --- |
| 0 | The command passed with complete coverage. |
| 1 | At least one command failed. Read the app exit code or signal. |
| 2 | Setup, capture, coverage or budget prevented a conclusion. |

For `run`, inspect `runs[].id`, `app`, `steps`, `problem`, `summary.unknownUsage`, `exhausted` and `files.html`. For `replay`, inspect `recorded`, `app`, `summary.matched` and `mismatch`. A replay also includes `originalApp`, `outcome`, `order`, `hint` and `files.html`. Outcomes are `still-passing`, `still-failing`, `now-passing`, `now-failing`, `diverged` or `incomplete`. For divergence inspect `mismatch.kind`, `field`, `expected` and `received` when present. Both divergence and incomplete replay return 2. A matching failure exit alone cannot prove the root cause stayed the same. Check the app’s diagnostic too.

## Upgrading

| Previous workflow | Current command |
| --- | --- |
| `record -- COMMAND` | `run -- COMMAND` saves each execution separately. |
| `verify`, `--isolate`, `--swap`, `--after` | Capture a complete live run and use `replay RUN_ID -- COMMAND` before and after a code change. Individual answer substitution is retired from the CLI. |
| `replay FILE --candidate MODEL` | [`compare FILE --candidate MODEL`](comparisons.md) still compares individual requests. Old JSONL recordings and saved answer pairs belong here. |
| `review`, `init`, suite files and GitHub Action | [Independent request comparisons](comparisons.md) retain optional checks and evidence reports. |
| `audit` | [Compare requested actions to backend records](audit.md). Run `npm run audit:demo` in a clone of the repository for the ticket example. |
