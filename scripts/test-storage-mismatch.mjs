/**
 * Storage-mismatch tests: the panel starts at zero because the progress on disk
 * belongs to a *different* runtime, not because there is no progress.
 *
 * Why this exists: the store is chosen by capability, not by the learner.
 * `node:sqlite` ships from Node 22.5, so the same profile opened under Node 20
 * reads `progress.json` and silently ignores `nce.sqlite`. Round 33 measured
 * exactly that: `/api/info` 200, 144 lessons, empty panel, `legacyMigration:
 * none`, no notice — the file was on disk the whole time. Continuing to study
 * then writes a second store, forking the two for good.
 *
 * Two layers are pinned here, because either one alone can be wrong:
 *   - `describeOtherStore()` (host): does it look at the *other* backend, and
 *     does it stay silent for an absent file, an empty file, and a directory?
 *   - `StorageMismatchNotice()` (client): does the silence hold (healthy install,
 *     older host), and does the wording name the file, the size, the Node floor,
 *     and the "do not write now" warning?
 *
 * Usage: node scripts/test-storage-mismatch.mjs
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { describeOtherStore } from '../src/host/infrastructure/progress-repository.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const domainPath = path.join(root, 'src/client/01-domain.js')
const homePath = path.join(root, 'src/client/40-home.js')

let checks = 0

function ok(name, condition, detail) {
  checks += 1
  assert.ok(condition, `${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

function equal(name, actual, expected) {
  checks += 1
  assert.equal(actual, expected, `${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

// ---------------------------------------------------------------- host layer

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-mismatch-'))
const stateDir = path.join(tmp, 'dsh-nce')
await fs.mkdir(stateDir, { recursive: true })
const dbFile = path.join(stateDir, 'nce.sqlite')
const progressFile = path.join(stateDir, 'progress.json')

// 1. JSON mode, a sqlite store with bytes in it → reported, with the real size.
await fs.writeFile(dbFile, Buffer.alloc(4096, 7))
// A stray `-wal` must not be mistaken for the store itself.
await fs.writeFile(`${dbFile}-wal`, Buffer.alloc(64, 1))
const jsonMode = describeOtherStore({ mode: 'json', dbFile, progressFile })
equal('json mode reports the sqlite store', jsonMode?.backend, 'sqlite')
equal('reported file is the store, not its -wal sidecar', jsonMode?.file, dbFile)
equal('reported size is the file size', jsonMode?.bytes, 4096)

// 2. Same mode, no sqlite file → silence (a healthy Node 20 install).
const noDbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-nodb-'))
equal('no sqlite file → null', describeOtherStore({
  mode: 'json',
  dbFile: path.join(noDbDir, 'nce.sqlite'),
  progressFile: path.join(noDbDir, 'progress.json'),
}), null)

// 3. Zero-byte file → silence. A freshly created shell holds no progress.
const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-empty-'))
await fs.writeFile(path.join(emptyDir, 'nce.sqlite'), Buffer.alloc(0))
equal('empty sqlite file → null', describeOtherStore({
  mode: 'json',
  dbFile: path.join(emptyDir, 'nce.sqlite'),
  progressFile: path.join(emptyDir, 'progress.json'),
}), null)

// 4. SQLite mode, a live `progress.json` → the other direction is reported too.
await fs.writeFile(progressFile, Buffer.alloc(512, 3))
const sqliteMode = describeOtherStore({ mode: 'sqlite', dbFile, progressFile })
equal('sqlite mode reports a live json store', sqliteMode?.backend, 'json')
equal('sqlite mode reports the json path', sqliteMode?.file, progressFile)
equal('sqlite mode reports the json size', sqliteMode?.bytes, 512)

// 5. A migrated/corrupt copy is not a live store: only the live name counts.
const migratedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-mig-'))
await fs.writeFile(path.join(migratedDir, 'progress.json.migrated-1795338371896'), Buffer.alloc(900, 5))
equal('renamed backup is not treated as a live store', describeOtherStore({
  mode: 'sqlite',
  dbFile: path.join(migratedDir, 'nce.sqlite'),
  progressFile: path.join(migratedDir, 'progress.json'),
}), null)

// 6. A directory at the store path, and an unreadable path → "cannot tell".
const dirDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nce-dir-'))
await fs.mkdir(path.join(dirDir, 'nce.sqlite'))
equal('directory at the store path → null', describeOtherStore({
  mode: 'json',
  dbFile: path.join(dirDir, 'nce.sqlite'),
  progressFile: path.join(dirDir, 'progress.json'),
}), null)
equal('stat failure → null (never throws)', describeOtherStore({
  mode: 'json',
  dbFile,
  progressFile,
  stat() { const error = new Error('EACCES'); error.code = 'EACCES'; throw error },
}), null)
equal('unknown mode → null', describeOtherStore({ mode: 'other', dbFile, progressFile }), null)

// 7. `storageInfo()` must actually publish it — the notice cannot read what the
//    host never reports. Source guard: the field is wired to the helper.
const repoSource = await fs.readFile(path.join(root, 'src/host/infrastructure/progress-repository.js'), 'utf8')
ok('storageInfo() publishes the field', /unreadable:\s*describeOtherStore\(/.test(repoSource))

// -------------------------------------------------------------- client layer

const domainCode = await fs.readFile(domainPath, 'utf8')
const sandbox = {}
vm.runInNewContext(`${domainCode}\nthis.StorageMismatchNotice = StorageMismatchNotice\nthis.FileLeaf = FileLeaf`, sandbox)
const { StorageMismatchNotice } = sandbox

const healthy = {
  ok: true,
  storage: {
    mode: 'sqlite',
    file: '/home/u/.dsh/dsh-nce/nce.sqlite',
    legacyFile: '/home/u/.dsh/dsh-nce/progress.json',
    dbFile: '/home/u/.dsh/dsh-nce/nce.sqlite',
    legacyMigration: { outcome: 'none', backupFile: null },
    unreadable: null,
  },
}
equal('healthy install → no notice', StorageMismatchNotice(healthy), null)
equal('null payload → no notice', StorageMismatchNotice(null), null)

// Older hosts (0.1.1) have no `unreadable` key at all: degrade, do not advise.
const olderHost = { ok: true, storage: { mode: 'sqlite', file: '/db', legacyFile: '/j', dbFile: '/db' } }
equal('older host without the field → no notice', StorageMismatchNotice(olderHost), null)
equal('tiny/zero byte counts → no notice', StorageMismatchNotice({
  storage: { ...healthy.storage, unreadable: { backend: 'sqlite', file: dbFile, bytes: 0 } },
}), null)
equal('unknown backend → no notice', StorageMismatchNotice({
  storage: { ...healthy.storage, unreadable: { backend: 'redis', file: dbFile, bytes: 4096 } },
}), null)

// The downgrade case: Node 20, real progress stranded in nce.sqlite.
const downgraded = {
  ok: true,
  storage: {
    mode: 'json',
    file: '/home/u/.dsh/dsh-nce/progress.json',
    legacyFile: '/home/u/.dsh/dsh-nce/progress.json',
    dbFile: '/home/u/.dsh/dsh-nce/nce.sqlite',
    legacyMigration: { outcome: 'none', backupFile: null },
    unreadable: { backend: 'sqlite', file: '/home/u/.dsh/dsh-nce/nce.sqlite', bytes: 57344 },
  },
}
const down = StorageMismatchNotice(downgraded)
equal('downgrade notice title', down?.title, '进度存在 SQLite 里，当前 Node 读不到')
ok('downgrade notice says the progress is not lost', /没有丢/.test(down?.text ?? ''), down?.text)
ok('downgrade notice names the file', /nce\.sqlite/.test(down?.text ?? ''), down?.text)
ok('downgrade notice states the size in KB', /56 KB/.test(down?.text ?? ''), down?.text)
equal('downgrade notice keeps the full path', down?.detail, '/home/u/.dsh/dsh-nce/nce.sqlite')
ok('downgrade notice warns against writing now', /先别在这个 Node 版本里继续写/.test(down?.steps?.[0] ?? ''), down?.steps?.[0])
ok('downgrade notice names the file that a write would create', /progress\.json/.test(down?.steps?.[0] ?? ''), down?.steps?.[0])
ok('downgrade notice states the Node floor 22.5', /22\.5/.test((down?.steps ?? []).join(' ')), down?.steps)
ok('downgrade notice points at the persistence doc', /PERSISTENCE\.md/.test((down?.steps ?? []).join(' ')), down?.steps)

// The fork going the other way: SQLite mode next to a live progress.json.
const forkedJson = {
  ok: true,
  storage: { ...healthy.storage, unreadable: { backend: 'json', file: progressFile, bytes: 1536 } },
}
const fork = StorageMismatchNotice(forkedJson)
equal('json-in-sqlite notice title', fork?.title, '有一份 JSON 进度没有被读进来')
ok('json-in-sqlite notice names file and size', /progress\.json/.test(fork?.text ?? '') && /2 KB/.test(fork?.text ?? ''), fork?.text)
ok('json-in-sqlite notice says do not delete', /别删它/.test(fork?.steps?.[0] ?? ''), fork?.steps?.[0])
ok('json-in-sqlite notice refuses a silent merge', /不会自动合并/.test(fork?.steps?.[1] ?? ''), fork?.steps?.[1])

// Dismissal is keyed by the store, so a *second* stranded store still speaks.
ok('dismissal key carries backend, file and size', /sqlite/.test(down?.noticeKey ?? '') && /57344/.test(down?.noticeKey ?? ''), down?.noticeKey)
ok('a different store yields a different key', down?.noticeKey !== fork?.noticeKey)

// Mount guard: the notice exists in the domain but is never rendered → silent.
const homeSource = await fs.readFile(homePath, 'utf8')
ok('home mounts the storage notice', /StorageMismatchNotice\(infoState\.data\)/.test(homeSource))
ok('home renders its steps', /storageNotice\.steps/.test(homeSource))

await fs.rm(tmp, { recursive: true, force: true })
await fs.rm(noDbDir, { recursive: true, force: true })
await fs.rm(emptyDir, { recursive: true, force: true })
await fs.rm(migratedDir, { recursive: true, force: true })
await fs.rm(dirDir, { recursive: true, force: true })

console.log(`storage mismatch: ${checks} checks ok`)
