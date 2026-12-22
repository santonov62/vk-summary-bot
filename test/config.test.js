import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// config.js читает окружение при импорте, поэтому каждый случай — в отдельном процессе
function fallback(env) {
  const code = "import('./src/config.js').then(({ config }) => console.log(JSON.stringify(config.llmFallback)))";
  return JSON.parse(execFileSync(process.execPath, ['-e', code], {
    cwd: new URL('..', import.meta.url),
    env: { VK_GROUP_TOKEN: 'x', NVIDIA_API_KEY: 'x', SPIDERSSENSE_API_KEY: 'x', LLM_PROVIDER: 'nvidia', NVIDIA_MODEL: 'main', ...env },
  }));
}

describe('запасной провайдер', () => {
  it('none или пусто — без запасного, даже если задана модель', () => {
    assert.equal(fallback({ LLM_FALLBACK: 'none', LLM_FALLBACK_MODEL: 'spare' }), null);
    assert.equal(fallback({}), null);
  });

  it('тот же провайдер с другой моделью', () => {
    const p = fallback({ LLM_FALLBACK: 'nvidia', LLM_FALLBACK_MODEL: 'spare' });
    assert.equal(p.model, 'spare');
    assert.notEqual(p.title, 'NVIDIA', 'в логе модели должны различаться');
  });

  it('тот же провайдер с той же моделью — без запасного', () => {
    assert.equal(fallback({ LLM_FALLBACK: 'nvidia' }), null);
    assert.equal(fallback({ LLM_FALLBACK: 'nvidia', LLM_FALLBACK_MODEL: 'main' }), null);
  });

  it('другой провайдер: своя модель или LLM_FALLBACK_MODEL', () => {
    assert.equal(fallback({ LLM_FALLBACK: 'spiderssense', SPIDERSSENSE_MODEL: 'own' }).model, 'own');
    assert.equal(fallback({ LLM_FALLBACK: 'spiderssense', LLM_FALLBACK_MODEL: 'spare' }).model, 'spare');
  });
});
