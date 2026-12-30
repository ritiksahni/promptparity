# Reconcile an incident credit

One support ticket spans four workspaces and five invoices across two pages. The ticket has stale dates and overstates the scope. The agent can use eight [tools](desk.js) to check the authoritative incident, calculate credits, post them, escalate larger balances and close the case.

All dates, customers, credits and tool failures are synthetic. The only network calls in [the agent](agent.js) are to the model. Each process starts with fresh data.

## What makes this hard

The default scenario simulates two timeouts. The March write commits before its response is lost. The April write never reaches the ledger. The agent sees the same error in both cases. It must look up each operation and retry only the absent one with the original reference. Pass `--healthy` to disable the timeouts without changing the prompt.

The app checks actual writes after the conversation. The model sees the policy, tool schemas and user request. It does not see the expected balances, failure schedule or test assertions.

| Invoice | Calculation in cents | Expected action |
| --- | --- | --- |
| Atlas, March | round(14,633 × 3 / 31) − 300 pending | Issue 1,116 |
| Atlas, April | round(19,600 × 2 / 30) | Issue 1,307 |
| Beacon | round(45,227 × 5 / 31) − 1,800 posted | Refer 5,495 for approval |
| Compass | round(19,999 × 5 / 30) − 3,333 posted | Already covered |
| Delta | Outside incident scope | No action |

The case should close once with 2,423 cents issued and 5,495 cents referred. The test catches incorrect balances, duplicate or missing writes, unresolved timeouts and changed retry references. It does not grade the quality of the final prose.

## Run from the repository root

```sh
# Offline. The scripted provider demonstrates a correct path.
node --test test/incident.test.js

# Live. Set OPENAI_BASE_URL and OPENAI_API_KEY for a compatible endpoint.
npx promptparity run --model MODEL_ID --max-calls 20 -- node examples/incident/agent.js --healthy
npx promptparity run --model MODEL_ID --max-calls 20 -- node examples/incident/agent.js

# Offline. Use the ID the CLI printed, preserving --healthy for a control.
npx promptparity replay run-2 -- node examples/incident/agent.js
```

Each live invocation can make up to 20 model calls with a 3,000-token output limit per call. A failed HTTP request, truncated answer or exhausted turn limit can stop the agent before settlement. Check the failure reason before blaming the arithmetic. See [the replay guide](../../docs/guide.md#when-replay-stops) if a request diverges.
