// Keep native request bodies intact. Convert only the reply to the assistant
// message shape used by the existing checks and diff engine.
export const paths = { chat: '/chat/completions', messages: '/messages', responses: '/responses' };

export function validRequest(request, api) {
  if (!Object.hasOwn(paths, api) || !request || typeof request !== 'object') return false;
  if (request.stream !== undefined && typeof request.stream !== 'boolean') return false;
  if (api === 'responses') {
    return (typeof request.input === 'string' || Array.isArray(request.input))
      && !request.previous_response_id && !request.conversation && !request.background;
  }
  return Array.isArray(request.messages) && request.messages.length > 0
    && request.messages.every(m => typeof m?.role === 'string') && (request.n === undefined || request.n === 1);
}

function assistant(raw, api) {
  if (api === 'chat') return raw;
  if (api === 'responses') {
    if (!['completed', 'incomplete'].includes(raw.status) || !Array.isArray(raw.output)) throw new Error('Invalid response');
    const messages = raw.output.flatMap(block => block.type === 'message' ? block.content : []);
    const calls = raw.output.filter(block => block.type === 'function_call');
    return {
      model: raw.model, usage: raw.usage,
      content: messages.filter(b => b.type === 'output_text').map(b => b.text).join('') || null,
      refusal: messages.find(b => b.type === 'refusal')?.refusal,
      tool_calls: calls.map(({ name, arguments: args }) => ({ function: { name, arguments: args } })),
      finish_reason: raw.status === 'incomplete' ? (raw.incomplete_details?.reason === 'max_output_tokens' ? 'length' : 'incomplete')
        : calls.length ? 'tool_calls' : 'stop'
    };
  }
  const content = raw.content.filter(b => b.type === 'text').map(b => b.text).join('') || null;
  const total = raw.usage?.input_tokens + raw.usage?.output_tokens;
  const stops = new Map([['max_tokens', 'length'], ['end_turn', 'stop'], ['stop_sequence', 'stop'],
    ['tool_use', 'tool_calls'], ['refusal', 'stop']]);
  return {
    model: raw.model, usage: { total_tokens: total },
    content: raw.stop_reason === 'refusal' ? null : content,
    refusal: raw.stop_reason === 'refusal' ? content : null,
    tool_calls: raw.content.filter(b => b.type === 'tool_use')
      .map(b => ({ function: { name: b.name, arguments: b.input } })),
    finish_reason: stops.get(raw.stop_reason) ?? 'incomplete'
  };
}

// Streams are forwarded as they arrive. Reconstruct the completed message
// after the last event. The private recording retains the original stream.
function* events(body) {
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5).trimStart()).join('\n');
    if (!data || data.trim() === '[DONE]') continue;
    const value = JSON.parse(data);
    if (value.error) throw new Error('Stream error');
    yield value;
  }
}

function chatStream(body) {
  const calls = new Map();
  let model, usage, finish, content = '', refusal = '';
  for (const chunk of events(body)) {
    model ||= chunk.model;
    usage ||= chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? {};
    content += delta.content ?? '';
    refusal += delta.refusal ?? '';
    finish ||= choice.finish_reason;
    const parts = delta.tool_calls ?? (delta.function_call ? [{ index: 0, function: delta.function_call }] : []);
    for (const part of parts) {
      const call = calls.get(part.index) ?? { name: '', arguments: '' };
      call.name += part.function?.name ?? '';
      call.arguments += part.function?.arguments ?? '';
      calls.set(part.index, call);
    }
  }
  return { model, usage, content: content || null, refusal: refusal || null,
    tool_calls: [...calls.values()].map(fn => ({ function: fn })), finish_reason: finish || 'incomplete' };
}

function messageStream(body) {
  const blocks = new Map();
  let message, done = false;
  for (const event of events(body)) {
    const { type, index, delta } = event;
    if (type === 'message_start') message = event.message;
    if (type === 'content_block_start') blocks.set(index, event.content_block);
    if (type === 'content_block_delta') {
      const block = blocks.get(index);
      if (delta.type === 'text_delta') block.text += delta.text;
      if (delta.type === 'input_json_delta') block.input = (typeof block.input === 'string' ? block.input : '') + delta.partial_json;
    }
    if (type === 'message_delta') {
      message.stop_reason = delta.stop_reason;
      message.usage = { ...message.usage, ...event.usage };
    }
    if (type === 'message_stop') done = true;
  }
  message.content = [...blocks.values()];
  if (!done) message.stop_reason = 'incomplete';
  return assistant(message, 'messages');
}

export function decodeReply(raw, api = 'chat', stream = false) {
  if (!stream) return assistant(raw, api);
  const body = raw.events;
  if (typeof body !== 'string') throw new Error('Missing event stream');
  if (api === 'chat') return chatStream(body);
  if (api === 'messages') return messageStream(body);
  for (const event of events(body)) {
    if (['response.completed', 'response.incomplete'].includes(event.type)) return assistant(event.response, api);
  }
  throw new Error('Unfinished stream');
}
