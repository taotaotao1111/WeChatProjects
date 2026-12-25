const { createHash } = require('node:crypto');

function createProvider({ env = process.env, request = globalThis.fetch } = {}) {
  const { ALUMNI_AI_BASE_URL: address, ALUMNI_AI_API_KEY: apiKey,
    ALUMNI_AI_EMBEDDING_MODEL: embeddingModel, ALUMNI_AI_CHAT_MODEL: chatModel } = env;
  let base;
  try {
    const url = new URL(address);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
      base = url.href.replace(/\/+$/, '');
    }
  } catch { /* Missing or invalid configuration leaves AI disabled. */ }

  const enabled = Boolean(env.ALUMNI_AI_ENABLED === 'true' && base && apiKey && embeddingModel && chatModel);
  const embeddingNamespace = enabled ? createHash('sha256').update(JSON.stringify([base, embeddingModel])).digest('hex') : '';

  async function invoke(route, payload, signal) {
    if (!enabled) throw new Error('AI_DISABLED');
    const timeout = AbortSignal.timeout(6500);
    const response = await request(base + route, {
      method: 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error('AI_PROVIDER_HTTP_' + response.status);
    return response.json();
  }

  return {
    enabled, embeddingNamespace,

    async embed(texts, signal) {
      const { data } = await invoke('/embeddings', { model: embeddingModel, input: texts }, signal);
      if (!Array.isArray(data) || data.length !== texts.length) throw new Error('AI_INVALID_EMBEDDINGS');
      const ordered = [...data].sort((a, b) => a.index - b.index);
      const dimension = ordered[0]?.embedding?.length;
      if (!Number.isInteger(dimension) || dimension < 1 || dimension > 4096 || ordered.some(({ index, embedding }, position) =>
        index !== position || !Array.isArray(embedding) || embedding.length !== dimension || !embedding.every(Number.isFinite))) {
        throw new Error('AI_INVALID_EMBEDDINGS');
      }
      return ordered.map(({ embedding }) => embedding);
    },

    async json(instructions, input, signal) {
      const result = await invoke('/chat/completions', {
        model: chatModel, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: instructions }, { role: 'user', content: JSON.stringify(input) }],
      }, signal);
      const raw = result.choices?.[0]?.message?.content;
      if (typeof raw !== 'string' || raw.length > 10000) throw new Error('AI_INVALID_JSON');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('AI_INVALID_JSON');
      return parsed;
    },
  };
}

module.exports = { createProvider };
