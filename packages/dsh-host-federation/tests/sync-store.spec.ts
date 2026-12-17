import { mkdtemp, readFile, stat, writeFile, mkdir, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mirrorSlug, SyncStore } from '../src/sync-store.ts'
import { emptySyncManifest } from '../src/sync-types.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeStore(): Promise<{ store: SyncStore; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'th-sync-store-'))
  roots.push(root)
  return { store: new SyncStore({ root, machineId: () => 'machine-1' }), root }
}

describe('sync-store', () => {
  it('快照路径按 machineId/nodeId 构造，manifest 原子写且权限 0700/0600', async () => {
    const { store, root } = await makeStore()
    const manifest = { ...emptySyncManifest('machine-1', 'node-1'), updatedAt: 42, nodeTitle: '工作室主机' }
    await store.writeManifest('node-1', manifest)
    expect(store.nodeDir('node-1')).toBe(join(root, 'snapshots', 'machine-1', 'node-1'))
    expect(await store.readManifest('node-1')).toMatchObject({ nodeTitle: '工作室主机', updatedAt: 42 })
    const dirMode = (await stat(store.nodeDir('node-1'))).mode & 0o777
    const fileMode = (await stat(store.manifestPath('node-1'))).mode & 0o777
    expect(dirMode).toBe(0o700)
    expect(fileMode).toBe(0o600)
    const raw = await readFile(store.manifestPath('node-1'), 'utf8')
    expect(JSON.parse(raw)).toMatchObject({ schemaVersion: 1, machineId: 'machine-1' })
    expect(await store.listNodeIds()).toEqual(['node-1'])
  })

  it('拒绝非法 id 与路径穿越；清理 .tmp-* 临时文件', async () => {
    const { store } = await makeStore()
    expect(() => store.nodeDir('../evil')).toThrow(/invalid node id/)
    expect(() => store.nodeDir('a/b')).toThrow(/invalid node id/)
    expect(() => store.nodeDir('..')).toThrow(/invalid node id/)
    expect(() => store.sessionDir('node-1', '../x')).toThrow(/invalid session id/)
    const dir = store.sessionDir('node-1', 's1')
    await store.ensureDir(dir)
    const tmp = join(dir, 'export.zip.tmp-123-abc')
    await writeFile(tmp, 'partial')
    await store.cleanupTemps()
    await expect(stat(tmp)).rejects.toThrow()
    await store.removeNode('node-1')
    expect(await store.listNodeIds()).toEqual([])
  })

  it('会话/工作区/镜像读写与配额统计', async () => {
    const { store } = await makeStore()
    await store.writeSessionsIndex('node-1', { nodeId: 'node-1', fetchedAt: 1, count: 1, sessions: [{ sessionId: 's1', title: 'T', updatedAt: 5, running: false, blank: false }] })
    expect((await store.readSessionsIndex('node-1'))?.sessions[0]?.sessionId).toBe('s1')
    await store.writeWorkspaceFiles('node-1', 'w1', { workspaceId: 'w1', path: '/p', fetchedAt: 1, truncated: false, entries: [{ relPath: 'a.txt', kind: 'file', size: 3 }] })
    expect((await store.readWorkspaceFiles('node-1', 'w1'))?.entries).toHaveLength(1)
    await store.writeSessionExport('node-1', 's1', Buffer.from('zip-bytes'))
    expect((await store.readSessionExport('node-1', 's1'))?.toString()).toBe('zip-bytes')
    const target = await store.writeMirrorFile('node-1', 'w1', 'proj', 'src/a.txt', Buffer.from('hello'))
    expect(target).toContain(join('mirrors', 'w1', 'proj', 'src', 'a.txt'))
    expect((await stat(target)).mode & 0o777).toBe(0o600)
    expect(await store.directoryBytes(store.nodeDir('node-1'))).toBeGreaterThan(10)
    await expect(store.writeMirrorFile('node-1', 'w1', 'proj', '../escape', Buffer.from('x'))).rejects.toThrow(/invalid mirror path/)
    // A symlink inside the mirror root is refused.
    await symlink('/tmp', join(store.mirrorRoot('node-1', 'w1', 'proj'), 'link'))
    await expect(store.writeMirrorFile('node-1', 'w1', 'proj', 'link/x.txt', Buffer.from('x'))).rejects.toThrow(/symlink/)
    await rm(join(store.mirrorRoot('node-1', 'w1', 'proj'), 'link'), { force: true })
    await store.removeMirror('node-1', 'w1')
    await expect(stat(store.mirrorWorkspaceDir('node-1', 'w1'))).rejects.toThrow()
    await store.removeSnapshotData('node-1')
    expect(await store.readManifest('node-1')).toMatchObject({ schemaVersion: 1, nodeId: 'node-1' })
  })

  it('镜像根链（root→snapshots→machine→…）任一级为符号链接时拒绝写入', async () => {
    const { store, root } = await makeStore()
    const outside = await mkdtemp(join(tmpdir(), 'th-sync-outside-'))
    roots.push(outside)
    await symlink(outside, join(root, 'snapshots'))
    await expect(store.writeMirrorFile('node-1', 'w1', 'proj', 'a.txt', Buffer.from('x'))).rejects.toThrow(/symlink/)
    await rm(join(root, 'snapshots'), { force: true })
    await mkdir(join(root, 'snapshots'), { recursive: true })
    await symlink(outside, join(root, 'snapshots', 'machine-1'))
    await expect(store.writeMirrorFile('node-1', 'w1', 'proj', 'a.txt', Buffer.from('x'))).rejects.toThrow(/symlink/)
  })

  it('mirrorSlug 净化工作区目录名', () => {
    expect(mirrorSlug('/Users/good/proj')).toBe('proj')
    expect(mirrorSlug('/x/../')).toBe('workspace')
    expect(mirrorSlug('/x/my proj!!')).toBe('my_proj__')
  })
})
