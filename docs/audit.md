# Audit agent actions

Start with a question the destination can answer. To check whether a ticket exists, read the ticket store. To check whether someone accepted it, read acknowledgements. A tool response alone can miss a write that committed just before a timeout.

## Run the sample

From a clone of [the repository](https://github.com/ritiksahni/promptparity) with Node.js 22+, run the audit on two synthetic exports.

```sh
npx promptparity audit examples/tickets/requests.jsonl examples/tickets/tickets.json \
  --map examples/tickets/map.json --out .promptparity/tickets
```

This command exits 1 for three findings. Open `.promptparity/tickets/index.html` and expand a row to see the backend IDs and source rows. The filter starts on findings. Choose **All actions** to examine matches.

## Choose a key

Use a stable identifier for one logical operation. A retry should keep the key. Two legitimate tickets in one conversation need separate keys. Scope IDs by tenant or audit one tenant at a time.

If you have no shared ID, generate one when the app accepts the job. Persist it with the request and pass it to the destination as an external reference. Store or query that reference alongside the destination's own ID. If the destination supports idempotency keys, use the same operation ID for retries.

Wait for the processing window to close. Export both sides for the same population, including delayed writes. Retain every distinct backend ID. Filtering the destination to known keys hides unexpected writes.

## Default format

Each file can contain a JSON array or one JSON object per nonblank line. Row numbers start at 1 and skip blank lines.

`requests.jsonl` records the intent before the worker runs.

```json
{"action":"create_ticket","key":"esc-102"}
```

`tickets.jsonl` records the committed tickets.

```jsonl
{"action":"create_ticket","key":"esc-102","id":"T-402"}
{"action":"create_ticket","key":"esc-102","id":"T-403"}
```

```sh
npx promptparity audit requests.jsonl tickets.jsonl --json
```

The pair `(action, key)` identifies a request. The pair `(action, id)` identifies a committed record. IDs accept nonempty strings or safe integers. Numeric IDs are converted to strings. Export large identifiers as strings.

Repeated requests with the same key count once. Two observations of `T-402` count once. Adding `T-403` produces a duplicate. Use a distinct key for each expected record in a batch.

## Map existing exports

Use `--map map.json` to read existing field names. This [example](../examples/tickets/map.json) joins [queue events](../examples/tickets/requests.jsonl) to [tickets](../examples/tickets/tickets.json).

```json
{
  "action": "create_ticket",
  "intents": { "where": { "event": "ticket.requested" }, "key": "job.id" },
  "receipts": { "key": "external_id", "id": "ticket_id" },
  "compare": { "queue": "team" }
}
```

- A top-level `action` sets one action for both files. For mixed actions, omit it and use an `action` field path on each side. Unspecified paths default to `action`, `key` and `id`.
- Paths follow nested object properties separated by dots. Rename literal dotted keys or flatten arrays before exporting.
- Optional `where` filters on either side require every listed field to equal the given value. A filter that excludes every row of a nonempty file stops the audit. Check selected counts in `sources`.
- Optional `compare` pairs intent paths with receipt paths. It compares strings, numbers and booleans without coercion. Missing or null fields stop the audit. Reports name differing intent fields and omit their values.
- Use `[]` for a deliberately empty export. Blank files and two empty exports stop the audit. Both exports must fit in memory.

## Interpret results

| Result | Meaning |
| --- | --- |
| `ambiguous` | One record ID appears under multiple keys, or repeated observations disagree on compared fields. |
| `duplicate` | Multiple distinct record IDs for one key. Inspect all records. |
| `unexpected` | A backend record has no matching request. Check the export window. |
| `missing` | No receipt for this request. Check the queue and destination before considering a retry. |
| `mismatch` | One receipt exists and a compared field differs. |
| `matched` | One distinct receipt matches the key and all selected fields. |

Each action gets the first applicable status above. Check `intentRows`, `receipts[].rows`, `receipts[].differences` and `conflicts` for supporting evidence. The audit never modifies backend records or replays operations.

## Use in a test

Install it with `npm install --save-dev promptparity`. Import the function from JavaScript or TypeScript. In an integration test, load the second array from your test database after your worker has drained the queue.

```js
import assert from 'node:assert/strict';
import { audit } from 'promptparity';

const requested = [{ jobId: 'esc-102', queue: 'security' }];
const stored = [{ external_id: 'esc-102', ticket_id: 'T-402', team: 'security' }];
const report = audit(requested, stored, {
  action: 'create_ticket',
  intents: { key: 'jobId' },
  receipts: { key: 'external_id', id: 'ticket_id' },
  compare: { queue: 'team' }
});
assert.deepEqual(report.results.filter(r => r.status !== 'matched'), []);
```

The library runs synchronously and throws on invalid input. See the [worker](../examples/tickets/worker.js) and [tests](../test/audit.test.js) for a retry after a lost response.

## CI and privacy

Run this step after your integration tests export the two files. Install `promptparity` as a development dependency first.

```yaml
- name: Check ticket writes
  run: npx promptparity audit requests.jsonl tickets.json --map map.json --json > audit-result.json
```

The shell preserves the exit code. Exit 0 means all matched, 1 means review and 2 means the audit could not complete. Parse stdout even on failure. A setup error has `error` and `exitCode`. Disregard old reports on exit 2. The existing repository Action runs model comparisons. Use the CLI for action audits.

By default the CLI writes only to stdout. `--out DIR` saves `audit.json` and a standalone `index.html`. Use a dedicated, ignored directory. Output includes action names, keys, backend IDs, source row numbers and field names. Use opaque identifiers. Keep raw exports and reports out of public logs and artifacts.
