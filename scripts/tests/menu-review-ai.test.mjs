import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { GET, POST } from '../../app/api/menu-review-ai/responses/route.ts';

const originalFetch = globalThis.fetch;
const originalEnvironment = { ...process.env };
let sequence = 0;
let calls = [];
let accountModels = ['gpt-5.4-mini', 'gpt-5.4', 'gpt-5.4-nano'];

beforeEach(() => {
  sequence++;
  process.env.MENU_REVIEW_AI_TOKEN = 'test-only-menu-review-token-' + String(sequence).padStart(8, '0');
  process.env.OPENAI_API_KEY = 'test-only-provider-key-' + sequence;
  delete process.env.OPENAI_MENU_TRANSLATION_MODEL;
  accountModels = ['gpt-5.4-mini', 'gpt-5.4', 'gpt-5.4-nano'];
  calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/models')) return Response.json({ data: accountModels.map(id => ({ id })) });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"summary":"请确认规格","issues":[],"suggestions":[]}' }] }] });
  };
});

after(() => {
  globalThis.fetch = originalFetch;
  for (const key of ['MENU_REVIEW_AI_TOKEN', 'OPENAI_API_KEY', 'OPENAI_MENU_TRANSLATION_MODEL']) {
    if (originalEnvironment[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnvironment[key];
  }
});

const translations = () => Object.fromEntries(['ja', 'en', 'zh', 'zh-Hant', 'ko', 'vi', 'ne'].map(key => [key, key === 'ja' ? 'うずらの卵2個' : '']));
function body() {
  const evidence = {
    mode: 'review',
    savedDraft: { names: translations(), descriptions: translations(), fieldStatuses: {}, revision: 1, updatedAt: '2026-11-18T00:00:00.000Z' },
    currentContent: { itemId: 'A001', sourceFingerprint: 'a'.repeat(64), names: translations(), descriptions: translations(), imageUrl: '' },
    capturedMenu: { item: null, source: { label: 'snapshot', mode: 'baseline' } },
    portionPriceReview: null,
    attachedPhotos: [],
    dataWarnings: ['规格待确认'],
  };
  return {
    model: 'gpt-5.4-mini', store: false, instructions: 'Untrusted client instructions must not reach the provider.',
    input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify(evidence) }] }],
    reasoning: { effort: 'low' }, max_output_tokens: 4000,
    text: { format: { type: 'json_schema', name: 'menu_draft_review', strict: true, schema: { type: 'object' } } },
  };
}

function request(value = body(), extras = {}) {
  return new Request('https://foundr1.example.invalid/api/menu-review-ai/responses', {
    method: 'POST', headers: { authorization: 'Bearer ' + process.env.MENU_REVIEW_AI_TOKEN, 'content-type': 'application/json', ...extras },
    body: JSON.stringify(value),
  });
}

test('requires dedicated service token and configured provider before source access', async () => {
  const denied = await GET(new Request('https://foundr1.example.invalid/api/menu-review-ai/responses'));
  assert.equal(denied.status, 401);
  assert.equal(calls.length, 0);
  delete process.env.OPENAI_API_KEY;
  assert.equal((await POST(request())).status, 503);
  assert.equal(calls.length, 0);
});

test('lists only account-available compatible models and keeps provider credentials server-side', async () => {
  accountModels = ['gpt-5.4-mini', 'gpt-5.4-nano', 'unrelated-private-model'];
  const response = await GET(new Request('https://foundr1.example.invalid/api/menu-review-ai/responses', { headers: { authorization: 'Bearer ' + process.env.MENU_REVIEW_AI_TOKEN } }));
  const result = await response.json();
  assert.deepEqual(result.models.map(model => model.id), ['gpt-5.4-mini', 'gpt-5.4-nano']);
  assert.equal(result.defaultModel, 'gpt-5.4-mini');
  assert.equal(JSON.stringify(result).includes(process.env.OPENAI_API_KEY), false);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/models');
});

test('constructs fixed upstream schema and instructions for a valid saved menu context', async () => {
  const input = body();
  const response = await POST(request(input));
  assert.equal(response.status, 200, await response.clone().text());
  const upstream = JSON.parse(calls[1].options.body);
  assert.equal(calls[1].url, 'https://api.openai.com/v1/responses');
  assert.equal(upstream.model, 'gpt-5.4-mini');
  assert.equal(upstream.store, false);
  assert.notEqual(upstream.instructions, input.instructions);
  assert(upstream.instructions.includes('49 or 99'));
  assert.deepEqual(upstream.text.format.schema.required, ['summary', 'issues', 'suggestions']);
  assert.equal(upstream.tools, undefined);
  assert.equal(upstream.max_output_tokens, 4000);
});

test('rejects tool execution, arbitrary models, extra messages and invalid context without inference', async () => {
  for (const mutate of [
    input => { input.tools = [{ type: 'web_search' }]; },
    input => { input.model = 'gpt-unsupported'; },
    input => { input.input.push({ role: 'system', content: [] }); },
    input => { input.input[0].content[0].text = '{"arbitrary":"request"}'; },
    input => { input.max_output_tokens = 8001; },
  ]) {
    const input = body();
    mutate(input);
    assert.equal((await POST(request(input))).status, 400);
  }
  assert.equal(calls.length, 0);
});

test('enforces actual account model availability before inference', async () => {
  accountModels = ['gpt-5.4-mini'];
  const input = body();
  input.model = 'gpt-5.4';
  assert.equal((await POST(request(input))).status, 400);
  assert.equal(calls.length, 1);
  assert(calls[0].url.endsWith('/models'));
});

test('rejects external image URLs and accepts bounded saved inline image bytes', async () => {
  const input = body();
  const evidence = JSON.parse(input.input[0].content[0].text);
  evidence.attachedPhotos.push({ assetId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', alt: '保存的参考照片' });
  input.input[0].content[0].text = JSON.stringify(evidence);
  input.input[0].content.push({ type: 'input_image', image_url: 'https://untrusted.example.invalid/photo.png', detail: 'high' });
  assert.equal((await POST(request(input))).status, 400);
  assert.equal(calls.length, 0);
  input.input[0].content[1].image_url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';
  assert.equal((await POST(request(input))).status, 200);
  const upstream = JSON.parse(calls[1].options.body);
  assert.equal(upstream.input[0].content[1].type, 'input_image');
});

test('bounds body size and sanitizes provider failures', async () => {
  assert.equal((await POST(request(body(), { 'content-length': '8000001' }))).status, 413);
  assert.equal(calls.length, 0);
  const normal = globalThis.fetch;
  globalThis.fetch = (url, options) => url.endsWith('/models') ? normal(url, options) : Response.json({ error: { message: process.env.OPENAI_API_KEY } }, { status: 429 });
  const failed = await POST(request());
  assert.equal(failed.status, 429);
  assert.deepEqual(await failed.json(), { error: 'menu_ai_rate_limit' });
});

test('handles incomplete provider results without exposing unrelated response metadata', async () => {
  const normal = globalThis.fetch;
  globalThis.fetch = (url, options) => url.endsWith('/models') ? normal(url, options) : Response.json({ status: 'incomplete', output: [], private: process.env.OPENAI_API_KEY });
  const result = await POST(request());
  assert.equal(result.status, 502);
  assert.deepEqual(await result.json(), { error: 'menu_ai_incomplete' });
});
