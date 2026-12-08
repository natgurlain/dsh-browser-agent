// A conversation that read web content, against a real DSH with its real Auto
// review: there DSH reviews every call, so the plugin's lock steps aside (one
// review, at most one card). In the other permission modes the lock holds.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { addBridgePlugin, assertBridgeBuilt, providerYaml, readJson, resolveDsh, root, smokeEnv, startHost, streamReply, waitFor } from './lib/dsh-harness.mjs'

const dsh = resolveDsh()
assertBridgeBuilt(dsh)
const directory = await mkdtemp(join(tmpdir(), 'dsh-auto-lock-'))
const workspace = join(directory, 'workspace')
await mkdir(workspace)
const env = smokeEnv(join(directory, 'home'))
const token = randomUUID()

const textOf = message => typeof message?.content === 'string' ? message.content : (message?.content ?? []).map(part => part?.text ?? '').join('\n')
const reviews = { dsh: 0, plugin: 0 }
let turn = { steps: [], at: 0, results: [] }
// The agent and both reviewers: which one asks is told by the system prompt.
const model = createServer(async (request, response) => {
  const body = await readJson(request)
  const system = (body.messages ?? []).filter(message => message.role === 'system' || message.role === 'developer').map(textOf).join('\n')
  if (system.includes('You are the final authorization reviewer')) {
    reviews.dsh += 1
    return streamReply(response, { text: '{"risk":"low","decision":"allow"}' })
  }
  if (system.startsWith('DSH_BROWSER_AUTO_APPROVE_REVIEW')) {
    reviews.plugin += 1
    return streamReply(response, { text: '{"decision":"deny","reason":"no"}' })
  }
  const last = body.messages?.at(-1)
  if (last?.role === 'tool') turn.results.push(textOf(last))
  const step = turn.steps[turn.at]
  turn.at += 1
  return streamReply(response, step === undefined ? { text: 'Done.' } : { tool: step })
})
model.listen(0, '127.0.0.1')
await once(model, 'listening')

let host
try {
  await addBridgePlugin(dsh, env)
  const patch = join(directory, 'host.patch.yml')
  await writeFile(patch, [
    '- id: bridge-browser', '  config:', `    token: ${JSON.stringify(token)}`, `    sessionWorkspacePath: ${JSON.stringify(workspace)}`,
    '    beacon: false', '    ownBrowser:', '      enabled: false',
    '- id: tool-registry-native', '  disabled: false',
    '- id: tool-registry-ptc', '  disabled: true',
    '- id: agent-default-model', '  config:', '    provider: scripted', '    model: scripted',
    '- id: llm-pi-ai', '  config:', '    providers:', ...providerYaml('scripted', model.address().port, ['scripted']),
    '- insert:',
    '    - id: auto-review', "      name: '@deepseek-ai/dsh-experimental-auto-review'",
    '    - id: browser-smoke-probe', `      name: ${JSON.stringify(pathToFileURL(join(root, 'scripts/fixtures/browser-probe.mjs')).href)}`,
    '      config:', `        token: ${JSON.stringify(token)}`, '',
  ].join('\n'))
  host = await startHost({ cli: dsh.cli, patch, env })
  const probe = await waitFor(() => host.log.match(/Browser smoke probe: (http:\/\/127\.0\.0\.1:\d+)/)?.[1], 'probe', { host })
  const post = async body => {
    const response = await fetch(probe, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    assert.equal(response.ok, true, `${JSON.stringify(body)}\n${host.log.slice(-3000)}`)
    return response.json()
  }
  const rpc = (namespace, method, args) => post({ rpc: { namespace, method, args } })
  const run = async (sessionId, steps) => {
    turn = { steps, at: 0, results: [] }
    reviews.dsh = 0
    reviews.plugin = 0
    await rpc('session', 'prompt', { request: { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Do the steps.' }] } })
    await waitFor(async () => turn.at > steps.length && !(await rpc('session', 'state', { request: { sessionId } })).running, 'the turn', { host })
    return turn.results
  }
  const bash = { name: 'bash', args: { command: 'echo lock-smoke', description: 'Print a word' } }
  const skill = { name: 'skill', args: { name: 'no-such-skill' } }

  for (const preset of ['auto', 'danger-full-access']) {
    const created = await rpc('session', 'create', { request: { cwd: workspace } })
    const sessionId = typeof created === 'string' ? created : created.sessionId
    await run(sessionId, [])
    await rpc('commands', 'execute', { agentId: sessionId, line: `/permission ${preset}`, submittedAttachments: [] })
    await post({ taint: sessionId })
    const [shell, skills] = await run(sessionId, [bash, skill])
    if (preset === 'auto') {
      assert.match(shell, /lock-smoke/u, shell)
      assert.doesNotMatch(skills, /is disabled in this session/u, skills)
      assert.equal(reviews.dsh, 2, 'DSH reviewed each call once')
      assert.equal(reviews.plugin, 0, 'the plugin did not review again')
    } else {
      assert.match(skills, /is disabled in this session/u, skills)
      assert.match(shell, /was not run/u, shell)
      assert.equal(reviews.plugin, 1, 'outside Auto review the plugin reviews the shell command')
    }
  }
  console.log('Auto review lock smoke passed: in an Auto review conversation that read web content, DSH reviewed each call once and shell and skills ran; with Full access the lock held.')
} finally {
  await host?.stop()
  model.closeAllConnections?.()
  model.close()
  await rm(directory, { recursive: true, force: true })
}
