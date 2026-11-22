/**
 * Dataset notice tests: what a learner reads when the data is dead.
 *
 * `DatasetDiagnosis()` lives in `src/client/01-domain.js` (pure: no React, no
 * DOM, no fetch), so it is evaluated here directly and fed hand-written
 * `/api/info` payloads. The point of the test is the *rendered text*, not the
 * shape: the panel used to show a bare `ENOENT: no such file or directory`
 * because the host reported a dead dataset only through a 500 (fixed in P3-3),
 * and because no view ever read that report back.
 *
 * Two boundaries are pinned here:
 *   - a healthy payload returns `null` (callers keep their plain error box), so
 *     a working install never sees a "you must reinstall" notice;
 *   - an unreadable payload returns `null` too, so an older host (0.1.1 has no
 *     `dataErrors` and answers 500) degrades instead of inventing a diagnosis.
 *
 * Usage: node scripts/test-dataset-notice.mjs
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const domainPath = path.join(root, 'src/client/01-domain.js')

let checks = 0

function ok(name, condition, detail) {
  checks += 1
  assert.ok(condition, `${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

function equal(name, actual, expected) {
  checks += 1
  assert.equal(actual, expected, `${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

const domainCode = await fs.readFile(domainPath, 'utf8')
// Plain-script fragment (no exports), so evaluate it the way
// scripts/test-client-load.mjs evaluates the bundle: in a throwaway `node:vm`
// context, never via string-to-code constructors.
const sandbox = {}
vm.runInNewContext(`${domainCode}\nthis.DatasetDiagnosis = DatasetDiagnosis\nthis.DatasetClip = DatasetClip\nthis.LegacyBackupNotice = LegacyBackupNotice`, sandbox)
const { DatasetDiagnosis, DatasetClip, LegacyBackupNotice } = sandbox

const text = (value) => JSON.stringify(value)

// ---------------------------------------------------------------------------
// 1. Nothing to say: healthy data, missing payload, unreadable payload
// ---------------------------------------------------------------------------

const healthy = {
  ok: true,
  dataset: { source: 'bundled', dir: '/pkg/data', lessons: 144, book: { lessonCount: 144 }, skipped: [] },
  dataErrors: { index: null, wordbank: null },
}
equal('healthy dataset yields no notice', DatasetDiagnosis(healthy), null)
equal('healthy payload without the optional skipped list still yields no notice',
  DatasetDiagnosis({ dataset: { source: 'package' }, dataErrors: { index: null, wordbank: null } }), null)
equal('wordbank-only failure is not a dataset notice',
  DatasetDiagnosis({ dataset: { source: 'package' }, dataErrors: { index: null, wordbank: 'boom' } }), null)
equal('missing payload (old host answers 500) yields no notice', DatasetDiagnosis(undefined), null)
equal('null payload yields no notice', DatasetDiagnosis(null), null)
equal('non-object payload yields no notice', DatasetDiagnosis('数据包没了'), null)
equal('empty object yields no notice', DatasetDiagnosis({}), null)

// ---------------------------------------------------------------------------
// 2. All three levels failed: the P3-3 payload, in the learner's words
// ---------------------------------------------------------------------------

const allDead = {
  ok: true,
  book: null,
  dataDir: '/pkg/data',
  dataset: {
    source: 'none',
    dir: '/pkg/data',
    lessons: 0,
    book: null,
    skipped: [
      { source: 'env', dir: null, reason: 'missing' },
      { source: 'bundled', dir: '/pkg/data', reason: 'missing' },
      { source: 'package', dir: null, reason: 'package-absent' },
    ],
  },
  dataErrors: {
    index: "ENOENT: no such file or directory, open '/pkg/data/index.json'",
    wordbank: "ENOENT: no such file or directory, open '/pkg/data/wordbank.json'",
  },
}
const dead = DatasetDiagnosis(allDead)
ok('dead dataset produces a notice', dead !== null)
equal('dead dataset title says the data did not load', dead.title, '课程数据没有加载出来')
ok('dead dataset summary blames the three levels', dead.summary.includes('三级回退'), dead.summary)
equal('dead dataset keeps the raw error as the muted detail',
  dead.detail, "ENOENT: no such file or directory, open '/pkg/data/index.json'")
ok('every skipped level is named in the learner\'s words',
  dead.steps.includes('环境变量 DSH_NCE_DATA_DIR：这里没有 index.json')
  && dead.steps.includes('插件自带 data/：这里没有 index.json')
  && dead.steps.includes('dsh-nce-data 数据包：依赖包没有安装'),
  text(dead.steps))
ok('the wordbank failure is reported too',
  dead.steps.some((step) => step.startsWith('单词数据：') && step.includes('wordbank.json')), text(dead.steps))
ok('the notice ends with a fix and a report path',
  dead.steps.some((step) => step.includes('dsh plugin --profile'))
  && dead.steps.some((step) => step.includes('dsh-nce-data'))
  && dead.steps.some((step) => step.includes('GitHub issue')),
  text(dead.steps))
// A fix line is only a fix if it can be pasted: `dsh plugin` requires --profile.
ok('the fix names the --profile flag dsh plugin refuses to run without',
  dead.steps.filter((step) => step.includes('dsh plugin')).every((step) => step.includes('--profile')),
  text(dead.steps))
ok('the fix comes last so the reason is read first',
  dead.steps.at(-2).includes('修法') && dead.steps.at(-1).includes('GitHub issue'),
  text(dead.steps))

// ---------------------------------------------------------------------------
// 3. Index unreadable although startup found a level: the "moved after boot" case
// ---------------------------------------------------------------------------

const movedAfterBoot = DatasetDiagnosis({
  dataset: { source: 'bundled', dir: '/pkg/data', lessons: 144, skipped: [] },
  dataErrors: { index: 'EACCES: permission denied', wordbank: null },
})
ok('an unreadable index still produces a notice', movedAfterBoot !== null)
ok('that notice does not claim all three levels failed',
  !movedAfterBoot.summary.includes('三级回退') && movedAfterBoot.summary.includes('启动之后'), movedAfterBoot.summary)
equal('that notice keeps the raw error', movedAfterBoot.detail, 'EACCES: permission denied')
ok('an unreadable index still carries the fix', movedAfterBoot.steps.some((step) => step.includes('修法')))

// ---------------------------------------------------------------------------
// 4. Forward compatibility and clipping
// ---------------------------------------------------------------------------

const unknown = DatasetDiagnosis({
  dataset: { source: 'none', skipped: [{ source: 'weird', reason: 'mystery' }] },
  dataErrors: {},
})
ok('an unknown source/reason is echoed instead of dropped',
  unknown.steps.includes('weird：mystery'), text(unknown.steps))
equal('an empty dataErrors object is not an error', unknown.detail, null)

const longPath = `ENOENT: no such file or directory, open '/Users/${'x'.repeat(300)}/data/index.json'`
const clipped = DatasetClip(longPath)
ok('a long path is clipped for display', clipped.length <= 141, `${clipped.length} chars`)
ok('the clip is marked', clipped.endsWith('…'))
equal('a short message is untouched', DatasetClip('  EACCES:   denied '), 'EACCES: denied')
equal('DatasetClip tolerates a non-string', DatasetClip(undefined), '')

// ---------------------------------------------------------------------------
// 5. The legacy-backup notice (an unreadable progress.json that was kept)
//
// The rename is invisible: the panel just starts empty. Unless this notice is
// shown, the user's only clue is a strange filename they never look for.
// ---------------------------------------------------------------------------

const corruptInfo = {
  ok: true,
  dataset: { source: 'bundled', dir: '/pkg/data', lessons: 144, skipped: [] },
  dataErrors: { index: null, wordbank: null },
  storage: {
    mode: 'sqlite',
    file: '/home/u/.dsh/dsh-nce/nce.sqlite',
    legacyFile: '/home/u/.dsh/dsh-nce/progress.json',
    dbFile: '/home/u/.dsh/dsh-nce/nce.sqlite',
    legacyMigration: { outcome: 'corrupt', backupFile: '/home/u/.dsh/dsh-nce/progress.json.corrupt-1795294443102' },
  },
}

const notice = LegacyBackupNotice(corruptInfo)
ok('a corrupt legacy file produces a notice', notice !== null)
equal('the notice names the problem in the title', notice.title, '旧进度文件读不出来，已另存一份')
ok('the notice names the backup file the user must look for',
  notice.text.includes('progress.json.corrupt-1795294443102'), notice.text)
ok('the notice says the data is not lost', notice.text.includes('数据没有丢'), notice.text)
ok('the notice does not pretend the lessons are still there',
  !notice.text.includes('已学') && notice.text.includes('从空进度开始'), notice.text)
equal('the full path travels in the monospace detail line', notice.detail,
  '/home/u/.dsh/dsh-nce/progress.json.corrupt-1795294443102')
ok('the notice points at the restore instructions that exist',
  notice.steps.some((step) => step.includes('docs/PERSISTENCE.md')), text(notice.steps))
ok('the notice keeps the bytes claim accurate',
  notice.steps.some((step) => step.includes('字节原样保留')), text(notice.steps))
ok('the notice gives a way to ask for help',
  notice.steps.some((step) => step.includes('issue')), text(notice.steps))
equal('the notice carries the backup path for per-file dismissal',
  notice.backupFile, '/home/u/.dsh/dsh-nce/progress.json.corrupt-1795294443102')

// Every other outcome is silence: no invented backup, no scary banner.
equal('a successful migration is not a crisis', LegacyBackupNotice({
  storage: { legacyMigration: { outcome: 'migrated', backupFile: '/x/progress.json.migrated-1' } },
}), null)
equal('a fresh profile says nothing', LegacyBackupNotice({
  storage: { legacyMigration: { outcome: 'none', backupFile: null } },
}), null)
equal('a healthy install says nothing', LegacyBackupNotice(healthy), null)
equal('an older host without a storage block says nothing', LegacyBackupNotice({ ok: true, dataset: { source: 'none' } }), null)
equal('a missing payload says nothing', LegacyBackupNotice(null), null)
equal('a shapeless payload says nothing', LegacyBackupNotice({ storage: 42 }), null)
equal('an unknown outcome says nothing', LegacyBackupNotice({
  storage: { legacyMigration: { outcome: 'wat', backupFile: '/x/y' } },
}), null)

// Rename failed: still honest, but it must not name a file that is not there.
const noBackup = LegacyBackupNotice({
  storage: { legacyFile: '/home/u/.dsh/dsh-nce/progress.json', legacyMigration: { outcome: 'corrupt', backupFile: null } },
})
ok('a failed rename still warns the user', noBackup !== null)
equal('a failed rename does not claim a timestamped copy exists', noBackup.detail, null)
ok('a failed rename says so instead', noBackup.text.includes('没能另存一份'), noBackup.text)
ok('a failed rename still says the original was not deleted',
  noBackup.steps.some((step) => step.includes('原文件没有被删除')), text(noBackup.steps))

// A Windows path must not leak the whole path into the title-ish text.
const winNotice = LegacyBackupNotice({
  storage: { legacyMigration: { outcome: 'corrupt', backupFile: 'C:\\Users\\u\\.dsh\\dsh-nce\\progress.json.corrupt-7' } },
})
ok('a Windows path is leafed out in the prose', winNotice.text.includes('progress.json.corrupt-7'), winNotice.text)
ok('the Windows leaf does not keep the directories', !winNotice.text.includes('C:\\Users'), winNotice.text)

console.log(`test-dataset-notice: ok — ${checks} checks passed`)
