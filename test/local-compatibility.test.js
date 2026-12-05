import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createECDH, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { defaultFfmpegPath } from '@homebridge/camera-utils'
import { mqttOptions } from '../lib/mqtt-options.js'

process.env.RUNMODE = 'standard'
process.env.RINGMQTT_CONFIG = 'config.json'
const { default: config } = await import('../lib/config.js')
const { default: state } = await import('../lib/state.js')
const { default: utils } = await import('../lib/utils.js')
const { ingressAdmin, WebService } = await import('../lib/web-service.js')
const { streamPublishTarget } = await import('../devices/camera.js')
await config.ready

test('the Ring client resolves a receiver that decrypts multi-parameter push headers', () => {
    const ringRequire = createRequire(import.meta.resolve('ring-client-api'))
    const receiver = ringRequire.resolve('@eneris/push-receiver')
    const receiverRequire = createRequire(receiver)
    const decrypt = receiverRequire('./utils/decrypt.js').default
    const ece = receiverRequire('http_ece')
    const recipient = createECDH('prime256v1')
    const sender = createECDH('prime256v1')
    recipient.generateKeys()
    sender.generateKeys()
    const authSecret = randomBytes(16)
    const salt = randomBytes(16)
    const payload = { kind: 'motion' }
    const rawData = ece.encrypt(Buffer.from(JSON.stringify(payload)), {
        version: 'aesgcm', authSecret, salt, privateKey: sender, dh: recipient.getPublicKey()
    })
    assert.deepEqual(decrypt({
        rawData,
        appData: [
            { key: 'crypto-key', value: `dh=${sender.getPublicKey('base64url')}; p256ecdsa=ignored` },
            { key: 'encryption', value: `salt=${salt.toString('base64url')}; rs=4096` },
        ]
    }, { privateKey: recipient.getPrivateKey('base64'), authSecret }), payload)
})

test('Supervisor ingress requires trusted transport and an administrator identity', () => {
    const admin = '1'.repeat(32)
    assert.equal(ingressAdmin('172.30.32.2', admin, 'system-admin'), true)
    assert.equal(ingressAdmin('::ffff:172.30.32.2', admin, 'system-admin'), true)
    assert.equal(ingressAdmin('172.30.32.2', admin, 'system-users'), false)
    assert.equal(ingressAdmin('172.30.32.2', undefined, 'system-admin'), false)
    assert.equal(ingressAdmin('127.0.0.1', admin, 'system-admin'), false)
})

test('the login UI keeps synthetic 2FA attempts independent and emits the correct token', async t => {
    const service = new WebService(({ email }) => ({
        using2fa: true,
        getCurrentAuth: async () => { throw new Error('Second factor needed') },
        getAuth: async code => ({ refresh_token: `${email}:${code}` }),
        clearTimeouts() {}
    }))
    const server = service.app.listen(0, '127.0.0.1')
    t.after(() => new Promise(resolve => server.close(resolve)))
    await once(server, 'listening')
    const address = `http://127.0.0.1:${server.address().port}`
    const initialState = await fetch(`${address}/get-state`)
    assert.equal(initialState.headers.get('cache-control'), 'no-store')
    assert.equal((await initialState.json()).connected, false)
    async function post(path, body) {
        const result = await fetch(`${address}/${path}`, {
            method: 'POST',
            headers: { 'X-Ring-Mqtt-Login': '1' },
            body: new URLSearchParams(body)
        })
        assert.equal(result.status, 200)
        return result.json()
    }

    const first = await post('submit-account', { email: 'first@example.invalid', password: 'synthetic' })
    const second = await post('submit-account', { email: 'second@example.invalid', password: 'synthetic' })
    assert.notEqual(first.attempt, second.attempt)
    const firstToken = once(utils.event, 'generated_token')
    assert.deepEqual(await post('submit-code', { attempt: first.attempt, code: '123456' }), { success: true })
    assert.deepEqual(await firstToken, ['first@example.invalid:123456'])
    const secondToken = once(utils.event, 'generated_token')
    assert.deepEqual(await post('submit-code', { attempt: second.attempt, code: '654321' }), { success: true })
    assert.deepEqual(await secondToken, ['second@example.invalid:654321'])
})

test('Ring reauth and outage recovery use the current OAuth token and hardware ID', async t => {
    let recoverToken
    const timer = t.mock.method(globalThis, 'setInterval', callback => { recoverToken = callback })
    const { default: ring } = await import('../lib/ring.js')
    timer.mock.restore()
    t.after(() => ring.client?.restClient.clearTimeouts())
    t.mock.method(utils, 'sleep', async () => {})

    const grants = []
    const profiles = []
    const responses = ['renewed-original', 'renewed-replacement', 'renewed-after-outage', 'renewed-legacy']
    t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
        if (url === 'https://oauth.ring.com/oauth/token') {
            grants.push({ token: JSON.parse(body).refresh_token, hardwareId: headers.hardware_id })
            return Response.json({ access_token: 'synthetic-access', refresh_token: responses.shift() })
        }
        if (url === 'https://api.ring.com/clients_api/profile') {
            profiles.push(headers.hardware_id)
            return Response.json({ profile: {} })
        }
        return Response.json({}, { status: 400 })
    })

    const saved = {
        data: { ring_token: 'synthetic-original', systemId: 'synthetic-installation' },
        updateToken(token) { this.data.ring_token = token }
    }
    const client = await ring.init(saved)
    const originalHardwareId = grants[0].hardwareId
    const replacement = { rt: 'synthetic-replacement', hid: 'synthetic-hardware', pnc: { config: {} } }
    const replacementToken = Buffer.from(JSON.stringify(replacement)).toString('base64')
    assert.equal(await ring.init(saved, replacementToken), client)
    assert.deepEqual(JSON.parse(Buffer.from(saved.data.ring_token, 'base64')), {
        ...replacement, rt: 'renewed-replacement'
    })

    // The SDK drops both fields when an OAuth refresh fails.
    client.restClient.refreshToken = undefined
    client.restClient.authConfig = undefined
    recoverToken()
    await client.getProfile()
    assert.deepEqual(JSON.parse(Buffer.from(saved.data.ring_token, 'base64')), {
        ...replacement, rt: 'renewed-after-outage'
    })
    await ring.init(saved, 'synthetic-legacy')

    assert.deepEqual(grants, [
        { token: 'synthetic-original', hardwareId: originalHardwareId },
        { token: replacement.rt, hardwareId: replacement.hid },
        { token: 'renewed-replacement', hardwareId: replacement.hid },
        { token: 'synthetic-legacy', hardwareId: originalHardwareId }
    ])
    assert.deepEqual(profiles, grants.map(({ hardwareId }) => hardwareId))
})

test('MQTT requires certificate verification and rejects unreadable TLS settings', () => {
    const broker = 'mqtts://broker.example.invalid'
    assert.equal(mqttOptions(broker).rejectUnauthorized, true)
    assert.throws(() => mqttOptions(broker, '--rejectUnauthorized=false'), /verification/)
    assert.throws(() => mqttOptions(broker, '--key=/missing/ring-mqtt-test.pem'), { code: 'ENOENT' })
})

test('existing and rewritten Ring state stays private', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ring-mqtt-state-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    state.file = join(directory, 'ring-state.json')
    await writeFile(state.file, JSON.stringify({ devices: [] }), { mode: 0o644 })
    await state.loadStateData()
    assert.equal((await stat(state.file)).mode & 0o777, 0o600)
    assert.deepEqual(state.data.devices, {})
    await state.saveStateFile()
    assert.equal((await stat(state.file)).mode & 0o777, 0o600)
})

test('on-demand publishing uses the local stream control channel', () => {
    const url = `rtsp://127.0.0.1:8554/${'f'.repeat(32)}`
    assert.equal(streamPublishTarget(`ON-DEMAND ${url}`, 'ipc'), url)
    assert.equal(streamPublishTarget(`ON-DEMAND ${url}`), undefined)
})

test('system FFmpeg encodes H.264, AAC and Opus with the streaming encoders', () => {
    assert.equal(defaultFfmpegPath, 'ffmpeg')
    const result = spawnSync(defaultFfmpegPath, [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=10',
        '-f', 'lavfi', '-i', 'sine=sample_rate=48000',
        '-t', '0.2', '-map', '0:v', '-map', '1:a', '-map', '1:a',
        '-c:v', 'libx264', '-c:a:0', 'aac', '-c:a:1', 'libopus', '-f', 'null', '-'
    ], { encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
})
