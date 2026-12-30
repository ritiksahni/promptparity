# Tested clients

These checks used Node.js 22 and Python 3.12 on Linux. Each client sent real HTTP requests to a local provider serving scripted replies. We stopped the provider before replay. All 12 requests matched. This tests the client paths below. Other transports and live model behavior can differ.

| Client | Exercise | Matched |
| --- | --- | ---: |
| OpenAI JavaScript 7.82.1 | Chat Completions and Responses | 2/2 |
| Anthropic TypeScript 1.25.0 | Messages | 1/1 |
| Vercel AI SDK 7.1.23, @ai-sdk/openai 4.0.145 | generateText with OpenAI Chat | 1/1 |
| OpenAI Python 3.76.1 | Chat Completions and Responses | 2/2 |
| Anthropic Python 2.25.0 | Messages | 1/1 |
| LangGraph 1.3.6 | Two nodes calling OpenAI Python | 2/2 |
| OpenAI Agents 0.30.0 | [Weather tool example](https://github.com/openai/openai-agents-python/blob/e3b476e963b14f31e7f3c6b7de51135aa1afed0c/examples/basic/tools.py) | 2/2 |
| Pydantic AI 2.85.0 | [Structured output example](https://github.com/pydantic/pydantic-ai/blob/40aab206d07adaae2e7297e4f098a41ee63f8483/examples/pydantic_ai_examples/pydantic_model.py) with OpenAI Chat | 1/1 |

## Agent skills

Codex CLI 0.180.0 and Claude Code 2.1.302 loaded the installed project skills and executed the demo, list and inspect commands in a network-disabled test container with scripted model replies. This checks using the CLI from each agent. It does not establish that PromptParity can record those clients’ internal model traffic.

## Repeat the SDK checks

From a source checkout on Linux or macOS, use npm and uv. Setup downloads test dependencies into an ignored directory. The checks use fake credentials.

```sh
dir=.promptparity/compat
mkdir -p "$dir"
npm install --prefix "$dir" --ignore-scripts --no-audit --no-fund \
  openai@7.82.1 @anthropic-ai/sdk@1.25.0 ai@7.1.23 @ai-sdk/openai@4.0.145
uv venv --python 3.12 "$dir/.venv"
uv pip install --python "$dir/.venv/bin/python" openai==3.76.1 anthropic==2.25.0 \
  langgraph==1.3.6 openai-agents==0.30.0 'pydantic-ai-slim[openai]==2.85.0' logfire==6.3.0
cp compat/sdk.* "$dir/"
node compat/check.mjs
```

To include both unmodified upstream examples, fetch the pinned revisions and review the scripts before running them.

```sh
git clone https://github.com/openai/openai-agents-python "$dir/agents"
git -C "$dir/agents" checkout e3b476e963b14f31e7f3c6b7de51135aa1afed0c
git clone https://github.com/pydantic/pydantic-ai "$dir/pydantic"
git -C "$dir/pydantic" checkout 40aab206d07adaae2e7297e4f098a41ee63f8483
node compat/check.mjs --examples
```

[Supported traffic and privacy](guide.md#supported-traffic-and-privacy) · [Replay troubleshooting](guide.md#when-replay-stops)
