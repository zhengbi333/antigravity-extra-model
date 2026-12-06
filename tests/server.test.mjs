import test from 'node:test';
import assert from 'node:assert/strict';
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
  const counts = { anthropic: 0, gemini: 0, releaseChecks: 0 };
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
          data: [{ id: 'gpt-4o-mini' }, { id: 'deepseek-reasoner' }],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.startsWith('/v1/chat/completions')) {
      const payload = JSON.parse(bodyText);
      const lastMsg = payload.messages.at(-1)?.content;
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
      const isMultiTurn = payload.messages.filter((m) => m.role !== 'system').length >= 3;
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: `openai-ok:${payload.model}:${payload.reasoning_effort ?? 'unset'}:msgs=${payload.messages.length}:cacheKey=${payload.prompt_cache_key ? 'yes' : 'no'}:${lastMsg}`,
                reasoning_content: 'mock-thought',
              },
            },
          ],
          usage: {
            prompt_tokens: isMultiTurn ? 1500 : 10,
            completion_tokens: 5,
            total_tokens: isMultiTurn ? 1505 : 15,
            prompt_tokens_details: { cached_tokens: isMultiTurn ? 1280 : 0 },
          },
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
      res.end(
        JSON.stringify({
          stop_reason: 'end_turn',
          content: [
            {
              type: 'text',
              text: `anthropic-ok:${payload.model}:budget=${payload.thinking?.budget_tokens ?? 'none'}:max=${payload.max_tokens}:sysCache=${sysCached}:msgCache=${msgCached}:turns=${payload.messages.length}`,
            },
          ],
          usage: {
            input_tokens: 8,
            output_tokens: 4,
            cache_read_input_tokens: isMultiTurn ? 1024 : 0,
            cache_creation_input_tokens: isMultiTurn ? 128 : 1024,
          },
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.includes('/v1beta/models/')) {
      counts.gemini += 1;
      assert.equal(req.headers['x-goog-api-key'], 'test-gemini-secret');
      const payload = JSON.parse(bodyText);
      assert.ok(Array.isArray(payload.contents) && payload.contents.length > 0, 'Gemini contents must not be empty');
      res.end(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: `gemini-ok:budget=${payload.generationConfig?.thinkingConfig?.thinkingBudget ?? 'unset'}`,
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 3,
            candidatesTokenCount: 2,
            totalTokenCount: 5,
            cachedContentTokenCount: 2,
          },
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
    counts,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('Extra Model MCP server end-to-end UI resource, key isolation, multi-protocol dispatch, and clean shutdown', async () => {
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

    // Verify default dispatchMode is 'auto', language is 'auto', and update autoCheck is true (12h)
    const initialAppState = await client.callTool({ name: 'app_get_state', arguments: {} });
    assert.equal(initialAppState.structuredContent.dispatchMode, 'auto');
    assert.equal(initialAppState.structuredContent.language, 'auto');
    assert.equal(initialAppState.structuredContent.update.autoCheck, true);
    assert.equal(initialAppState.structuredContent.update.checkIntervalHours, 12);
    assert.equal(initialAppState.structuredContent.update.hasUpdate, false);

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
    assert.equal(fetched.structuredContent.fetchedCount, 2);
    assert.equal(fetched.structuredContent.added, 2);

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

    // Call enabled OpenAI model without explicit reasoningEffort -> inherits model default 'high'
    const openaiRes = await client.callTool({
      name: 'call_extra_model',
      arguments: { provider: 'Mock OpenAI', model: 'gpt-4o-mini', prompt: 'hello' },
    });
    assert.equal(openaiRes.isError, undefined);
    assert.ok(openaiRes.content[0].text.includes('openai-ok:gpt-4o-mini:high:msgs=1:cacheKey=yes:hello'));
    assert.ok(openaiRes.content[0].text.includes('mock-thought'));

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
    assert.ok(sessTurn1.content[0].text.includes('msgs=2:cacheKey=yes:turn-1-context'));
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
    assert.ok(sessTurn2.content[0].text.includes('msgs=4:cacheKey=yes:turn-2-followup'));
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
    assert.ok(sessReset.content[0].text.includes('msgs=1:cacheKey=yes:fresh-turn'));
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
    assert.ok(fallbackRes.content[0].text.includes('cacheKey=no:reject-cache-key'));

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
        'anthropic-ok:claude-sonnet:budget=8192:max=10240:sysCache=true:msgCache=true:turns=1',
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
    assert.ok(antRes2.content[0].text.includes('sysCache=true:msgCache=true:turns=3'));
    assert.ok(antRes2.content[0].text.includes('cached: 1024'));
    assert.ok(antRes2.content[0].text.includes('session: ant-cache (turn 2)'));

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
