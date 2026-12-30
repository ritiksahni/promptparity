# Can a coding agent fix a real Click bug?

[Click issue #2447](https://github.com/pallets/click/issues/2447) describes a transaction manager that can commit when a command raises an exception. This experiment asks a model to investigate and edit a snapshot of the Python project. The command passes only if a patch exists and the full suite passes with two additional upstream tests.

The agent starts from [the pre-fix revision](https://github.com/pallets/click/tree/16fe802a3f96c4c8fa3cd382f1a7577fda0c5321). It can search, read, edit Python source, run Python checks and run the existing tests. It gets a paraphrase of the original issue. After it finishes, the grader substitutes [the upstream test file](https://github.com/pallets/click/blob/7c7ec36354f49d1a092cb077fa4881ea4d70ba01/tests/test_context.py) and runs pytest. The grader never applies the upstream fix to the candidate. A public historical issue may already be familiar to a model.

## What happened

With 12,000 output tokens per call, Sonnet 5.6 and Opus 5.6 each produced a patch that passed 1,285 tests. Each patch committed a simulated transaction on success and rolled it back on error. Offline replay reproduced both patches byte for byte.

Then we added [one check](check_group.py) to the grader and replayed the same recordings. A subcommand handles an exception. Does the parent group run only once?

| Patch | Live calls | Callbacks during replay | Extra check |
| --- | ---: | --- | --- |
| Sonnet 5.6 | 7 | `group → update → group` | Failed |
| Opus 5.6 | 6 | `group → update` | Passed |

Click exited successfully in both cases. Sonnet’s patch let execution continue into the code for chained commands, which called the group again. The historical upstream fix also ran the group twice.

The duplicate callback reproduced on ten consecutive offline replays. All 70 requests matched. That measures replay consistency. We sampled each model only once at this token limit.

In earlier runs with a 3,000-token output limit, Sonnet stopped on call 5 and Opus on call 4. Both returned HTTP 200 with `finish_reason: "length"` before editing a file. Each cutoff reproduced ten times offline.

## Check the experiment offline

Use Linux, Node.js 22+, Docker, Git, tar and diff. Run from a clone of the PromptParity repository. Setup downloads Click, a pinned Python image and test dependencies into Docker and the ignored `.promptparity/coding/` directory.

```sh
sh examples/coding/prepare.sh
node examples/coding/check.js
```

The check needs no API key. It verifies three controls. The old suite passes 1,283 tests. The two additional tests fail on the original code. With the upstream fix, 1,285 tests pass. The Linux environment also has 21 skips and one expected failure.

## Record a coding run

Set `OPENAI_BASE_URL` and `OPENAI_API_KEY` for a compatible endpoint that supports tool calling. Only use a provider authorized to receive the public source and test output. This command makes up to 15 paid calls with an output limit of 12,000 tokens per call.

```sh
PP_PATCH=.promptparity/coding/candidate.patch \
npx promptparity run --model MODEL_ID --max-calls 15 --set max_tokens=12000 -- node examples/coding/agent.js
```

The agent edits a fresh temporary copy each time. Python runs as a non-root user inside network-disabled containers. Source and dependencies are mounted read-only. The model has no shell tool or access to Git history. Docker is still executing generated code. Use a disposable development environment.

## Replay and compare the patch

Substitute the ID printed during capture. Use a new patch filename each time or omit `PP_PATCH` to skip saving the diff.

```sh
PP_PATCH=.promptparity/coding/replayed.patch \
npx promptparity replay run-1 -- node examples/coding/agent.js
# If the agent finished and saved a patch in both runs
cmp .promptparity/coding/candidate.patch .promptparity/coding/replayed.patch
```

Replay runs the searches, edits and tests again with recorded model replies. The workspace removes pytest timing, volatile memory addresses and temporary pytest directory names from tool output. Other changing output can still cause a mismatch. Keep the same fixtures and Docker image.

## Add a check after capture

Run the extra callback check on the replayed patch. The agent never sees this check, so the model requests stay the same.

```sh
PP_CHECK_GROUP=1 npx promptparity replay run-1 -- node examples/coding/agent.js
```

If the group runs twice, the grader exits 1 even when Click exits 0. PromptParity reports the changed verdict. The original recording and its report stay unchanged.
