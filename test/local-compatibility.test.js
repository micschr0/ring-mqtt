import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createECDH, randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { mqttOptions } from '../lib/mqtt-options.js'

process.env.RUNMODE = 'standard'
process.env.RINGMQTT_CONFIG = 'config.json'
const { default: config } = await import('../lib/config.js')
const { default: state } = await import('../lib/state.js')
const { default: utils } = await import('../lib/utils.js')
const { default: webService, ingressAdmin, WebService } = await import('../lib/web-service.js')
const { webTemplate } = await import('../lib/web-template.js')
await config.ready

test('the Ring push receiver decodes a fragmented notification and decrypts it', t => {
    const ringRequire = createRequire(import.meta.url)
    const receiver = ringRequire.resolve('@eneris/push-receiver')
    const receiverRequire = createRequire(receiver)
    const decrypt = receiverRequire('./utils/decrypt.js').default
    const ece = receiverRequire('http_ece')
    const Parser = receiverRequire('./parser.js').default
    const { mcs_proto } = receiverRequire('./protos.js')
    const { MCSProtoTag, Variables } = receiverRequire('./constants.js')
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
    const encoded = mcs_proto.DataMessageStanza.encodeDelimited({
        from: 'synthetic-sender',
        category: 'synthetic-category',
        rawData,
        appData: [
            { key: 'crypto-key', value: `dh=${sender.getPublicKey('base64url')}; p256ecdsa=ignored` },
            { key: 'encryption', value: `salt=${salt.toString('base64url')}; rs=4096` },
        ]
    }).finish()

    const socket = new EventEmitter()
    const parser = new Parser(socket)
    t.after(() => parser.destroy())
    const incoming = []
    parser.on('message', message => incoming.push(message))
    const tag = MCSProtoTag.kDataMessageStanzaTag
    socket.emit('data', Buffer.from([Variables.kMCSVersion, tag, encoded[0]]))
    assert.equal(incoming.length, 0)
    socket.emit('data', Buffer.from(encoded.subarray(1)))
    assert.equal(incoming.length, 1)
    const [{ tag: decodedTag, object }] = incoming
    assert.equal(decodedTag, tag)
    assert.equal(object.from, 'synthetic-sender')
    assert.deepEqual(decrypt(object, { privateKey: recipient.getPrivateKey('base64'), authSecret }), payload)
})

test('Supervisor ingress requires trusted transport and an administrator identity', () => {
    const admin = '1'.repeat(32)
    assert.equal(ingressAdmin('172.30.32.2', admin, 'system-admin'), true)
    assert.equal(ingressAdmin('::ffff:172.30.32.2', admin, 'system-admin'), true)
    assert.equal(ingressAdmin('172.30.32.2', admin, 'system-users'), false)
    assert.equal(ingressAdmin('172.30.32.2', undefined, 'system-admin'), false)
    assert.equal(ingressAdmin('127.0.0.1', admin, 'system-admin'), false)
})

test('failed account attempts are limited per ingress user and expire', async t => {
    let contacts = 0
    const service = new WebService(() => ({
        async getCurrentAuth() { contacts++; throw new Error('Rejected') },
        clearTimeouts() {}
    }))
    const request = { ingressUser: 'admin-a', body: { email: 'test@example.invalid', password: 'synthetic' } }
    const response = { status(code) { this.code = code; return this }, json() {} }
    for (let i = 0; i < 10; i++) await service.handleAccountSubmission(request, response)
    await service.handleAccountSubmission(request, response)
    assert.equal(response.code, 429)
    assert.equal(contacts, 10)
    await service.handleAccountSubmission({ ...request, ingressUser: 'admin-b' }, response)
    assert.equal(contacts, 11)
    const later = Date.now() + 300001
    t.mock.method(Date, 'now', () => later)
    await service.handleAccountSubmission(request, response)
    assert.equal(contacts, 12)
})

test('the login UI keeps synthetic 2FA attempts independent and verifies adoption before success', async t => {
    const accepted = []
    const verificationStarted = Promise.withResolvers()
    const finishVerification = Promise.withResolvers()
    const service = new WebService(({ email }) => ({
        using2fa: true,
        getCurrentAuth: async () => { throw new Error('Second factor needed') },
        getAuth: async code => ({ refresh_token: `${email}:${code}` }),
        clearTimeouts() {}
    }), async token => {
        accepted.push(token)
        if (token.startsWith('first')) {
            verificationStarted.resolve()
            return finishVerification.promise
        }
        return true
    })
    const server = service.app.listen(0, '127.0.0.1')
    t.after(() => new Promise(resolve => server.close(resolve)))
    await once(server, 'listening')
    const address = `http://127.0.0.1:${server.address().port}`
    const initialState = await fetch(`${address}/get-state`)
    assert.equal(initialState.headers.get('cache-control'), 'no-store')
    assert.equal((await initialState.json()).connected, false)
    async function post(path, body, status = 200) {
        const result = await fetch(`${address}/${path}`, {
            method: 'POST',
            headers: { 'X-Ring-Mqtt-Login': '1' },
            body: new URLSearchParams(body)
        })
        assert.equal(result.status, status)
        return result.json()
    }

    const first = await post('submit-account', { email: 'first@example.invalid', password: 'synthetic' })
    const second = await post('submit-account', { email: 'second@example.invalid', password: 'synthetic' })
    assert.notEqual(first.attempt, second.attempt)
    let responseSent = false
    const rejected = post('submit-code', { attempt: first.attempt, code: '123456' }, 409)
        .finally(() => { responseSent = true })
    await verificationStarted.promise
    assert.equal(responseSent, false)
    finishVerification.resolve(false)
    assert.match((await rejected).error, /could not be verified/)
    await post('submit-code', { attempt: first.attempt, code: '123456' }, 400)
    assert.deepEqual(await post('submit-code', { attempt: second.attempt, code: '654321' }), { success: true })
    assert.deepEqual(accepted, ['first@example.invalid:123456', 'second@example.invalid:654321'])
})

test('the 2FA step shows the Ring sign-in prompt as text', async t => {
    const hint = 'Please enter the code sent to +1 (555) 010-0000 via sms'
    const longHint = `${hint} ${'x'.repeat(200)}`
    let prompt = longHint
    const service = new WebService(() => ({
        using2fa: true,
        get promptFor2fa() { return prompt },
        getCurrentAuth: async () => { throw new Error('Second factor needed') },
        getAuth: async () => ({ refresh_token: 'synthetic' }),
        clearTimeouts() {}
    }), async () => true)
    const server = service.app.listen(0, '127.0.0.1')
    t.after(() => new Promise(resolve => server.close(resolve)))
    await once(server, 'listening')
    const address = `http://127.0.0.1:${server.address().port}`
    async function signIn(email) {
        const response = await fetch(`${address}/submit-account`, {
            method: 'POST',
            headers: { 'X-Ring-Mqtt-Login': '1' },
            body: new URLSearchParams({ email, password: 'synthetic' })
        })
        assert.equal(response.status, 200)
        return response.json()
    }

    const capped = await signIn('hint@example.invalid')
    assert.equal(capped.requires2fa, true)
    assert.match(capped.attempt, /^[0-9a-f-]{36}$/)
    assert.equal(capped.prompt, longHint.slice(0, 120))
    prompt = ''
    assert.equal((await signIn('empty@example.invalid')).prompt,
        'Enter the verification code Ring sent you.')

    const [, script] = webTemplate.match(/<script>([\s\S]*)<\/script>/)
    const elements = new Map()
    const context = vm.createContext({
        document: {
            addEventListener() {},
            querySelector(selector) {
                if (!elements.has(selector)) {
                    elements.set(selector, {
                        textContent: '',
                        classList: { hidden: false, toggle(_name, force) { this.hidden = force } },
                        addEventListener() {}
                    })
                }
                return elements.get(selector)
            }
        }
    })
    vm.runInContext(script, context)
    const hintElement = context.document.querySelector('#twoFactorHint')
    assert.ok(webTemplate.indexOf('id="twoFactorHint"') < webTemplate.indexOf('id="code"'))
    assert.doesNotMatch(webTemplate, /innerHTML/)

    vm.runInContext(`UIState.setTwoFactorHint(${JSON.stringify(hint)})`, context)
    assert.equal(hintElement.textContent, hint)
    assert.equal(hintElement.classList.hidden, false)
    vm.runInContext("UIState.setTwoFactorHint('')", context)
    assert.equal(hintElement.textContent, '')
    assert.equal(hintElement.classList.hidden, true)
    assert.match(script, /UIState\.setTwoFactorHint\(data\.prompt \|\| ''\)/)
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
    const oldRefreshStarted = Promise.withResolvers()
    const finishOldRefresh = Promise.withResolvers()
    const candidateProfileSeen = Promise.withResolvers()
    t.after(() => finishOldRefresh.resolve())
    const fetchLocally = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
        if (url === 'https://oauth.ring.com/oauth/token') {
            const token = new URLSearchParams(body).get('refresh_token')
            grants.push({ token, hardwareId: headers.hardware_id })
            if (token === 'renewed-legacy' && !grants.slice(0, -1).some(grant => grant.token === token)) {
                oldRefreshStarted.resolve()
                await finishOldRefresh.promise
            }
            return Response.json({ access_token: token, refresh_token: responses.shift() ?? `${token}-rotated` })
        }
        if (url === 'https://api.ring.com/clients_api/profile') {
            profiles.push(headers.hardware_id)
            if (headers.authorization === 'Bearer synthetic-denied') return Response.json({}, { status: 403 })
            if (['Bearer synthetic-next', 'Bearer renewed-legacy'].includes(headers.authorization)) {
                candidateProfileSeen.resolve()
            }
            const id = headers.authorization === 'Bearer synthetic-other-account' ? 2 : 1
            return Response.json({ profile: { id } })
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

    const statuses = []
    const onStatus = status => statuses.push(status)
    utils.event.on('ring_api_state', onStatus)
    t.after(() => utils.event.off('ring_api_state', onStatus))

    await t.test('a refresh already running cannot overwrite the verified replacement', async () => {
        const oldRefresh = client.restClient.getAuth()
        await oldRefreshStarted.promise
        let completed = false
        const nextLogin = ring.init(saved, 'synthetic-next').then(result => {
            completed = true
            return result
        })
        await candidateProfileSeen.promise
        await new Promise(resolve => setImmediate(resolve))
        const completedBeforeOldRefresh = completed
        finishOldRefresh.resolve()
        await oldRefresh
        assert.equal(await nextLogin, client)
        assert.equal(completedBeforeOldRefresh, false)
        assert.equal(JSON.parse(Buffer.from(saved.data.ring_token, 'base64')).rt, 'synthetic-next-rotated')
        assert.equal(client.restClient.authConfig.rt, 'synthetic-next-rotated')
        assert.equal(statuses.at(-1), 'connected')
    })

    await t.test('failed reauthentication leaves the existing connection visible and usable', async t => {
        const server = webService.app.listen(0, '127.0.0.1')
        t.after(() => new Promise(resolve => server.close(resolve)))
        await once(server, 'listening')
        const statusUrl = `http://127.0.0.1:${server.address().port}/get-state`
        const previous = saved.data.ring_token
        for (const token of ['synthetic-denied', 'synthetic-other-account']) {
            assert.equal(await ring.init(saved, token), false)
            const response = await fetchLocally(statusUrl)
            assert.equal((await response.json()).connected, true)
            assert.equal(saved.data.ring_token, previous)
            assert.equal(client.restClient.refreshToken, previous)
        }
        assert.deepEqual((await client.getProfile()).profile, { id: 1 })
        assert.equal(await ring.init(saved, 'synthetic-retry'), client)
        assert.equal(statuses.at(-1), 'connected')
    })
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

test('system FFmpeg encodes H.264, AAC and Opus with the streaming encoders', () => {
    const result = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=10',
        '-f', 'lavfi', '-i', 'sine=sample_rate=48000',
        '-t', '0.2', '-map', '0:v', '-map', '1:a', '-map', '1:a',
        '-c:v', 'libx264', '-c:a:0', 'aac', '-c:a:1', 'libopus', '-f', 'null', '-'
    ], { encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
})
