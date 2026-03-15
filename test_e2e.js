/**
 * 端到端集成测试：
 * ES Proxy Client → HTTP → Server Router → isomorphic-git → memfs
 */
const http = require('http')
const { createGitProxy } = require('./packages/client/gitProxy')
const { createNodeHttpAdapter } = require('./packages/server/httpAdapter')
const { Volume, createFsFromVolume } = require('memfs')
const git = require('isomorphic-git')

async function setupRepo(fs, vol) {
  vol.mkdirSync('/test-repo', { recursive: true })
  vol.mkdirSync('/test-repo/src', { recursive: true })
  await git.init({ fs, dir: '/test-repo', defaultBranch: 'main' })
  await git.setConfig({ fs, dir: '/test-repo', path: 'user.name', value: 'E2E Tester' })
  await git.setConfig({ fs, dir: '/test-repo', path: 'user.email', value: 'e2e@test.com' })
  
  vol.writeFileSync('/test-repo/README.md', '# Hello Git RPC')
  vol.writeFileSync('/test-repo/src/index.ts', 'export const VERSION = "1.0"')
  
  await git.add({ fs, dir: '/test-repo', filepath: 'README.md' })
  await git.add({ fs, dir: '/test-repo', filepath: 'src/index.ts' })
  await git.commit({ 
    fs, dir: '/test-repo', 
    message: 'Initial commit',
    author: { name: 'E2E Tester', email: 'e2e@test.com' }
  })
}

async function main() {
  console.log('=== End-to-End Integration Test ===\n')
  
  // 1. 设置服务端
  const vol = new Volume()
  const fsImpl = createFsFromVolume(vol)
  await setupRepo(fsImpl, vol)
  
  const handler = createNodeHttpAdapter({ fsImpl })
  const server = http.createServer(handler)
  
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const endpoint = `http://127.0.0.1:${port}/api/git`
  console.log(`Server started at ${endpoint}\n`)
  
  // 2. 设置客户端 (ES Proxy)
  const git_client = createGitProxy({ 
    endpoint,
    fetch: globalThis.fetch || require('node-fetch')  // Node 18+ 有内置 fetch
  })
  
  // 3. 测试所有操作
  const tests = [
    {
      name: 'currentBranch',
      run: () => git_client.currentBranch({ dir: '/test-repo' }),
      expect: r => r === 'main'
    },
    {
      name: 'listBranches', 
      run: () => git_client.listBranches({ dir: '/test-repo' }),
      expect: r => Array.isArray(r) && r.includes('main')
    },
    {
      name: 'statusMatrix (clean)',
      run: () => git_client.statusMatrix({ dir: '/test-repo' }),
      expect: r => r.every(row => row[1] === row[2] && row[2] === row[3])
    },
    {
      name: 'log',
      run: () => git_client.log({ dir: '/test-repo', depth: 5 }),
      expect: r => r.length === 1 && r[0].commit.message === 'Initial commit'
    },
    {
      name: 'status (unmodified)',
      run: () => git_client.status({ dir: '/test-repo', filepath: 'README.md' }),
      expect: r => r === 'unmodified'
    },
  ]

  // 修改文件后再测试 add + commit
  vol.writeFileSync('/test-repo/README.md', '# Hello Git RPC - Updated!')
  
  tests.push(
    {
      name: 'status (modified after file change)',
      run: () => git_client.status({ dir: '/test-repo', filepath: 'README.md' }),
      expect: r => r === '*modified'
    },
    {
      name: 'add file',
      run: () => git_client.add({ dir: '/test-repo', filepath: 'README.md' }),
      expect: r => r === undefined || r === null
    },
    {
      name: 'status (staged after add)',
      run: () => git_client.status({ dir: '/test-repo', filepath: 'README.md' }),
      expect: r => r === 'modified'
    },
    {
      name: 'commit',
      run: () => git_client.commit({
        dir: '/test-repo',
        message: 'Update README',
        author: { name: 'E2E Tester', email: 'e2e@test.com' }
      }),
      expect: r => typeof r === 'string' && r.length === 40
    },
    {
      name: 'log (2 commits after commit)',
      run: () => git_client.log({ dir: '/test-repo', depth: 10 }),
      expect: r => r.length === 2 && r[0].commit.message === 'Update README'
    },
    {
      name: 'branch (create new)',
      run: () => git_client.branch({ dir: '/test-repo', ref: 'feature/test' }),
      expect: r => r === undefined || r === null
    },
    {
      name: 'listBranches (includes new)',
      run: () => git_client.listBranches({ dir: '/test-repo' }),
      expect: r => r.includes('feature/test') && r.includes('main')
    },
    {
      name: 'getConfig',
      run: () => git_client.getConfig({ dir: '/test-repo', path: 'user.name' }),
      expect: r => r === 'E2E Tester'
    },
    {
      name: 'listFiles',
      run: () => git_client.listFiles({ dir: '/test-repo' }),
      expect: r => r.includes('README.md') && r.includes('src/index.ts')
    },
  )

  let passed = 0, failed = 0
  for (const test of tests) {
    try {
      const result = await test.run()
      if (test.expect(result)) {
        console.log('  ✅', test.name, '→', JSON.stringify(result).slice(0, 60))
        passed++
      } else {
        console.log('  ❌', test.name, '→ unexpected:', JSON.stringify(result))
        failed++
      }
    } catch (e) {
      console.log('  ❌', test.name, '→ threw:', e.message)
      failed++
    }
  }

  console.log(`\n${'─'.repeat(50)}`)
  console.log(`Results: ${passed} passed, ${failed} failed out of ${tests.length} tests`)
  
  server.close()
  process.exit(failed > 0 ? 1 : 0)
}

main().catch(e => { console.error(e); process.exit(1) })
