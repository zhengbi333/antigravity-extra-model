import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverEntry = path.join(rootDir, 'dist', 'server.mjs');

async function startMockUpstream() {
  const jobStreams = new EventEmitter();
  const counts = { anthropic: 0, gemini: 0, releaseChecks: 0, responses: 0 };
  const lastResponsesPayloads = [];
  const server = http.createServer(async (req, res) => {
    const url = req.url || '/';
    let bodyText = '';
    for await (const chunk of req) {
      bodyText += chunk;
    }

    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && url === '/mock-github/releases/latest') {
      counts.releaseChecks += 1;
      // Ensure update check sends zero API keys or authorization headers
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-api-key'], undefined);
      res.end(
        JSON.stringify({
          tag_name: 'v9.9.9',
          name: 'v9.9.9: Super Update',
          body: '- Added awesome new feature\n- Improved caching speed',
          html_url: 'https://github.com/zhengbi333/antigravity-extra-model/releases/tag/v9.9.9',
          published_at: '2026-12-06T00:00:00Z',
        }),
      );
      return;
    }

    if (req.method === 'GET' && url.startsWith('/v1/models')) {
      assert.equal(req.headers.authorization, 'Bearer test-openai-secret');
      res.end(
        JSON.stringify({
          data: [
            { id: 'gpt-4o-mini' },
            { id: 'deepseek-reasoner' },
            { id: 'gpt-image-2.6' },
            { id: 'gpt-6.3-astra' },
            { id: 'gpt-4o-audio-preview' },
            { id: 'whisper-1' },
            { id: 'gemini-2.5-flash' },
            { id: 'gemini-2.5-flash-tts' },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.startsWith('/v1/images/generations')) {
      assert.equal(req.headers.authorization, 'Bearer test-openai-secret');
      const payload = JSON.parse(bodyText);
      const tinyPng = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
        'hex',
      );
      res.end(
        JSON.stringify({
          data: [
            {
              b64_json: tinyPng.toString('base64'),
              revised_prompt: `gen:${payload.model}:${payload.size ?? 'default'}:${payload.quality ?? 'default'}:${payload.prompt}`,
            },
          ],
          usage: { input_tokens: 12, output_tokens: 100, total_tokens: 112 },
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.startsWith('/v1/images/edits')) {
      assert.equal(req.headers.authorization, 'Bearer test-openai-secret');
      const tinyPng = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
        'hex',
      );
      res.end(
        JSON.stringify({
          data: [
            {
              b64_json: tinyPng.toString('base64'),
              revised_prompt: `edit-ok:${bodyText.includes('multipart') || bodyText.length > 0}`,
            },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.startsWith('/v1/responses')) {
      counts.responses += 1;
      const payload = JSON.parse(bodyText);
      lastResponsesPayloads.push(payload);
      const serializedInput = JSON.stringify(payload.input ?? []);
      if (serializedInput.includes('reject-responses-temp') && payload.temperature !== undefined) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: { message: 'Unsupported parameter: temperature is not supported with this model' },
          }),
        );
        return;
      }
      if (serializedInput.includes('responses-audio-fail') && payload.stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.end(
          `event: response.failed\ndata: ${JSON.stringify({
            type: 'response.failed',
            response: { status: 'failed', error: { message: 'synthetic-responses-failure' } },
          })}\n\n`,
        );
        return;
      }
      const userParts = (payload.input ?? []).findLast((m) => m.role === 'user')?.content;
      const audioParts = Array.isArray(userParts)
        ? userParts.filter((p) => p?.type === 'input_audio')
        : [];
      const imgParts = Array.isArray(userParts)
        ? userParts.filter((p) => p?.type === 'input_image')
        : [];
      const summary = `resp-ok:model=${payload.model}:audio=${audioParts.length}:imgs=${imgParts.length}:temp=${payload.temperature ?? 'unset'}:max=${payload.max_output_tokens ?? 'unset'}:effort=${payload.reasoning?.effort ?? 'unset'}:cacheKey=${payload.prompt_cache_key ? 'yes' : 'no'}:store=${payload.store ?? 'unset'}:hasCacheCtrl=${bodyText.includes('cache_control')}`;
      const isIncomplete = serializedInput.includes('responses-audio-incomplete');
      const usageObj = {
        input_tokens: 120,
        input_tokens_details: { cached_tokens: 96 },
        output_tokens: 30,
        total_tokens: 150,
      };
      if (payload.stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        const send = (type, data) => {
          res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        };
        send('response.reasoning_summary_text.delta', { delta: 'resp-' });
        send('response.reasoning_text.delta', { delta: 'thought' });
        const mid = Math.floor(summary.length / 2);
        send('response.output_text.delta', { delta: summary.slice(0, mid) });
        send('response.output_text.delta', { delta: summary.slice(mid) });
        if (isIncomplete) {
          send('response.incomplete', {
            response: {
              status: 'incomplete',
              incomplete_details: { reason: 'max_output_tokens' },
              usage: usageObj,
            },
          });
        } else {
          send('response.completed', {
            response: {
              status: 'completed',
              usage: usageObj,
            },
          });
        }
        res.end();
        return;
      }
      res.end(
        JSON.stringify({
          status: isIncomplete ? 'incomplete' : 'completed',
          incomplete_details: isIncomplete ? { reason: 'max_output_tokens' } : null,
          output: [
            { type: 'reasoning', summary: [{ type: 'summary_text', text: 'resp-json-thought' }] },
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: summary }] },
          ],
          usage: usageObj,
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.startsWith('/v1/chat/completions')) {
      const payload = JSON.parse(bodyText);
      const rawLastContent = payload.messages.at(-1)?.content;
      const lastMsg =
        typeof rawLastContent === 'string'
          ? rawLastContent
          : Array.isArray(rawLastContent)
            ? rawLastContent.map((p) => p?.text ?? '').join('')
            : '';
      if (lastMsg.includes('trigger-responses-audio-fallback')) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: {
              message:
                'content type "input_audio" cannot be converted to Responses; use a native compatible endpoint',
            },
          }),
        );
        return;
      }
      if (lastMsg.includes('trigger-ordinary-audio-400')) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: {
              message: 'Invalid audio sample rate; expected 16000 Hz',
            },
          }),
        );
        return;
      }
      if (payload.model === 'custom-image-reroute') {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: {
              message:
                'model custom-image-reroute is an image model and cannot be used on chat endpoints. Please use /v1/images/generations',
            },
          }),
        );
        return;
      }
      if (
        lastMsg === 'reject-openai-cache-control' &&
        payload.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b?.cache_control))
      ) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: { message: 'Invalid field: cache_control is not supported on chat completions' },
          }),
        );
        return;
      }
      if (lastMsg === 'trigger-long-secret-error') {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'text/plain');
        // Place the 18-char API key across byte 600 (indices 590..607) in a >600-char body.
        res.end(`${'x'.repeat(590)}test-openai-secret${'y'.repeat(80)}`);
        return;
      }
      if (lastMsg === 'reject-cache-key' && payload.prompt_cache_key) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: prompt_cache_key' } }));
        return;
      }
      if (lastMsg === 'reject-stream-options' && payload.stream_options) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'Unsupported parameter: stream_options' } }));
        return;
      }
      if (lastMsg === 'reject-unknown-stream-options' && payload.stream_options) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: stream_options' } }));
        return;
      }
      if (lastMsg === 'reject-store' && payload.store !== undefined) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: store' } }));
        return;
      }
      if (lastMsg === 'reject-reasoning-none' && payload.reasoning_effort === 'none') {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: {
              message:
                'Upstream error: gpt-6.3-astra does not support reasoning effort "none"; use low, medium, high, xhigh or max',
            },
          }),
        );
        return;
      }
      if (lastMsg === 'reject-unnamed-stream-options' && payload.stream_options) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'Additional properties are not allowed' } }));
        return;
      }
      if (lastMsg === 'require-adaptive-openai' && payload.reasoning_effort) {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: {
              message:
                'claude-fable-5-2 requires adaptive thinking; omit thinking or use ***.type=adaptive and output_config.effort',
            },
          }),
        );
        return;
      }
      if (lastMsg === 'trigger-slow-timeout') {
        const delayTimer = setTimeout(() => {
          if (!res.writableEnded) {
            res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'too-late' } }] }));
          }
        }, 7000);
        req.on('close', () => clearTimeout(delayTimer));
        return;
      }
      const isMultiTurn = payload.messages.filter((m) => m.role !== 'system').length >= 3;
      const hasOpenAICacheControl = payload.messages.some(
        (m) => Array.isArray(m.content) && m.content.some((b) => b?.cache_control?.type === 'ephemeral'),
      );
      const imageParts = Array.isArray(rawLastContent)
        ? rawLastContent.filter((p) => p?.type === 'image_url')
        : [];
      const audioParts = Array.isArray(rawLastContent)
        ? rawLastContent.filter((p) => p?.type === 'input_audio')
        : [];
      const audioDesc = audioParts
        .map((p) => `${p.input_audio?.format}:${Buffer.from(p.input_audio?.data ?? '', 'base64').length}`)
        .join(',');
      const mediaSuffix =
        imageParts.length > 0 || audioParts.length > 0
          ? `:imgs=${imageParts.length}:audio=[${audioDesc}]`
          : '';
      const storeSuffix = payload.store === undefined ? '' : `:store=${String(payload.store)}`;
      const contentText = `openai-ok:${payload.model}:${payload.reasoning_effort ?? 'unset'}:msgs=${payload.messages.length}:cacheKey=${payload.prompt_cache_key ? 'yes' : 'no'}:oaiCache=${hasOpenAICacheControl}${mediaSuffix}${storeSuffix}:${lastMsg}`;
      const usageObj = {
        prompt_tokens: isMultiTurn ? 1500 : 10,
        completion_tokens: 5,
        total_tokens: isMultiTurn ? 1505 : 15,
        prompt_tokens_details: {
          cached_tokens: isMultiTurn ? 1280 : 0,
          cache_write_tokens: hasOpenAICacheControl && !isMultiTurn ? 512 : 0,
        },
      };

      if (payload.stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        if (lastMsg === 'job-long-stream') {
          let frames = 0;
          const send = setInterval(() => {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'long-frame-' } }] })}\n\n`);
            if (++frames === 37) res.end('data: [DONE]\n\n');
          }, 5000);
          res.once('close', () => clearInterval(send));
          return;
        }
        if (lastMsg === 'job-cancel' || lastMsg === 'job-held-open') {
          const send = (event) => res.write('data: ' + JSON.stringify(event) + '\n\n');
          send({ choices: [{ delta: { content: 'async-start:' } }] });
          if (lastMsg === 'job-cancel') {
            res.once('close', () => jobStreams.emit('aborted', !res.writableEnded));
            jobStreams.emit('started');
            return;
          }
          // Omit [DONE] and leave the socket open even after the late usage event.
          const finish = setTimeout(() => {
            send({ choices: [{ delta: { content: 'x'.repeat(1024) + ':end' }, finish_reason: 'stop' }] });
          }, 100);
          const usage = setTimeout(() => {
            usageObj.prompt_tokens_details.cached_tokens = 7;
            send({ choices: [], usage: usageObj });
          }, 600);
          res.once('close', () => {
            clearTimeout(finish);
            clearTimeout(usage);
          });
          return;
        }
        const mid = Math.floor(contentText.length / 2);
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'mock-' } }] })}\r\n\r\n`,
        );
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'thought', content: contentText.slice(0, mid) } }] })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: contentText.slice(mid) }, finish_reason: 'stop' }] })}\n\n`,
        );
        res.write(`data: ${JSON.stringify({ choices: [], usage: usageObj })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }

      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: contentText,
                reasoning_content: 'mock-thought',
              },
            },
          ],
          usage: usageObj,
        }),
      );
      return;
    }

    if (req.method === 'POST' && url === '/v1/messages') {
      counts.anthropic += 1;
      assert.equal(req.headers['x-api-key'], 'test-anthropic-secret');
      const payload = JSON.parse(bodyText);
      assert.ok(Array.isArray(payload.messages) && payload.messages.length > 0, 'Anthropic messages must not be empty');
      const sysCached =
        Array.isArray(payload.system) && payload.system[0]?.cache_control?.type === 'ephemeral';
      const lastContent = payload.messages.at(-1)?.content;
      const msgCached =
        Array.isArray(lastContent) && lastContent.at(-1)?.cache_control?.type === 'ephemeral';
      const isMultiTurn = payload.messages.length >= 3;
      const lastAntText =
        typeof lastContent === 'string'
          ? lastContent
          : Array.isArray(lastContent)
            ? lastContent.at(-1)?.text
            : '';
      if (lastAntText === 'require-adaptive-anthropic' && payload.thinking?.type === 'enabled') {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            error: {
              message:
                'requires adaptive thinking; omit thinking or use thinking.type=adaptive and output_config.effort',
            },
          }),
        );
        return;
      }
      const stickyOk = Boolean(
        payload.metadata?.user_id &&
          /^user_[0-9a-f]{64}_account__session_[0-9a-f-]+$/.test(payload.metadata.user_id),
      );
      const betaOk = req.headers['anthropic-beta'] === 'prompt-caching-2024-07-31';
      const thinkingDesc =
        payload.thinking?.type === 'adaptive'
          ? `adaptive:${payload.output_config?.effort ?? 'unset'}`
          : String(payload.thinking?.budget_tokens ?? 'none');
      const answerText = `anthropic-ok:${payload.model}:budget=${thinkingDesc}:max=${payload.max_tokens}:sysCache=${sysCached}:msgCache=${msgCached}:sticky=${stickyOk}:beta=${betaOk}:turns=${payload.messages.length}`;
      const usageObj = {
        input_tokens: 8,
        output_tokens: 4,
        cache_read_input_tokens: isMultiTurn ? 1024 : 0,
        cache_creation_input_tokens: isMultiTurn ? 128 : 1024,
      };

      if (payload.stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.write(
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: {
              usage: {
                input_tokens: usageObj.input_tokens,
                cache_read_input_tokens: usageObj.cache_read_input_tokens,
                cache_creation_input_tokens: usageObj.cache_creation_input_tokens,
              },
            },
          })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            delta: { type: 'thinking_delta', thinking: 'ant-thinking' },
          })}\n\n`,
        );
        const mid = Math.floor(answerText.length / 2);
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: answerText.slice(0, mid) },
          })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: answerText.slice(mid) },
          })}\n\n`,
        );
        res.write(
          `event: message_delta\ndata: ${JSON.stringify({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: usageObj.output_tokens },
          })}\n\n`,
        );
        res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
        return;
      }

      res.end(
        JSON.stringify({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: answerText }],
          usage: usageObj,
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.includes('/v1beta/models/')) {
      counts.gemini += 1;
      assert.equal(req.headers['x-goog-api-key'], 'test-gemini-secret');
      const payload = JSON.parse(bodyText);
      assert.ok(Array.isArray(payload.contents) && payload.contents.length > 0, 'Gemini contents must not be empty');
      const lastParts = payload.contents.at(-1)?.parts ?? [];
      const inlineParts = Array.isArray(lastParts)
        ? lastParts.filter((p) => p?.inlineData)
        : [];
      const inlineDesc =
        inlineParts.length > 0
          ? `:inline=[${inlineParts.map((p) => `${p.inlineData?.mimeType}:${Buffer.from(p.inlineData?.data ?? '', 'base64').length}`).join(',')}]`
          : '';
      const answerText = `gemini-ok:budget=${payload.generationConfig?.thinkingConfig?.thinkingBudget ?? 'unset'}${inlineDesc}`;
      const usageMetadata = {
        promptTokenCount: 3,
        candidatesTokenCount: 2,
        totalTokenCount: 5,
        cachedContentTokenCount: 2,
      };

      if (url.includes(':streamGenerateContent')) {
        assert.ok(url.includes('alt=sse'), 'Gemini streaming endpoint must include alt=sse');
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ thought: true, text: 'gem-thought' }] } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: answerText }] } }],
            usageMetadata,
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.end(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [{ text: answerText }],
              },
            },
          ],
          usageMetadata,
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: `Unhandled route: ${req.method} ${url}` } }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    jobStreams,
    counts,
    lastResponsesPayloads,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('Extra Model MCP server end-to-end UI resource, key isolation, multi-protocol dispatch, and clean shutdown', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-model-test-'));
  const mock = await startMockUpstream();

  const transport = new StdioClientTransport({
    command: 'node',
    args: [
      serverEntry,
      `--data-dir=${tmpDir}`,
      `--update-url=${mock.baseUrl}/mock-github/releases/latest`,
    ],
  });
  const client = new Client({ name: 'test-client', version: '1.0.0' }, {});

  try {
    await client.connect(transport);

    // 1. Verify UI resource conforms to Antigravity MCP Apps requirements
    const resources = await client.listResources();
    const uiRes = resources.resources.find((r) => r.uri === 'ui://extra-model/app.html');
    assert.ok(uiRes, 'ui://extra-model/app.html should be listed');
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readUi = await client.readResource({ uri: 'ui://extra-model/app.html' });
    assert.ok(readUi.contents[0].text.length > 500, 'app.html should be non-empty');
    assert.ok(Buffer.byteLength(readUi.contents[0].text, 'utf8') < 10 * 1024 * 1024);

    // 2. Verify tool metadata & visibility separation
    const toolsList = await client.listTools();
    const managerTool = toolsList.tools.find((t) => t.name === 'open_extra_model_manager');
    assert.ok(managerTool?._meta?.ui?.resourceUri === 'ui://extra-model/app.html');
    assert.ok(Array.isArray(managerTool?._meta?.['com.google.antigravity/ui']?.entrypoints));

    const saveTool = toolsList.tools.find((t) => t.name === 'app_save_provider');
    assert.deepEqual(saveTool?._meta?.ui?.visibility, ['app']);
    const checkUpdateTool = toolsList.tools.find((t) => t.name === 'app_check_updates');
    assert.deepEqual(checkUpdateTool?._meta?.ui?.visibility, ['app']);
    const setUpdateTool = toolsList.tools.find((t) => t.name === 'app_set_update_settings');
    assert.deepEqual(setUpdateTool?._meta?.ui?.visibility, ['app']);

    // Verify default dispatchMode is 'auto', language is 'auto', stream is true, timeout is 180s, and update autoCheck is true (12h)
    const initialAppState = await client.callTool({ name: 'app_get_state', arguments: {} });
    assert.equal(initialAppState.structuredContent.dispatchMode, 'auto');
    assert.equal(initialAppState.structuredContent.language, 'auto');
    assert.equal(initialAppState.structuredContent.stream, true);
    assert.equal(initialAppState.structuredContent.requestTimeoutSeconds, 180);
    assert.equal(initialAppState.structuredContent.update.autoCheck, true);
    assert.equal(initialAppState.structuredContent.update.checkIntervalHours, 12);
    assert.equal(initialAppState.structuredContent.update.hasUpdate, false);

    // Verify app_set_call_settings tool visibility and persistence
    const setCallTool = toolsList.tools.find((t) => t.name === 'app_set_call_settings');
    assert.deepEqual(setCallTool?._meta?.ui?.visibility, ['app']);
    const savedCallSettings = await client.callTool({
      name: 'app_set_call_settings',
      arguments: { stream: false, requestTimeoutSeconds: 240 },
    });
    assert.equal(savedCallSettings.structuredContent.stream, false);
    assert.equal(savedCallSettings.structuredContent.requestTimeoutSeconds, 240);
    // Restore default stream=true and 180s timeout before running default-streaming suite
    await client.callTool({
      name: 'app_set_call_settings',
      arguments: { stream: true, requestTimeoutSeconds: 180 },
    });

    // Auto update check (first time -> due) fetches latest release & notes
    const firstCheck = await client.callTool({
      name: 'app_check_updates',
      arguments: { force: false },
    });
    assert.equal(firstCheck.structuredContent.checked, true);
    assert.equal(firstCheck.structuredContent.update.hasUpdate, true);
    assert.equal(firstCheck.structuredContent.update.latestVersion, '9.9.9');
    assert.equal(firstCheck.structuredContent.update.latestReleaseName, 'v9.9.9: Super Update');
    assert.ok(firstCheck.structuredContent.update.latestReleaseNotes.includes('Added awesome new feature'));
    assert.ok(firstCheck.structuredContent.update.agentUpdateCommandZh.includes('v9.9.9'));
    assert.ok(firstCheck.structuredContent.update.agentUpdateCommandEn.includes('v9.9.9'));
    assert.equal(mock.counts.releaseChecks, 1);

    // Immediate second non-forced check must respect 12h interval and make 0 HTTP calls
    const throttledCheck = await client.callTool({
      name: 'app_check_updates',
      arguments: { force: false },
    });
    assert.equal(throttledCheck.structuredContent.checked, false);
    assert.equal(mock.counts.releaseChecks, 1);

    // Disabling autoCheck works, while manual one-click check (force: true) still runs
    const disabledUpdate = await client.callTool({
      name: 'app_set_update_settings',
      arguments: { autoCheck: false },
    });
    assert.equal(disabledUpdate.structuredContent.update.autoCheck, false);

    const skippedWhenOff = await client.callTool({
      name: 'app_check_updates',
      arguments: { force: false },
    });
    assert.equal(skippedWhenOff.structuredContent.checked, false);
    assert.equal(mock.counts.releaseChecks, 1);

    const manualCheck = await client.callTool({
      name: 'app_check_updates',
      arguments: { force: true },
    });
    assert.equal(manualCheck.structuredContent.checked, true);
    assert.equal(mock.counts.releaseChecks, 2);

    await client.callTool({
      name: 'app_set_update_settings',
      arguments: { autoCheck: true },
    });

    await client.callTool({
      name: 'app_set_language',
      arguments: { language: 'en' },
    });
    const enState = await client.callTool({ name: 'app_get_state', arguments: {} });
    assert.equal(enState.structuredContent.language, 'en');

    await client.callTool({
      name: 'app_set_language',
      arguments: { language: 'auto' },
    });

    await client.callTool({
      name: 'app_set_dispatch_mode',
      arguments: { dispatchMode: 'manual' },
    });
    const manualList = await client.callTool({ name: 'list_extra_models', arguments: {} });
    assert.equal(manualList.structuredContent.dispatchMode, 'manual');

    await client.callTool({
      name: 'app_set_dispatch_mode',
      arguments: { dispatchMode: 'auto' },
    });

    // 3. Save OpenAI, Anthropic, and Gemini providers via app-only tool
    const saveOpenAI = await client.callTool({
      name: 'app_save_provider',
      arguments: {
        name: 'Mock OpenAI',
        protocol: 'openai',
        baseUrl: `${mock.baseUrl}/v1?secret_param=should_be_stripped`,
        apiKey: 'test-openai-secret',
        enabled: true,
      },
    });
    const openaiId = saveOpenAI.structuredContent.savedProviderId;
    assert.ok(openaiId);

    // Ensure key is masked in app_get_state and never raw
    const appState = await client.callTool({ name: 'app_get_state', arguments: {} });
    const rawStateText = JSON.stringify(appState);
    assert.ok(!rawStateText.includes('test-openai-secret'), 'app_get_state must not echo raw API key');

    // 4. Auto-fetch models & verify newly fetched models default to disabled
    const fetched = await client.callTool({
      name: 'app_fetch_models',
      arguments: { id: openaiId },
    });
    assert.equal(fetched.isError, undefined, JSON.stringify(fetched));
    assert.equal(fetched.structuredContent.fetchedCount, 8);
    assert.equal(fetched.structuredContent.added, 8);
    const fetchedOpenaiModels = fetched.structuredContent.providers.find((p) => p.id === openaiId).models;
    const fetchedImageModel = fetchedOpenaiModels.find((m) => m.id === 'gpt-image-2.6');
    assert.deepEqual(fetchedImageModel.modalities, ['image_gen']);
    const fetchedAstraModel = fetchedOpenaiModels.find((m) => m.id === 'gpt-6.3-astra');
    assert.ok(fetchedAstraModel.modalities.includes('audio'), 'gpt-6.3-astra should infer audio modality');
    assert.ok(fetchedAstraModel.modalities.includes('vision'), 'gpt-6.3-astra should infer vision modality');
    const gpt4oAudioModel = fetchedOpenaiModels.find((m) => m.id === 'gpt-4o-audio-preview');
    assert.ok(gpt4oAudioModel.modalities.includes('audio'));
    assert.ok(!gpt4oAudioModel.modalities.includes('vision'), 'gpt-4o-audio-preview must not infer vision');
    assert.ok(!fetchedOpenaiModels.find((m) => m.id === 'whisper-1').modalities.includes('audio'));
    assert.ok(fetchedOpenaiModels.find((m) => m.id === 'gemini-2.5-flash').modalities.includes('audio'));
    assert.ok(!fetchedOpenaiModels.find((m) => m.id === 'gemini-2.5-flash-tts').modalities.includes('audio'));

    const emptyVisible = await client.callTool({ name: 'list_extra_models', arguments: {} });
    assert.equal(emptyVisible.structuredContent.providers.length, 0);

    // Disabled model call must fail
    const disabledCall = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: openaiId, model: 'gpt-4o-mini', prompt: 'hi' },
    });
    assert.equal(disabledCall.isError, true);

    // 5. Enable gpt-4o-mini with text + reasoning (high tier) & verify vision guard + default reasoning tier
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: openaiId,
        model: {
          id: 'gpt-4o-mini',
          label: 'GPT-4o Mini',
          enabled: true,
          modalities: ['text', 'reasoning'],
          reasoningEffort: 'high',
        },
      },
    });

    const visibleList = await client.callTool({ name: 'list_extra_models', arguments: {} });
    const visibleText = JSON.stringify(visibleList);
    assert.ok(!visibleText.includes('test-openai-secret'), 'list_extra_models must never leak API key');
    assert.ok(!visibleText.includes('should_be_stripped'), 'list_extra_models must strip query params');
    assert.ok(visibleList.content[0].text.includes('Dispatch policy: auto'), 'list_extra_models should surface dispatch policy');
    assert.ok(visibleList.content[0].text.includes('reasoning=high (user-locked)'), 'list_extra_models should surface locked reasoning tier');

    const visionBlocked = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'gpt-4o-mini',
        prompt: 'look',
        imagePaths: ['data:image/png;base64,AAAA'],
      },
    });
    assert.equal(visionBlocked.isError, true);

    // Call enabled OpenAI model without explicit reasoningEffort -> inherits model default 'high' & defaults to SSE streaming
    const openaiRes = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: 'Mock OpenAI', model: 'gpt-4o-mini', prompt: 'hello' },
    });
    assert.equal(openaiRes.isError, undefined);
    assert.ok(openaiRes.content[0].text.includes('· stream ·'));
    assert.ok(openaiRes.content[0].text.includes('openai-ok:gpt-4o-mini:high:msgs=1:cacheKey=yes:oaiCache=false:hello'));
    assert.ok(openaiRes.content[0].text.includes('mock-thought'));

    async function jobTool(name, args) {
      const response = await client.callTool({ name, arguments: args });
      assert.ok(!response.isError, JSON.stringify(response));
      return JSON.parse(response.content[0].text);
    }

    async function submit(prompt) {
      const job = await jobTool('submit_extra_model_job', { provider: openaiId, model: 'gpt-4o-mini', prompt });
      assert.ok(job.jobId);
      assert.equal(job.status, 'running');
      return job;
    }

    if (process.env.EXTRA_MODEL_LONG_TEST === '1') {
      await t.test('185s streaming job outlives a 180s host window', async () => {
        const { jobId } = await jobTool('submit_extra_model_job', {
          provider: openaiId, model: 'gpt-4o-mini', prompt: 'job-long-stream', timeoutSeconds: 240,
        });
        for (let i = 0; i < 4; i++) {
          const state = await jobTool('get_extra_model_job', { jobId, waitSeconds: 50 });
          assert.equal(state.status, i < 3 ? 'running' : 'completed');
          if (i === 3) assert.ok(state.elapsedMs > 180000);
        }
        const page = await jobTool('get_extra_model_result', { jobId });
        assert.ok(page.text.endsWith('long-frame-'.repeat(37)));
      });
    }

    await t.test('async jobs retain late usage and paginate results without waiting for EOF', async () => {
      const { jobId } = await submit('job-held-open');
      assert.equal((await jobTool('get_extra_model_job', { jobId, waitSeconds: 0 })).status, 'running');
      const done = await jobTool('get_extra_model_job', { jobId, waitSeconds: 6 });
      assert.equal(done.status, 'completed', JSON.stringify(done));
      assert.ok(done.events >= 3, JSON.stringify(done));
      const first = await jobTool('get_extra_model_result', { jobId, limit: 512 });
      assert.equal(first.text.length, 512);
      assert.equal(first.nextOffset, 512);
      const rest = await jobTool('get_extra_model_result', { jobId, offset: first.nextOffset });
      assert.equal(rest.nextOffset, null);
      const full = await jobTool('get_extra_model_result', { jobId });
      assert.equal(first.text + rest.text, full.text);
      assert.match(full.text, /\u00b7 stream \u00b7/);
      assert.match(full.text, /cached: 7\b/);
      assert.ok(full.text.includes('async-start:' + 'x'.repeat(1024) + ':end'));
    });

    await t.test('cancelling a running job closes the upstream SSE response', async () => {
      const started = once(mock.jobStreams, 'started', { signal: AbortSignal.timeout(5000) });
      const [{ jobId }] = await Promise.all([submit('job-cancel'), started]);
      const aborted = once(mock.jobStreams, 'aborted', { signal: AbortSignal.timeout(5000) });
      const [cancel, [closedEarly]] = await Promise.all([jobTool('cancel_extra_model_job', { jobId }), aborted]);
      assert.equal(cancel.status, 'cancelled');
      assert.equal(closedEarly, true);
      assert.equal((await jobTool('get_extra_model_job', { jobId })).status, 'cancelled');
    });

    await t.test('MCP cancellation aborts a direct upstream stream', async () => {
      const controller = new AbortController();
      const started = once(mock.jobStreams, 'started', { signal: AbortSignal.timeout(5000) });
      const aborted = once(mock.jobStreams, 'aborted', { signal: AbortSignal.timeout(5000) });
      const call = client.callTool({ name: 'call_extra_model', arguments: {
        provider: openaiId, model: 'gpt-4o-mini', prompt: 'job-cancel',
      } }, undefined, { signal: controller.signal });
      await started;
      controller.abort();
      await assert.rejects(call);
      assert.deepEqual(await aborted, [true]);
    });

    await t.test('jobs isolate sessions and keep activity metadata private', async () => {
      const args = { provider: openaiId, model: 'gpt-4o-mini', sessionId: 'private-session', prompt: 'job-cancel' };
      const started = once(mock.jobStreams, 'started', { signal: AbortSignal.timeout(5000) });
      const { jobId } = await jobTool('submit_extra_model_job', args);
      await started;
      try {
        const duplicate = await jobTool('submit_extra_model_job', { ...args, prompt: 'conflict' });
        const rejected = await jobTool('get_extra_model_job', { jobId: duplicate.jobId, waitSeconds: 3 });
        assert.match(rejected.error, /Session busy/);
        const other = await submit('unrelated');
        assert.equal((await jobTool('get_extra_model_job', { jobId: other.jobId, waitSeconds: 3 })).status, 'completed');
        const view = await jobTool('app_get_jobs', {});
        assert.ok(view.jobs.some(j => j.status === 'running'));
        assert.ok(!JSON.stringify(view).includes(jobId));
        assert.doesNotMatch(JSON.stringify(view), /private-session|job-cancel|async-start|conflict|unrelated|test-openai-secret/);
      } finally { await jobTool('cancel_extra_model_job', { jobId }); }
    });

    await t.test('four concurrent jobs retain distinct tickets and enforce capacity', async () => {
      const jobs = await Promise.all(Array.from({ length: 4 }, () => submit('job-cancel')));
      try {
        assert.equal(new Set(jobs.map(j => j.jobId)).size, 4);
        const refused = await client.callTool({ name: 'submit_extra_model_job', arguments: {
          provider: openaiId, model: 'gpt-4o-mini', prompt: 'fifth',
        } });
        assert.equal(refused.isError, true);
        assert.match(refused.content[0].text, /Four active/);
      } finally {
        await Promise.all(jobs.map(({jobId}) => jobTool('cancel_extra_model_job', {jobId})));
      }
      const {jobId} = await submit('unicode-\u{1f680}-end');
      const done = await jobTool('get_extra_model_job', { jobId, waitSeconds: 5 });
      assert.equal(done.status, 'completed');
      const {text} = await jobTool('get_extra_model_result', {jobId});
      const limit = text.indexOf('\u{1f680}') + 1;
      assert.ok(limit > 0);
      const page = await jobTool('get_extra_model_result', {jobId, limit});
      assert.ok(page.text.endsWith('\u{1f680}'));
      assert.equal((await jobTool('get_extra_model_result', {jobId, offset: page.nextOffset})).text, '-end');
    });

    await t.test('async jobs report upstream failure and reject unknown IDs', async () => {
      const { jobId } = await submit('trigger-long-secret-error');
      const failure = await jobTool('get_extra_model_job', { jobId, waitSeconds: 6 });
      assert.equal(failure.status, 'failed');
      assert.doesNotMatch(JSON.stringify(failure), /test-openai-secret/);
      for (const name of ['get_extra_model_job', 'get_extra_model_result', 'cancel_extra_model_job']) {
        const invalid = await client.callTool({ name, arguments: { jobId: 'bdfa00f1-9f3d-4721-b631-b8c4d5a55e41' } });
        assert.equal(invalid.isError, true, name);
      }
    });

    // Switching UI global transport to sync (non-streaming) changes default mode cleanly
    await client.callTool({
      name: 'app_set_call_settings',
      arguments: { stream: false },
    });
    const syncRes = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: 'Mock OpenAI', model: 'gpt-4o-mini', prompt: 'sync-check' },
    });
    assert.equal(syncRes.isError, undefined);
    assert.ok(syncRes.content[0].text.includes('· sync ·'));
    assert.ok(syncRes.content[0].text.includes('openai-ok:gpt-4o-mini:high:msgs=1:cacheKey=yes:oaiCache=false:sync-check'));
    await client.callTool({
      name: 'app_set_call_settings',
      arguments: { stream: true },
    });

    // Fallback: if upstream rejects stream_options in SSE mode, retry cleanly without it
    const streamOptsFallback = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: 'Mock OpenAI', model: 'gpt-4o-mini', prompt: 'reject-stream-options' },
    });
    assert.equal(streamOptsFallback.isError, undefined);
    assert.ok(streamOptsFallback.content[0].text.includes('· stream ·'));
    assert.ok(streamOptsFallback.content[0].text.includes('reject-stream-options'));

    // Multi-turn sessionId preserves prefix, reports cached tokens, and supports resetSession
    const sessTurn1 = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: 'Mock OpenAI',
        model: 'gpt-4o-mini',
        sessionId: 'review-alpha',
        systemPrompt: 'Stable reviewer prompt',
        prompt: 'turn-1-context',
      },
    });
    assert.equal(sessTurn1.isError, undefined);
    assert.ok(sessTurn1.content[0].text.includes('msgs=2:cacheKey=yes:oaiCache=false:turn-1-context'));
    assert.ok(sessTurn1.content[0].text.includes('session: review-alpha (turn 1)'));

    const sessTurn2 = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: 'Mock OpenAI',
        model: 'gpt-4o-mini',
        sessionId: 'review-alpha',
        prompt: 'turn-2-followup',
      },
    });
    assert.equal(sessTurn2.isError, undefined);
    assert.ok(sessTurn2.content[0].text.includes('msgs=4:cacheKey=yes:oaiCache=false:turn-2-followup'));
    assert.ok(sessTurn2.content[0].text.includes('cached: 1280'));
    assert.ok(sessTurn2.content[0].text.includes('session: review-alpha (turn 2)'));

    const sessReset = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: 'Mock OpenAI',
        model: 'gpt-4o-mini',
        sessionId: 'review-alpha',
        resetSession: true,
        prompt: 'fresh-turn',
      },
    });
    assert.equal(sessReset.isError, undefined);
    assert.ok(sessReset.content[0].text.includes('msgs=1:cacheKey=yes:oaiCache=false:fresh-turn'));
    assert.ok(sessReset.content[0].text.includes('session: review-alpha (turn 1)'));

    // Fallback: if upstream rejects prompt_cache_key with HTTP 400, retry cleanly without it
    const fallbackRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: 'Mock OpenAI',
        model: 'gpt-4o-mini',
        prompt: 'reject-cache-key',
      },
    });
    assert.equal(fallbackRes.isError, undefined);
    assert.ok(fallbackRes.content[0].text.includes('cacheKey=no:oaiCache=false:reject-cache-key'));

    const adaptiveOpenaiFallback = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: 'Mock OpenAI',
        model: 'gpt-4o-mini',
        reasoningEffort: 'low',
        prompt: 'require-adaptive-openai',
      },
    });
    assert.equal(adaptiveOpenaiFallback.isError, undefined);
    assert.ok(adaptiveOpenaiFallback.content[0].text.includes(':unset:msgs=1:'));

    // 6. Test Anthropic & Gemini protocols with configured default reasoningEffort
    const saveAnthropic = await client.callTool({
      name: 'app_save_provider',
      arguments: {
        name: 'Mock Anthropic',
        protocol: 'anthropic',
        baseUrl: mock.baseUrl,
        apiKey: 'test-anthropic-secret',
        enabled: true,
      },
    });
    const antId = saveAnthropic.structuredContent.savedProviderId;
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: antId,
        model: {
          id: 'claude-sonnet',
          enabled: true,
          modalities: ['text', 'vision', 'reasoning'],
          reasoningEffort: 'medium',
        },
      },
    });
    const antRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: antId,
        model: 'claude-sonnet',
        sessionId: 'ant-cache',
        systemPrompt: 'Anthropic cached system instruction',
        prompt: 'hi',
      },
    });
    assert.ok(
      antRes.content[0].text.includes(
        'anthropic-ok:claude-sonnet:budget=8192:max=10240:sysCache=true:msgCache=true:sticky=true:beta=true:turns=1',
      ),
    );
    assert.ok(antRes.content[0].text.includes('cache_write: 1024'));

    const antRes2 = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: antId,
        model: 'claude-sonnet',
        sessionId: 'ant-cache',
        prompt: 'follow-up',
      },
    });
    assert.ok(antRes2.content[0].text.includes('sysCache=true:msgCache=true:sticky=true:beta=true:turns=3'));
    assert.ok(antRes2.content[0].text.includes('cached: 1024'));
    assert.ok(antRes2.content[0].text.includes('session: ant-cache (turn 2)'));

    const adaptiveAntRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: antId,
        model: 'claude-sonnet',
        prompt: 'require-adaptive-anthropic',
      },
    });
    assert.equal(adaptiveAntRes.isError, undefined);
    assert.ok(adaptiveAntRes.content[0].text.includes(':budget=adaptive:medium:'));

    const saveGemini = await client.callTool({
      name: 'app_save_provider',
      arguments: {
        name: 'Mock Gemini',
        protocol: 'gemini',
        baseUrl: mock.baseUrl,
        apiKey: 'test-gemini-secret',
        enabled: true,
      },
    });
    const gemId = saveGemini.structuredContent.savedProviderId;
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: gemId,
        model: {
          id: 'gemini-custom',
          enabled: true,
          modalities: ['text', 'reasoning'],
          reasoningEffort: 'low',
        },
      },
    });
    const gemRes = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: gemId, model: 'gemini-custom', prompt: 'hi' },
    });
    assert.ok(gemRes.content[0].text.includes('gemini-ok:budget=2048'));
    assert.ok(gemRes.content[0].text.includes('cached: 2'));

    // 7. Regression: upstream non-2xx error >600 chars with API key across byte 600 must redact before slicing
    const boundaryErr = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'gpt-4o-mini',
        prompt: 'trigger-long-secret-error',
      },
    });
    assert.equal(boundaryErr.isError, true);
    const boundaryErrText = boundaryErr.content[0].text;
    assert.ok(boundaryErrText.includes('HTTP 502:'), `Expected HTTP 502 error, got: ${boundaryErrText}`);
    assert.ok(boundaryErrText.includes('[REDACTED]'), `Expected [REDACTED] marker in error: ${boundaryErrText}`);
    assert.ok(!boundaryErrText.includes('test-openai-secret'), 'Must not leak full API key');
    assert.ok(!boundaryErrText.includes('test-opena'), 'Must not leak API key prefix across 600-char boundary');

    // 8. Regression: Anthropic and Gemini reject system-only messages locally without calling upstream
    const anthropicCallsBefore = mock.counts.anthropic;
    const antSystemOnly = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: antId,
        model: 'claude-sonnet',
        messages: [{ role: 'system', content: 'You are a strict reviewer.' }],
      },
    });
    assert.equal(antSystemOnly.isError, true);
    assert.match(antSystemOnly.content[0].text, /non-system/i);
    assert.equal(mock.counts.anthropic, anthropicCallsBefore, 'Anthropic system-only call must not hit upstream');

    const geminiCallsBefore = mock.counts.gemini;
    const gemSystemOnly = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: gemId,
        model: 'gemini-custom',
        messages: [{ role: 'system', content: 'You are a strict reviewer.' }],
      },
    });
    assert.equal(gemSystemOnly.isError, true);
    assert.match(gemSystemOnly.content[0].text, /non-system/i);
    assert.equal(mock.counts.gemini, geminiCallsBefore, 'Gemini system-only call must not hit upstream');

    // 9. Zero-copy filePaths attachment, line slicing, and secret-file / plugin-data guards
    const sampleFile = path.join(tmpDir, 'workspace-sample.ts');
    const envFile = path.join(tmpDir, '.env');
    await fs.writeFile(sampleFile, 'line-one\nconst answer = 42;\nline-three\n', 'utf8');
    await fs.writeFile(envFile, 'SECRET_KEY=do-not-attach\n', 'utf8');

    // Because tmpDir IS the server's dataDir in this test, attaching a file inside tmpDir must be blocked!
    const blockedDataDirRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'gpt-4o-mini',
        filePaths: [path.join(tmpDir, 'providers.json')],
        prompt: 'read secrets',
      },
    });
    assert.equal(blockedDataDirRes.isError, true);
    assert.match(blockedDataDirRes.content[0].text, /Access denied/i);

    const externalWorkDir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-model-work-'));
    try {
      const workCode = path.join(externalWorkDir, 'demo.ts');
      const workEnv = path.join(externalWorkDir, '.env');
      await fs.writeFile(workCode, 'alpha\nbeta-secret-value\ngamma\n', 'utf8');
      await fs.writeFile(workEnv, 'API_TOKEN=never\n', 'utf8');

      const blockedEnvRes = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-4o-mini',
          filePaths: [workEnv],
          prompt: 'read env',
        },
      });
      assert.equal(blockedEnvRes.isError, true);
      assert.match(blockedEnvRes.content[0].text, /Access denied/i);

      const attachedRes = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-4o-mini',
          sessionId: 'filepaths-sess',
          filePaths: [`${workCode}#L2-L2`],
          prompt: 'check line 2',
        },
      });
      assert.equal(attachedRes.isError, undefined, JSON.stringify(attachedRes));
      assert.ok(attachedRes.content[0].text.includes('files: 1'));
      assert.ok(attachedRes.content[0].text.includes('beta-secret-value'));
      assert.ok(!attachedRes.content[0].text.includes('alpha'));
    } finally {
      await fs.rm(externalWorkDir, { recursive: true, force: true });
    }

    // 10. Configurable max timeout wait (e.g. 5s) aborts stalled upstream cleanly without leaking API key
    await client.callTool({
      name: 'app_set_call_settings',
      arguments: { requestTimeoutSeconds: 5 },
    });
    const timeoutRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'gpt-4o-mini',
        prompt: 'trigger-slow-timeout',
      },
    });
    assert.equal(timeoutRes.isError, true);
    assert.match(timeoutRes.content[0].text, /max wait timeout of 5s/i);
    assert.ok(!timeoutRes.content[0].text.includes('test-openai-secret'));
    await client.callTool({
      name: 'app_set_call_settings',
      arguments: { requestTimeoutSeconds: 180 },
    });

    // 11. Image generation (/v1/images/generations), editing (/v1/images/edits), and fallback reroute
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: openaiId,
        model: {
          id: 'gpt-image-2.6',
          enabled: true,
          modalities: ['text', 'tools', 'image_gen'],
        },
      },
    });
    const genImgOutDir = path.join(tmpDir, 'generated-images');
    const imgGenRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'gpt-image-2.6',
        prompt: 'blue sphere icon',
        imageSize: '1024x1024',
        imageQuality: 'high',
        outputDir: genImgOutDir,
      },
    });
    assert.equal(imgGenRes.isError, undefined, JSON.stringify(imgGenRes));
    assert.ok(imgGenRes.content[0].text.includes('· image ·'));
    assert.ok(imgGenRes.content[0].text.includes('images: 1'));
    assert.ok(imgGenRes.content[0].text.includes('gen:gpt-image-2.6:1024x1024:high:blue sphere icon'));
    const generatedFiles = await fs.readdir(genImgOutDir);
    assert.equal(generatedFiles.length, 1);

    const imgEditRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'gpt-image-2.6',
        prompt: 'make it golden',
        imagePaths: [path.join(genImgOutDir, generatedFiles[0])],
        outputDir: genImgOutDir,
      },
    });
    assert.equal(imgEditRes.isError, undefined, JSON.stringify(imgEditRes));
    assert.ok(imgEditRes.content[0].text.includes('edit-ok:true'));

    // Fallback: custom model ID tagged [text, image_gen] reroutes from /chat/completions -> /images/generations
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: openaiId,
        model: {
          id: 'custom-image-reroute',
          enabled: true,
          modalities: ['text', 'image_gen'],
        },
      },
    });
    const rerouteImgRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'custom-image-reroute',
        prompt: 'paint sunset',
        outputDir: genImgOutDir,
      },
    });
    assert.equal(rerouteImgRes.isError, undefined, JSON.stringify(rerouteImgRes));
    assert.ok(rerouteImgRes.content[0].text.includes('gen:custom-image-reroute:default:default:paint sunset'));

    // 12. Claude model via OpenAI protocol injects cache_control & falls back cleanly if rejected
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: openaiId,
        model: {
          id: 'claude-opus-5-5',
          enabled: true,
          modalities: ['text', 'vision', 'reasoning'],
        },
      },
    });
    const claudeOpenaiRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'claude-opus-5-5',
        systemPrompt: 'Static Claude system prompt',
        prompt: 'hello claude via openai',
      },
    });
    assert.equal(claudeOpenaiRes.isError, undefined, JSON.stringify(claudeOpenaiRes));
    assert.ok(claudeOpenaiRes.content[0].text.includes('oaiCache=true:'));
    assert.ok(claudeOpenaiRes.content[0].text.includes('cache_write: 512'));

    const claudeCacheFallback = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'claude-opus-5-5',
        prompt: 'reject-openai-cache-control',
      },
    });
    assert.equal(claudeCacheFallback.isError, undefined, JSON.stringify(claudeCacheFallback));
    assert.ok(claudeCacheFallback.content[0].text.includes('oaiCache=false:reject-openai-cache-control'));

    // 13. Native audio input recognition (OpenAI input_audio & Gemini inlineData) + validation guardrails
    const audioBlocked = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: openaiId,
        model: 'gpt-4o-mini',
        prompt: 'transcribe audio',
        audioPaths: ['data:audio/wav;base64,QUJDRA=='],
      },
    });
    assert.equal(audioBlocked.isError, true);
    assert.match(audioBlocked.content[0].text, /does not have the "audio" modality/i);

    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: openaiId,
        model: {
          id: 'gpt-6.3-astra',
          enabled: true,
          modalities: ['text', 'vision', 'audio', 'reasoning', 'tools'],
          reasoningEffort: 'auto',
        },
      },
    });

    const audioWorkDir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-model-audio-'));
    try {
      const wavFile = path.join(audioWorkDir, 'clip.wav');
      const mp3File = path.join(audioWorkDir, 'voice.mp3');
      const flacFile = path.join(audioWorkDir, 'lossless.flac');
      const pngFile = path.join(audioWorkDir, 'frame.png');
      const hugeWavFile = path.join(audioWorkDir, 'too-big.wav');
      const midWavA = path.join(audioWorkDir, 'mid-a.wav');
      const midWavB = path.join(audioWorkDir, 'mid-b.wav');
      const blockedSiblingAudio = path.join(tmpDir, 'sibling-leak.wav');
      await fs.writeFile(wavFile, Buffer.from('RIFF12345678')); // 12 bytes
      await fs.writeFile(mp3File, Buffer.from('ID3audio')); // 8 bytes
      await fs.writeFile(flacFile, Buffer.from('fLaCdata')); // 8 bytes
      await fs.writeFile(pngFile, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])); // 8 bytes
      await fs.writeFile(hugeWavFile, Buffer.alloc(15 * 1024 * 1024 + 16));
      await fs.writeFile(midWavA, Buffer.alloc(11 * 1024 * 1024));
      await fs.writeFile(midWavB, Buffer.alloc(11 * 1024 * 1024));
      await fs.writeFile(blockedSiblingAudio, Buffer.from('RIFFsecret'));

      const oaiAudioMixed = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          reasoningEffort: 'high',
          imagePaths: [pngFile],
          audioPaths: [wavFile, mp3File],
          prompt: 'describe image and audio',
        },
      });
      assert.equal(oaiAudioMixed.isError, undefined, JSON.stringify(oaiAudioMixed));
      assert.ok(oaiAudioMixed.content[0].text.includes('· audio: 2'));
      assert.ok(
        oaiAudioMixed.content[0].text.includes(
          'openai-ok:gpt-6.3-astra:high:msgs=1:cacheKey=yes:oaiCache=false:imgs=1:audio=[wav:12,mp3:8]:describe image and audio',
        ),
        `Unexpected mixed audio output: ${oaiAudioMixed.content[0].text}`,
      );

      // Compatibility retry (e.g. rejecting prompt_cache_key) must preserve attached audio parts
      const oaiAudioRetry = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          audioPaths: [wavFile],
          prompt: 'reject-cache-key',
        },
      });
      assert.equal(oaiAudioRetry.isError, undefined, JSON.stringify(oaiAudioRetry));
      assert.ok(
        oaiAudioRetry.content[0].text.includes('cacheKey=no:oaiCache=false:imgs=0:audio=[wav:12]:reject-cache-key'),
        `Retry lost audio: ${oaiAudioRetry.content[0].text}`,
      );

      // OpenAI Chat Completions rejects .flac cleanly before upstream request
      const oaiUnsupportedAudio = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          audioPaths: [flacFile],
          prompt: 'listen flac',
        },
      });
      assert.equal(oaiUnsupportedAudio.isError, true);
      assert.match(oaiUnsupportedAudio.content[0].text, /Unsupported audio format "\.flac" for OpenAI Chat Completions/i);

      // Reject > 15 MiB individual audio file & > 20 MiB aggregate audio budget before reading second file
      const oversizedAudio = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          audioPaths: [hugeWavFile],
          prompt: 'too huge',
        },
      });
      assert.equal(oversizedAudio.isError, true);
      assert.match(oversizedAudio.content[0].text, /exceeds 15 MiB limit/i);

      const aggregateOversizedAudio = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          audioPaths: [midWavA, midWavB],
          prompt: 'too huge combined',
        },
      });
      assert.equal(aggregateOversizedAudio.isError, true);
      assert.match(aggregateOversizedAudio.content[0].text, /Total attached media size exceeds 20 MiB limit/i);

      // Reject > 10 attachments & malformed base64 data URLs ('YQ==AAAA') & plugin dataDir audio
      const tooManyAudio = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          audioPaths: Array.from({ length: 11 }, () => wavFile),
          prompt: 'too many files',
        },
      });
      assert.equal(tooManyAudio.isError, true);
      assert.match(tooManyAudio.content[0].text, /At most 10 image\/audio attachments/i);

      const badBase64Audio = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          audioPaths: ['data:audio/wav;base64,YQ==AAAA'],
          prompt: 'malformed b64',
        },
      });
      assert.equal(badBase64Audio.isError, true);
      assert.match(badBase64Audio.content[0].text, /Invalid base64 encoding/i);

      const dataDirAudioDenied = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          audioPaths: [blockedSiblingAudio],
          prompt: 'read dataDir audio',
        },
      });
      assert.equal(dataDirAudioDenied.isError, true);
      assert.match(dataDirAudioDenied.content[0].text, /Access denied/i);

      // Session history must NOT satisfy audio current-turn requirement if current turn is system-only
      await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          sessionId: 'audio-sess-check',
          prompt: 'initial turn',
        },
      });
      const systemTurnWithAudio = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-6.3-astra',
          sessionId: 'audio-sess-check',
          messages: [{ role: 'system', content: 'system override only' }],
          audioPaths: [wavFile],
        },
      });
      assert.equal(systemTurnWithAudio.isError, true);
      assert.match(systemTurnWithAudio.content[0].text, /requires at least one user message or prompt in the current call/i);

      // Gemini Native supports flac/wav + data:audio/x-m4a alias normalized to audio/mp4 (+ mixed image + audio)
      await client.callTool({
        name: 'app_upsert_model',
        arguments: {
          providerId: gemId,
          model: {
            id: 'gemini-custom',
            enabled: true,
            modalities: ['text', 'vision', 'audio', 'reasoning'],
            reasoningEffort: 'low',
          },
        },
      });
      const gemAudioRes = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: gemId,
          model: 'gemini-custom',
          imagePaths: [pngFile],
          audioPaths: [flacFile, 'data:audio/x-m4a;base64,AAAA'],
          prompt: 'listen native audio',
        },
      });
      assert.equal(gemAudioRes.isError, undefined, JSON.stringify(gemAudioRes));
      assert.ok(gemAudioRes.content[0].text.includes('· audio: 2'));
      assert.ok(
        gemAudioRes.content[0].text.includes('inline=[image/png:8,audio/flac:8,audio/mp4:3]'),
        `Unexpected Gemini audio output: ${gemAudioRes.content[0].text}`,
      );

      // list_extra_models({ modality: 'audio' }) filters accurately
      const audioFilteredList = await client.callTool({
        name: 'list_extra_models',
        arguments: { modality: 'audio' },
      });
      assert.equal(audioFilteredList.isError, undefined);
      assert.ok(audioFilteredList.content[0].text.includes('gpt-6.3-astra'));
      assert.ok(audioFilteredList.content[0].text.includes('gemini-custom'));
      assert.ok(!audioFilteredList.content[0].text.includes('gpt-4o-mini'));

      // Anthropic protocol rejects audioPaths with protocol-specific error even BEFORE audio modality chip is set
      const antCountBeforeAudio = mock.counts.anthropic;
      const antAudioRejected = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: antId,
          model: 'claude-sonnet',
          audioPaths: [wavFile],
          prompt: 'listen claude',
        },
      });
      assert.equal(antAudioRejected.isError, true);
      assert.match(antAudioRejected.content[0].text, /Anthropic protocol does not currently support audioPaths/i);
      assert.equal(mock.counts.anthropic, antCountBeforeAudio);

      // Image generation endpoints reject audioPaths with endpoint error even without audio modality chip
      const imgGenAudioRejected = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'gpt-image-2.6',
          audioPaths: [wavFile],
          prompt: 'paint sound',
        },
      });
      assert.equal(imgGenAudioRejected.isError, true);
      assert.match(imgGenAudioRejected.content[0].text, /audioPaths cannot be used with image generation endpoints/i);

      // Non-image-gen custom model tagged [text, audio] with upstream reroute error must NOT fallback to /images/generations
      await client.callTool({
        name: 'app_upsert_model',
        arguments: {
          providerId: openaiId,
          model: {
            id: 'custom-image-reroute',
            enabled: true,
            modalities: ['text', 'audio'],
          },
        },
      });
      const noRerouteAudio = await client.callTool({
        name: 'call_extra_model',
        arguments: {
          provider: openaiId,
          model: 'custom-image-reroute',
          audioPaths: [wavFile],
          prompt: 'do not drop audio',
        },
      });
      assert.equal(noRerouteAudio.isError, true);
      assert.match(noRerouteAudio.content[0].text, /HTTP 400:/i);
    } finally {
      await fs.rm(audioWorkDir, { recursive: true, force: true });
    }

    // 14. Opt-in OpenAI sendStoreFalse (Codex / Cockpit Tools cache compatibility) & field-scoped fallbacks
    const saveStoreProvider = await client.callTool({
      name: 'app_save_provider',
      arguments: {
        name: 'Mock Codex Proxy',
        protocol: 'openai',
        baseUrl: `${mock.baseUrl}/v1`,
        apiKey: 'test-openai-secret',
        enabled: true,
        sendStoreFalse: true,
      },
    });
    const storeProvId = saveStoreProvider.structuredContent.savedProviderId;
    const stateWithStore = await client.callTool({ name: 'app_get_state', arguments: {} });
    assert.equal(
      stateWithStore.structuredContent.providers.find((p) => p.id === storeProvId).sendStoreFalse,
      true,
    );

    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: storeProvId,
        model: {
          id: 'gpt-6.3-astra',
          enabled: true,
          modalities: ['text', 'vision', 'audio', 'reasoning', 'tools'],
          reasoningEffort: 'auto',
        },
      },
    });
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: storeProvId,
        model: {
          id: 'claude-opus-5-5',
          enabled: true,
          modalities: ['text', 'reasoning'],
          reasoningEffort: 'auto',
        },
      },
    });

    // Sends store: false alongside prompt_cache_key on non-Claude OpenAI model
    const storeSentRes = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: storeProvId, model: 'gpt-6.3-astra', prompt: 'store-check' },
    });
    assert.equal(storeSentRes.isError, undefined, JSON.stringify(storeSentRes));
    assert.ok(
      storeSentRes.content[0].text.includes('cacheKey=yes:oaiCache=false:store=false:store-check'),
      `Expected store=false in response: ${storeSentRes.content[0].text}`,
    );

    // Claude models skip store: false even when provider enables sendStoreFalse
    const claudeNoStoreRes = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: storeProvId, model: 'claude-opus-5-5', prompt: 'claude-skip-store' },
    });
    assert.equal(claudeNoStoreRes.isError, undefined, JSON.stringify(claudeNoStoreRes));
    assert.ok(!claudeNoStoreRes.content[0].text.includes(':store='));

    // Rejecting stream_options with "Unknown parameter: stream_options" must NOT collaterally disable prompt_cache_key or store: false
    const unknownStreamOptsRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: storeProvId,
        model: 'gpt-6.3-astra',
        prompt: 'reject-unknown-stream-options',
      },
    });
    assert.equal(unknownStreamOptsRes.isError, undefined, JSON.stringify(unknownStreamOptsRes));
    assert.ok(
      unknownStreamOptsRes.content[0].text.includes(
        'cacheKey=yes:oaiCache=false:store=false:reject-unknown-stream-options',
      ),
      `Unexpected stream_options fallback output: ${unknownStreamOptsRes.content[0].text}`,
    );

    // Rejecting prompt_cache_key must STILL preserve store: false (decoupled from useCacheKey)
    const cacheRejectedKeepStore = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: storeProvId, model: 'gpt-6.3-astra', prompt: 'reject-cache-key' },
    });
    assert.equal(cacheRejectedKeepStore.isError, undefined, JSON.stringify(cacheRejectedKeepStore));
    assert.ok(
      cacheRejectedKeepStore.content[0].text.includes(
        'cacheKey=no:oaiCache=false:store=false:reject-cache-key',
      ),
      `store=false should remain when cacheKey is rejected: ${cacheRejectedKeepStore.content[0].text}`,
    );

    // Separate model target: rejecting store with "Unknown parameter: store" must NOT collaterally kill prompt_cache_key
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: storeProvId,
        model: {
          id: 'gpt-4o-mini',
          enabled: true,
          modalities: ['text'],
        },
      },
    });
    const storeRejectedKeepCacheKey = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: storeProvId, model: 'gpt-4o-mini', prompt: 'reject-store' },
    });
    assert.equal(storeRejectedKeepCacheKey.isError, undefined, JSON.stringify(storeRejectedKeepCacheKey));
    assert.ok(
      storeRejectedKeepCacheKey.content[0].text.includes('cacheKey=yes:oaiCache=false:reject-store'),
      `prompt_cache_key must survive store rejection: ${storeRejectedKeepCacheKey.content[0].text}`,
    );

    // Regression: rejecting `reasoning effort "none"` must NOT poison store:false, prompt_cache_key, or valid tiers like "low"
    await client.callTool({
      name: 'app_upsert_model',
      arguments: {
        providerId: storeProvId,
        model: {
          id: 'gpt-6.3-astra-probe',
          enabled: true,
          modalities: ['text', 'reasoning'],
          reasoningEffort: 'auto',
        },
      },
    });
    const noneRejectedRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: storeProvId,
        model: 'gpt-6.3-astra-probe',
        reasoningEffort: 'none',
        prompt: 'reject-reasoning-none',
      },
    });
    assert.equal(noneRejectedRes.isError, undefined, JSON.stringify(noneRejectedRes));
    assert.ok(
      noneRejectedRes.content[0].text.includes(
        'gpt-6.3-astra-probe:unset:msgs=1:cacheKey=yes:oaiCache=false:store=false:reject-reasoning-none',
      ),
      `reasoning=none rejection poisoned store/cacheKey: ${noneRejectedRes.content[0].text}`,
    );

    const lowAfterNoneRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: storeProvId,
        model: 'gpt-6.3-astra-probe',
        reasoningEffort: 'low',
        prompt: 'after-none-low-check',
      },
    });
    assert.equal(lowAfterNoneRes.isError, undefined, JSON.stringify(lowAfterNoneRes));
    assert.ok(
      lowAfterNoneRes.content[0].text.includes(
        'gpt-6.3-astra-probe:low:msgs=1:cacheKey=yes:oaiCache=false:store=false:after-none-low-check',
      ),
      `reasoning=low/store/cacheKey must survive prior none rejection: ${lowAfterNoneRes.content[0].text}`,
    );

    // Regression: unnamed "Additional properties are not allowed" caused by stream_options must probe in isolation and NOT poison store/cacheKey
    const unnamedProbeRes = await client.callTool({
      name: 'call_extra_model',
      arguments: {
        provider: storeProvId,
        model: 'gpt-6.3-astra-probe',
        reasoningEffort: 'low',
        prompt: 'reject-unnamed-stream-options',
      },
    });
    assert.equal(unnamedProbeRes.isError, undefined, JSON.stringify(unnamedProbeRes));
    assert.ok(
      unnamedProbeRes.content[0].text.includes(
        'gpt-6.3-astra-probe:low:msgs=1:cacheKey=yes:oaiCache=false:store=false:reject-unnamed-stream-options',
      ),
      `Unnamed probe poisoned store/cacheKey: ${unnamedProbeRes.content[0].text}`,
    );
    // Regression: OpenAI audio fallback to /v1/responses when chat->responses rejects input_audio
    await t.test('OpenAI audio falls back to /v1/responses with audio_url data URL', async () => {
      const mediaTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-model-resp-audio-'));
      try {
        const wavPath = path.join(mediaTmpDir, 'tone.wav');
        const pngPath = path.join(mediaTmpDir, 'pixel.png');
        const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'binary');
        const pngBytes = Buffer.from(
          '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
          'hex',
        );
        await fs.writeFile(wavPath, wavBytes);
        await fs.writeFile(pngPath, pngBytes);

        await client.callTool({
          name: 'app_upsert_model',
          arguments: {
            providerId: storeProvId,
            model: {
              id: 'gpt-6.3-astra-audio-resp',
              enabled: true,
              modalities: ['text', 'vision', 'audio', 'reasoning', 'tools'],
              reasoningEffort: 'auto',
            },
          },
        });

        // (a) Streaming fallback with audio + image + system prompt + reasoning + maxTokens + store:false
        const respBefore = mock.counts.responses;
        const streamFallback = await client.callTool({
          name: 'call_extra_model',
          arguments: {
            provider: storeProvId,
            model: 'gpt-6.3-astra-audio-resp',
            sessionId: 'resp-audio-sess',
            systemPrompt: 'Analyze audio concisely.',
            prompt: 'trigger-responses-audio-fallback reject-responses-temp',
            audioPaths: [wavPath],
            imagePaths: [pngPath],
            reasoningEffort: 'low',
            temperature: 0.2,
            maxTokens: 256,
            stream: true,
          },
        });
        assert.equal(streamFallback.isError, undefined, JSON.stringify(streamFallback));
        assert.equal(mock.counts.responses - respBefore, 2, 'Should retry once after temperature rejection');
        const sText = streamFallback.content[0].text;
        assert.ok(sText.includes('stream'), sText);
        assert.ok(sText.includes('150 tokens (cached: 96)'), sText);
        assert.ok(sText.includes('resp-thought'), sText);
        assert.ok(
          sText.includes(
            'resp-ok:model=gpt-6.3-astra-audio-resp:audio=1:imgs=1:temp=unset:max=256:effort=low:cacheKey=yes:store=false:hasCacheCtrl=false',
          ),
          sText,
        );
        assert.ok(sText.includes('session: resp-audio-sess (turn 1)'), sText);
        const sentPayload = mock.lastResponsesPayloads.at(-1);
        const userMsg = sentPayload.input.findLast((m) => m.role === 'user');
        const audioPart = userMsg.content.find((p) => p.type === 'input_audio');
        const imagePart = userMsg.content.find((p) => p.type === 'input_image');
        assert.equal(audioPart.audio_url, `data:audio/wav;base64,${wavBytes.toString('base64')}`);
        assert.equal(audioPart.input_audio, undefined);
        assert.equal(imagePart.image_url, `data:image/png;base64,${pngBytes.toString('base64')}`);
        assert.equal(sentPayload.stream_options, undefined);

        // (b) Non-streaming fallback parses output[].content[], reasoning summary, usage & session turn 2
        const syncFallback = await client.callTool({
          name: 'call_extra_model',
          arguments: {
            provider: storeProvId,
            model: 'gpt-6.3-astra-audio-resp',
            sessionId: 'resp-audio-sess',
            prompt: 'trigger-responses-audio-fallback',
            audioPaths: [wavPath],
            reasoningEffort: 'medium',
            maxTokens: 128,
            stream: false,
          },
        });
        assert.equal(syncFallback.isError, undefined, JSON.stringify(syncFallback));
        const syncText = syncFallback.content[0].text;
        assert.ok(syncText.includes('sync'), syncText);
        assert.ok(syncText.includes('150 tokens (cached: 96)'), syncText);
        assert.ok(syncText.includes('resp-json-thought'), syncText);
        assert.ok(
          syncText.includes(
            'resp-ok:model=gpt-6.3-astra-audio-resp:audio=1:imgs=0:temp=unset:max=128:effort=medium:cacheKey=yes:store=false:hasCacheCtrl=false',
          ),
          syncText,
        );
        assert.ok(syncText.includes('session: resp-audio-sess (turn 2)'), syncText);

        // (b2) Streaming response.failed surfaces error cleanly
        const failedStream = await client.callTool({
          name: 'call_extra_model',
          arguments: {
            provider: storeProvId,
            model: 'gpt-6.3-astra-audio-resp',
            prompt: 'trigger-responses-audio-fallback responses-audio-fail',
            audioPaths: [wavPath],
            stream: true,
          },
        });
        assert.equal(failedStream.isError, true);
        assert.match(failedStream.content[0].text, /synthetic-responses-failure/);

        // (b3) Streaming response.incomplete still returns partial text and usage
        const incompleteStream = await client.callTool({
          name: 'call_extra_model',
          arguments: {
            provider: storeProvId,
            model: 'gpt-6.3-astra-audio-resp',
            prompt: 'trigger-responses-audio-fallback responses-audio-incomplete',
            audioPaths: [wavPath],
            stream: true,
          },
        });
        assert.equal(incompleteStream.isError, undefined, JSON.stringify(incompleteStream));
        assert.ok(incompleteStream.content[0].text.includes('150 tokens (cached: 96)'));

        // (c) No audio OR ordinary 400 with audio must NOT trigger /v1/responses fallback
        const respCountStable = mock.counts.responses;
        const noAudioMatch = await client.callTool({
          name: 'call_extra_model',
          arguments: {
            provider: storeProvId,
            model: 'gpt-6.3-astra-audio-resp',
            prompt: 'trigger-responses-audio-fallback',
            stream: true,
          },
        });
        assert.equal(noAudioMatch.isError, true);
        const ordinaryAudioErr = await client.callTool({
          name: 'call_extra_model',
          arguments: {
            provider: storeProvId,
            model: 'gpt-6.3-astra-audio-resp',
            prompt: 'trigger-ordinary-audio-400',
            audioPaths: [wavPath],
            stream: true,
          },
        });
        assert.equal(ordinaryAudioErr.isError, true);
        assert.match(ordinaryAudioErr.content[0].text, /sample rate/);
        assert.equal(mock.counts.responses, respCountStable, 'Must not fall back to /v1/responses');
      } finally {
        await fs.rm(mediaTmpDir, { recursive: true, force: true });
      }
    });
  } finally {
    await client.close();
    await mock.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Server exits cleanly on stdin EOF without leaving orphan process', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'extra-model-eof-'));
  try {
    const child = spawn('node', [serverEntry, `--data-dir=${tmpDir}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exitPromise = new Promise((resolve) => {
      child.on('exit', (code) => resolve(code));
    });
    child.stdin.end();
    const exitCode = await Promise.race([
      exitPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Process did not exit on EOF')), 3000)),
    ]);
    assert.equal(exitCode, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
