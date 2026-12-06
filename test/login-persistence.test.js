import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import state from '../lib/state.js'
import { WebService } from '../lib/web-service.js'

test('2FA reports storage failure and only succeeds once fresh state can read the token', async t => {
    const timer = t.mock.method(globalThis, 'setInterval', () => {})
    const { default: ring } = await import('../lib/ring.js')
    timer.mock.restore()
    t.after(() => {
        ring.client?.restClient.clearTimeouts()
        ring.client = false
        ring.refreshToken = undefined
    })
    const directory = await mkdtemp(join(tmpdir(), 'ring-login-state-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const stateFile = join(directory, 'ring-state.json')
    state.file = stateFile
    await state.loadStateData()
    await mkdir(stateFile)

    const localFetch = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
        if (url === 'https://oauth.ring.com/oauth/token') {
            const token = new URLSearchParams(body).get('refresh_token')
            return Response.json({ access_token: 'synthetic-access', refresh_token: `${token}-rotated` })
        }
        if (url === 'https://api.ring.com/clients_api/profile') return Response.json({ profile: { id: 1 } })
        return Response.json({}, { status: 400 })
    })
    const service = new WebService(({ email }) => ({
        using2fa: true,
        getCurrentAuth: async () => { throw new Error('Second factor needed') },
        getAuth: async () => ({ refresh_token: email.split('@')[0] }),
        clearTimeouts() {}
    }), token => ring.init(state, token))
    const server = service.app.listen(0, '127.0.0.1')
    t.after(() => new Promise(resolve => server.close(resolve)))
    await once(server, 'listening')
    const address = `http://127.0.0.1:${server.address().port}`
    async function post(path, body) {
        const response = await localFetch(`${address}/${path}`, {
            method: 'POST',
            headers: { 'X-Ring-Mqtt-Login': '1' },
            body: new URLSearchParams(body)
        })
        return { status: response.status, body: await response.json() }
    }
    async function signIn(name) {
        const { body } = await post('submit-account', { email: `${name}@example.invalid`, password: 'synthetic' })
        return post('submit-code', { attempt: body.attempt, code: '123456' })
    }
    const failure = {
        status: 503,
        body: { error: 'Ring credentials could not be saved. Check storage and start sign-in again.' }
    }
    assert.deepEqual(await signIn('synthetic-first'), failure)
    assert.equal(ring.client, false)
    assert.equal(state.data.ring_token, '')

    await rmdir(stateFile)
    assert.deepEqual(await signIn('synthetic-retry'), { status: 200, body: { success: true } })
    assert.equal((await stat(stateFile)).mode & 0o777, 0o600)
    const reloaded = new state.constructor()
    reloaded.file = stateFile
    await reloaded.loadStateData()
    assert.equal(JSON.parse(Buffer.from(reloaded.data.ring_token, 'base64')).rt, 'synthetic-retry-rotated')

    state.file = join(directory, 'unwritable-state')
    await mkdir(state.file)
    assert.deepEqual(await signIn('synthetic-reauth'), failure)
    assert.equal((await (await localFetch(`${address}/get-state`)).json()).connected, true)
    assert.equal(state.data.ring_token, reloaded.data.ring_token)
    assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).ring_token, reloaded.data.ring_token)
})

test('a queued device snapshot keeps the new refresh token', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ring-login-state-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const saved = new state.constructor()
    saved.file = join(directory, 'ring-state.json')
    saved.data.ring_token = 'synthetic-old'
    const tokenWrite = saved.updateToken('synthetic-new')
    saved.data.discoveryTopics['123'] = ['homeassistant/test/config']
    saved.data.devices['123'] = { snapshot: 30 }
    await Promise.all([tokenWrite, saved.saveStateFile()])
    const onDisk = JSON.parse(await readFile(saved.file, 'utf8'))
    assert.equal(onDisk.ring_token, 'synthetic-new')
    assert.deepEqual(onDisk.discoveryTopics, { '123': ['homeassistant/test/config'] })
    assert.deepEqual(onDisk.devices, { '123': { snapshot: 30 } })
})

test('a cold-start retry uses the rotated token after state storage recovers', async t => {
    const timer = t.mock.method(globalThis, 'setInterval', () => {})
    const { default: ring } = await import('../lib/ring.js')
    timer.mock.restore()
    t.after(() => ring.client?.restClient.clearTimeouts())
    const directory = await mkdtemp(join(tmpdir(), 'ring-login-state-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const stateFile = join(directory, 'ring-state.json')
    const backup = `${stateFile}.backup`
    await writeFile(stateFile, JSON.stringify({
        ring_token: 'synthetic-old', systemId: 'synthetic-installation', devices: { '123': { snapshot: 30 } }
    }), { mode: 0o600 })
    const saved = new state.constructor()
    saved.file = stateFile
    await saved.loadStateData()
    await rename(stateFile, backup)
    await mkdir(stateFile)

    const grants = []
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
        if (url === 'https://oauth.ring.com/oauth/token') {
            const token = new URLSearchParams(body).get('refresh_token')
            grants.push(token)
            if (grants.length === 1 && token === 'synthetic-old') {
                return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-rotated' })
            }
            if (token === 'synthetic-rotated') {
                return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-latest' })
            }
        }
        if (url === 'https://api.ring.com/clients_api/profile') return Response.json({ profile: { id: 1 } })
        return Response.json({}, { status: 400 })
    })
    const log = t.mock.method(console, 'error', () => {})

    assert.equal(await ring.init(saved), false)
    assert.equal(ring.client, false)
    assert.equal(saved.data.ring_token, 'synthetic-old')
    assert.deepEqual(log.mock.calls.map(call => call.arguments), [
        ['Could not save the Ring refresh token. Check state storage.']
    ])

    await rmdir(stateFile)
    await rename(backup, stateFile)
    assert.ok(await ring.init(saved))
    assert.deepEqual(grants, ['synthetic-old', 'synthetic-rotated'])
    const restarted = new state.constructor()
    restarted.file = stateFile
    await restarted.loadStateData()
    assert.equal(JSON.parse(Buffer.from(restarted.data.ring_token, 'base64')).rt, 'synthetic-latest')
    assert.deepEqual(restarted.data.devices, { '123': { snapshot: 30 } })
})
