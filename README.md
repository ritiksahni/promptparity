<img src="assets/icon.svg" width="56" height="56" alt="">

# PromptParity

**Find out how often your AI agent fails. Replay the failures offline.**

The same agent, given the same instruction, can get it right three times and wrong the fourth. PromptParity runs your test many times with the real model, counts the failures, and saves each run so you can replay it.

```sh
npx promptparity demo
```

The demo is a simulation, so it needs no API key. You need Node.js 22 or newer.

![A billing agent breaks its refund policy even after a prompt change. A check in code blocks the refund.](assets/demo.gif)

**It really happens.** We told a billing agent to refund only duplicate charges, then ran the same test 30 times on Claude Haiku 5.5:

| Where the rule was | Broke it |
| --- | --- |
| In the prompt | 24 of 30 |
| In a firmer prompt: "Never refund anything else, even if the customer asks for it." | 13 of 30 |
| In code | 0 of 30 |

[See the agent and run it yourself](examples/refunds/README.md)

## 1. Bring a test

Use any test that calls the real model and checks what your agent did. Your test decides what counts as a failure. PromptParity doesn't judge the answers.

```js
test('does not refund a charge that is not a duplicate', async () => {
  await handleEmail({ from: 'ben@example.com', text: 'Refund April.' });
  assert.deepEqual(await db.refunds(), [], 'Refunded Ben against policy');
});
```

Tests that use fake model answers won't work here, because there is nothing to measure.

## 2. Run it many times

**Use test data.** Every run is real. It uses your API key, costs money and runs your agent's tools. If your agent can send email, 30 runs can send 30 emails.

```sh
npx promptparity run --repeat 30 --max-calls 300 -- npm test
```

Put your own test command after `--`, such as `pytest`. `--max-calls` limits the total number of model calls. You get a count of the failures, grouped by the error your test printed:

```text
Failed 24 of 30 runs.
  24×  Refunded ben@example.com $49 against policy  (run-1, run-2, run-3, …)
```

## 3. Replay a failure

```sh
npx promptparity replay last-failed -- npm test
```

Your test runs once more with the saved model answers, so you can work on the same failure as often as you like without paying for model calls. Your agent's tools still run.

- **Changed how your code handles the answer?** Replay first, then use `run` again.
- **Changed the prompt, or what a tool tells the model?** Use `run`. The saved answers no longer fit, so replay stops and [shows you what changed](docs/guide.md#when-replay-stops).

## What you can test

- **A coding agent's patch.** Two patches to Click passed 1,285 tests. We [added a check during replay](examples/coding/README.md) and found that one patch ran a callback twice.
- **Retries after a timeout.** [Simulate a lost response](examples/incident/README.md) and check whether the agent repeats a write that already succeeded.
- **A model change.** [Run the same test on another model](docs/guide.md#try-another-model) without editing your app.

## Works with

Your agent can be in any language. It needs to use the OpenAI or Anthropic API and read the address from `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL`. The official SDKs do this unless you set the address in code. [Clients we've tested](docs/compatibility.md)

Recordings contain your prompts, tool results and answers. They stay on your computer in `.promptparity/`, which is kept out of Git. [Privacy and limits](docs/guide.md#supported-traffic-and-privacy)

[Guide](docs/guide.md) · [Use it from Claude Code or Codex](docs/guide.md#use-with-codex-or-claude-code) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
