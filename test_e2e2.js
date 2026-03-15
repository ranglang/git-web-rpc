const http = require('http')
const { createGitProxy } = require('./packages/client/gitProxy')
const { createNodeHttpAdapter } = require('./packages/server/httpAdapter')
const { Volume, createFsFromVolume } = require('memfs')
const git = require('isomorphic-git')

async function setupRepo(fs, vol) {
  vol.mkdirSync('/repo', { recursive: true })
  vol.mkdirSync('/repo/src', { recursive: true })
  await git.init({ fs, dir: '/repo', defaultBranch: 'main' })
  await git.setConfig({ fs, dir: '/repo', path: 'user.name', value: 'Tester' })
  await git.setConfig({ fs, dir: '/repo', path: 'user.email', value: 'test@t.com' })
  vol.writeFileSync('/repo/README.md', '# Hello')
  vol.writeFileSync('/repo/src/app.ts', 'const x = 1')
  await git.add({ fs, dir: '/repo', filepath: 'README.md' })
  await git.add({ fs, dir: '/repo', filepath: 'src/app.ts' })
  await git.commit({ fs, dir: '/repo', message: 'init', author: { name: 'Tester', email: 'test@t.com' } })
}

async function main() {
  console.log('=== E2E Integration Test (Fixed) ===\n')
  const vol = new Volume()
  const fsImpl = createFsFromVolume(vol)
  await setupRepo(fsImpl, vol)
  
  const server = http.createServer(createNodeHttpAdapter({ fsImpl }))
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()
  const endpoint = `http://127.0.0.1:${port}/api/git`
  
  const g = createGitProxy({ endpoint })
  
  let ok = 0, fail = 0
  async function test(name, fn, check) {
    try {
      const r = await fn()
      const pass = check(r)
      console.log(pass ? '  ✅' : '  ❌', name, '→', JSON.stringify(r).slice(0,70))
      pass ? ok++ : fail++
    } catch (e) {
      console.log('  ❌', name, '→ threw:', e.message.slice(0,80))
      fail++
    }
  }

  await test('currentBranch', () => g.currentBranch({ dir: '/repo' }), r => r === 'main')
  await test('listBranches', () => g.listBranches({ dir: '/repo' }), r => r.includes('main'))
  await test('statusMatrix', () => g.statusMatrix({ dir: '/repo' }), r => Array.isArray(r) && r.length === 2)
  await test('log[0].commit.message', () => g.log({ dir: '/repo', depth: 5 }), r => r[0].commit.message.includes('init'))
  await test('status README unmodified', () => g.status({ dir: '/repo', filepath: 'README.md' }), r => r === 'unmodified')
  await test('getConfig user.name', () => g.getConfig({ dir: '/repo', path: 'user.name' }), r => r === 'Tester')
  await test('listFiles', () => g.listFiles({ dir: '/repo' }), r => r.includes('README.md') && r.includes('src/app.ts'))
  await test('listRemotes', () => g.listRemotes({ dir: '/repo' }), r => Array.isArray(r))
  await test('isIgnored', () => g.isIgnored({ dir: '/repo', filepath: '.git' }), r => r === true)

  // 写操作
  vol.writeFileSync('/repo/README.md', '# Hello Updated')
  await test('status after modify', () => g.status({ dir: '/repo', filepath: 'README.md' }), r => r === '*modified')
  await test('add', () => g.add({ dir: '/repo', filepath: 'README.md' }), r => r === undefined || r === null || r === void 0)
  await test('status after add', () => g.status({ dir: '/repo', filepath: 'README.md' }), r => r === 'modified')
  await test('commit', () => g.commit({ dir: '/repo', message: 'update readme', author: { name: 'Tester', email: 'test@t.com' } }), r => typeof r === 'string' && r.length === 40)
  await test('log 2 commits', () => g.log({ dir: '/repo', depth: 10 }), r => r.length === 2)

  // branch
  await test('branch create', () => g.branch({ dir: '/repo', ref: 'dev' }), r => r === undefined || r === null || r === void 0)
  await test('listBranches has dev', () => g.listBranches({ dir: '/repo' }), r => r.includes('dev'))
  await test('checkout dev', () => g.checkout({ dir: '/repo', ref: 'dev' }), r => r === undefined || r === null || r === void 0)
  await test('currentBranch is dev', () => g.currentBranch({ dir: '/repo' }), r => r === 'dev')

  // setConfig
  await test('setConfig', () => g.setConfig({ dir: '/repo', path: 'user.name', value: 'New Name' }), r => r === undefined || r === null || r === void 0)
  await test('getConfig after set', () => g.getConfig({ dir: '/repo', path: 'user.name' }), r => r === 'New Name')

  // 安全：阻断非法方法
  await test('block execShell', async () => {
    const r = await fetch(endpoint, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ method: 'execShell', args: {}, requestId: 'x' }) })
    return r.json()
  }, r => !r.ok && r.error.code === 'METHOD_NOT_FOUND')

  console.log(`\n${'─'.repeat(50)}`)
  console.log(`Results: ${ok} passed, ${fail} failed / ${ok+fail} total`)
  server.close()
  process.exit(fail > 0 ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
