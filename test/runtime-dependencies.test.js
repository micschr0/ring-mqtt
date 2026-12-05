import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createServer } from 'node:tls'
import { doesFfmpegSupportCodec } from '@homebridge/camera-utils'
import { Aedes } from 'aedes'
import { load } from 'js-yaml'
import { connectAsync } from 'mqtt'
import { MediaStreamTrack, RTCPeerConnection, RtpHeader, RtpPacket } from 'werift'
import { go2rtcConfig } from '../lib/go2rtc.js'
import { mqttOptions } from '../lib/mqtt-options.js'
import { WeriftPeerConnection } from '../lib/streaming/peer-connection.js'

test('MQTT publishes and receives on a TLS broker with a verified certificate', { timeout: 8000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'ring-mqtt-tls-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const keyFile = join(directory, 'key.pem')
    const certFile = join(directory, 'cert.pem')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-subj', '/CN=ring-mqtt-test', '-addext', 'subjectAltName=IP:127.0.0.1',
        '-keyout', keyFile, '-out', certFile, '-days', '1'], { stdio: 'ignore' })
    const broker = await Aedes.createBroker()
    const server = createServer({ key: await readFile(keyFile), cert: await readFile(certFile) }, broker.handle)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = `mqtts://127.0.0.1:${server.address().port}`
    let client
    try {
        await assert.rejects(connectAsync(url, mqttOptions(url, '--reconnectPeriod=0')),
            { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
        client = await connectAsync(url, mqttOptions(url, `--ca=${certFile},--reconnectPeriod=0`))
        await client.subscribeAsync('ring/test')
        const received = once(client, 'message', { signal: AbortSignal.timeout(2000) })
        await client.publishAsync('ring/test', 'synthetic-state', { qos: 1 })
        const [topic, value] = await received
        assert.equal(topic, 'ring/test')
        assert.equal(value.toString(), 'synthetic-state')
    } finally {
        await client?.endAsync()
        await new Promise(resolve => server.close(resolve))
        await new Promise(resolve => broker.close(resolve))
    }
})

test('go2rtc YAML preserves credentials, loopback and stream command values', () => {
    const cameras = [{ deviceId: '123', deviceTopic: 'ring/site/camera/123' }]
    const script = '/opt/ring-mqtt/scripts/start-stream.sh'
    const synthetic = { livestream_user: '${RTSP_TEST_USER}', livestream_pass: 'value: ${RTSP_TEST_PASSWORD:fallback} # text' }
    const serialized = go2rtcConfig(cameras, synthetic, script, true)
    const config = load(serialized)
    assert.deepEqual(config.rtsp, {
        listen: ':8554', username: synthetic.livestream_user, password: synthetic.livestream_pass,
        default_query: 'video&audio=aac&audio=opus'
    })
    assert.equal(config.streams['123_event'], `exec:${script} 123 event ring/site/camera/123 {output}#killsignal=15`)
    assert.equal(load(go2rtcConfig(cameras, {}, script)).rtsp.listen, '127.0.0.1:8554')
    assert.ok(!serialized.includes('${'), 'go2rtc must not interpolate configured credentials')
})

test('camera-utils can invoke the system FFmpeg capability probe', async () => {
    assert.equal(await doesFfmpegSupportCodec('libx264'), true)
})

test('the Ring WebRTC adapter negotiates and receives a video RTP packet locally', { timeout: 12_000 }, async () => {
    const localIce = {
        iceServers: [], iceUseDefaultStunServer: false, iceUseIpv6: false,
        iceInterfaceAddresses: { udp4: '127.0.0.1' }
    }
    const ring = new WeriftPeerConnection(localIce)
    const other = new RTCPeerConnection({ ...localIce, codecs: ring.pc.getConfiguration().codecs })
    const video = new MediaStreamTrack({ kind: 'video' })
    const ringCandidates = []
    const subscription = ring.onIceCandidate.subscribe(candidate => ringCandidates.push(candidate))
    let interval
    try {
        const offer = await ring.createOffer()
        assert.match(offer.sdp, /H264\/90000/)
        assert.match(offer.sdp, /opus\/48000\/2/)
        await other.setRemoteDescription(offer)
        assert.ok(ringCandidates.length > 0)
        for (const candidate of ringCandidates) await other.addIceCandidate(candidate)
        const transceiver = other.getTransceivers().find(item => item.kind === 'video')
        transceiver.direction = 'sendonly'
        await transceiver.sender.replaceTrack(video)
        await other.setLocalDescription(await other.createAnswer())
        await ring.acceptAnswer(other.localDescription)

        const payload = Buffer.from([0x65, 0x11, 0x22])
        const received = Promise.withResolvers()
        const receiver = ring.onVideoRtp.subscribe(received.resolve)
        let sequenceNumber = 0
        interval = setInterval(() => {
            sequenceNumber++
            video.writeRtp(new RtpPacket(new RtpHeader({
                sequenceNumber, timestamp: sequenceNumber * 3000, marker: true
            }), payload))
        }, 50)
        const timeout = setTimeout(() => received.reject(new Error('No video RTP received')), 5000)
        try {
            assert.deepEqual((await received.promise).payload, payload)
        } finally {
            clearTimeout(timeout)
            receiver.unsubscribe()
        }
    } finally {
        clearInterval(interval)
        subscription.unsubscribe()
        ring.close()
        await other.close()
    }
})
