/**
 * Full verification suite for dsh-nce:
 *
 *   1. rebuild the client bundle from the fragments (`build-client`)
 *   2. the layering contract holds (`check-architecture`)
 *   3. the client bundle loads and renders every page (`test-client-load`)
 *   4. built-in data hygiene, IPA and OCR-junk guards (`check-data`)
 *   5. single-page lesson render (`test-lesson-page`)
 *      + study loop / 今日 / 课文回顾 (`test-study-loop`)
 *   6. exercise-paper engine (`test-paper`)
 *   7. exercise-paper AI-grading UI (`test-paper-ui`)
 *   8. 错题本 store + page (`test-mistakes`)
 *   9. 错题 AI 讲解 prompts/route (`test-explain`)
 *  10. AI-teacher grading parser/prompts (`test-ai-grade`)
 *  11. pure host domain units (`test-host-domain`)
 *  12. dataset selector vs. reporter: bad `index.json` samples must fall through
 *      instead of silently pinning the runtime (`test-config`)
 *  13. an unreadable dataset is reported, not thrown (`test-info-resilience`)
 *  14. that report is turned into learner-facing text (`test-dataset-notice`)
 *  15. the diagnosis is rendered into nodes, not just computed (`test-dataset-errorbox`)
 *  16. legacy `progress.json` is migrated, corrupt, or absent — one rename each
 *      (`test-progress-migration`)
 *  17. a store written by *another* runtime is named, not silently empty
 *      (`test-storage-mismatch`)
 *  18. host HTTP API through the real plugin entry with isolated HOME (`smoke-api`)
 *  19. storefront screenshots are declared, present, and git-tracked (`check-screenshots`)
 *
 * Usage: node scripts/test-all.mjs
 *
 * `client.js` is a build artifact, so step 1 intentionally writes it; use
 * `npm run build:check` when you only want to verify it is up to date.
 *
 * The last step boots the plugin against a temporary HOME so the developer's real
 * learning data (`~/.dsh/dsh-nce`) is never touched; a `.migrated`/`.corrupt`
 * artifact cannot escape into it.
 */
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const node = process.execPath
const failures = []

const steps = [
  { name: 'client bundle build', args: ['scripts/build-client.mjs'] },
  { name: 'architecture', args: ['scripts/check-architecture.mjs'] },
  { name: 'client load + render', args: ['scripts/test-client-load.mjs'] },
  { name: 'data hygiene', args: ['scripts/check-data.mjs'] },
  { name: 'single-page lesson', args: ['scripts/test-lesson-page.mjs'] },
  { name: 'study loop', args: ['scripts/test-study-loop.mjs'] },
  { name: 'exercise paper', args: ['scripts/test-paper.mjs'] },
  { name: 'paper UI', args: ['scripts/test-paper-ui.mjs'] },
  { name: 'mistake notebook', args: ['scripts/test-mistakes.mjs'] },
  { name: 'mistake AI explanation', args: ['scripts/test-explain.mjs'] },
  { name: 'AI grading', args: ['scripts/test-ai-grade.mjs'] },
  { name: 'host domain', args: ['scripts/test-host-domain.mjs'] },
  { name: 'dataset resolution', args: ['scripts/test-config.mjs'] },
  { name: 'info resilience', args: ['scripts/test-info-resilience.mjs'] },
  { name: 'dataset notice', args: ['scripts/test-dataset-notice.mjs'] },
  { name: 'dataset error box render', args: ['scripts/test-dataset-errorbox.mjs'] },
  { name: 'legacy progress migration', args: ['scripts/test-progress-migration.mjs'] },
  { name: 'storage mismatch', args: ['scripts/test-storage-mismatch.mjs'] },
  { name: 'host API', args: ['scripts/smoke-api.mjs'], isolatedHome: true },
  { name: 'storefront screenshots', args: ['scripts/check-screenshots.mjs'] },
]

const startedAt = Date.now()
for (const step of steps) {
  let home = process.env.HOME
  let temporaryHome = null
  if (step.isolatedHome === true) {
    temporaryHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-nce-test-'))
    home = temporaryHome
  }
  process.stdout.write(`\n▸ ${step.name}\n`)
  const started = Date.now()
  const result = spawnSync(node, step.args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, HOME: home },
  })
  const ms = Date.now() - started
  if (temporaryHome !== null) await fs.rm(temporaryHome, { recursive: true, force: true })
  if (result.status !== 0) failures.push(`${step.name} (exit ${result.status ?? result.signal})`)
  process.stdout.write(`  ${result.status === 0 ? 'ok' : 'FAIL'} (${ms} ms)\n`)
}

const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
if (failures.length > 0) {
  console.error(`\ntest-all: ${failures.length} failing step(s) of ${steps.length} — ${failures.join(', ')} (${seconds}s)`)
  process.exit(1)
}
console.log(`\ntest-all: ok — ${steps.length} steps passed (${seconds}s)`)
