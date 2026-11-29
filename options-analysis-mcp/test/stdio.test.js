import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('the stdio server stays up when npx starts it through a symlink', async () => {
  const script = fileURLToPath(new URL('../index.js', import.meta.url))
  const link = join(tmpdir(), `options-analysis-mcp-${process.pid}`)
  rmSync(link, { force: true })
  symlinkSync(script, link)
  const child = spawn(process.execPath, [link], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const earlyExit = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 300)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
  try {
    assert.equal(await earlyExit, false, stderr)
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }) + '\n')
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    const deadline = Date.now() + 3000
    while (!stdout.includes('\n') && Date.now() < deadline) {
      if (child.exitCode !== null) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(child.exitCode, null, stderr)
    const response = JSON.parse(stdout.split('\n')[0])
    assert.equal(response.id, 1)
    assert.equal(response.result._meta['io.modelcontextprotocol/serverInfo'].name, 'options-analysis')
  } finally {
    child.kill()
    await once(child, 'exit').catch(() => {})
    rmSync(link, { force: true })
  }
})
