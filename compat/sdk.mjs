import assert from 'node:assert/strict';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { generateText } from 'ai';
import { openai } from '@ai-sdk/openai';

const messages = [{ role: 'user', content: 'Reply with OK' }];
const model = 'gpt-4o';
const client = new OpenAI();
const chat = await client.chat.completions.create({ model, messages });
assert.equal(chat.choices[0].message.content, 'OK');
assert.equal((await client.responses.create({ model, input: 'Ready?' })).output_text, 'OK');
const native = await new Anthropic().messages.create({ model: 'claude-sonnet-4-6', messages, max_tokens: 10 });
assert.equal(native.content[0].text, 'OK');
assert.equal((await generateText({ model: openai.chat(model), prompt: 'Ready?' })).text, 'OK');
