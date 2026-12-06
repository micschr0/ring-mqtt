import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import Camera from '../devices/camera.js'
import utils from '../lib/utils.js'

const dingUrl = 'https://recording.example.invalid/ding.mp4'
const ding = {
    event_id: 'synthetic-ding',
    recording_status: 'ready',
    visualizations: { cloud_media_visualization: { media: [{ file_type: 'VIDEO', url: dingUrl }] } }
}
const readyWithoutVideo = { event_id: 'synthetic-motion', recording_status: 'ready' }
const motionUrl = 'https://recording.example.invalid/motion.mp4'
const readyWithVideo = {
    ...ding,
    event_id: 'second-motion',
    visualizations: { cloud_media_visualization: { media: [{ file_type: 'VIDEO', url: motionUrl }] } }
}

test('camera info publishes an RTSP address without credentials', async t => {
    const username = 'viewer@site/path'
    const password = '${RTSP_TEST_PASSWORD}:?#@%2F'
    t.mock.method(utils, 'config', () => ({ livestream_user: username, livestream_pass: password }))
    t.mock.method(utils, 'getHostFqdn', async () => 'camera.example.invalid')
    const camera = Object.assign(Object.create(Camera.prototype), {
        deviceId: '123',
        device: { isDoorbot: false, name: 'Test Camera', getHealth: async () => null },
        entity: { info: { state_topic: 'ring/site/camera/123/info/state' } },
        data: { motion: { events: [] }, stream: { live: {} } },
        getDeviceHistory: async () => ({ items: [] }),
        debug() {}
    })

    await camera.initAttributeEntities()
    const events = utils.event
    utils.event = new EventEmitter()
    t.after(() => { utils.event = events })
    const { default: mqtt } = await import('../lib/mqtt.js')
    const published = t.mock.fn()
    mqtt.client = { publish: published }
    await camera.publishAttributes()

    assert.equal(published.mock.callCount(), 1)
    const [topic, payload, options] = published.mock.calls[0].arguments
    assert.equal(topic, camera.entity.info.state_topic)
    assert.equal(options.retain ?? false, false)
    assert.equal(JSON.parse(payload).stream_Source, 'rtsp://camera.example.invalid:8554/123_live')
    for (const secret of [username, password]) {
        assert.ok(!payload.includes(secret))
        assert.ok(!payload.includes(encodeURIComponent(secret)))
    }
    camera.discoveryPublished = true
    camera.entity.snapshot = { topic: 'snapshot/image', json_attributes_topic: 'snapshot/attributes' }
    camera.data.snapshot = { cache: Buffer.from('synthetic image') }
    camera.entity.event_select = { state_topic: 'select/state', json_attributes_topic: 'select/attributes' }
    camera.data.event_select = { state: 'Ding 1', recordingUrl: dingUrl }
    camera.publishSnapshot()
    camera.publishEventSelectState()
    camera.mqttPublish('homeassistant/example/config', '{"name":"example"}', false)
    camera.mqttPublish('homeassistant/old/config', '', false)
    assert.deepEqual(published.mock.calls.slice(1).map(({ arguments: [topic, , options] }) => [topic, options.retain]), [
        ['snapshot/image', false], ['snapshot/attributes', false],
        ['select/state', true], ['select/attributes', false],
        ['homeassistant/example/config', true], ['homeassistant/old/config', true]
    ])
})

test('person recordings continue through the next page when motion history is incomplete', async () => {
    const pages = []
    const camera = Object.assign(Object.create(Camera.prototype), {
        async getDeviceHistory(query) {
            pages.push(query)
            return query.pagination_key
                ? { items: [{ ...ding, cv: { person_detected: true } }] }
                : { items: [readyWithoutVideo], pagination_key: 'next==' }
        }
    })
    assert.deepEqual((await camera.getRecordedEvents('person', 1)).map(event => event.event_id), [ding.event_id])
    assert.deepEqual(pages, [{ event_types: 'motion', limit: 50 }, { pagination_key: 'next', event_types: 'motion', limit: 50 }])
})

for (const [label, motion, dings, expected] of [
    ['first ready motion without video followed by playable motion', [readyWithoutVideo, readyWithVideo], [ding], dingUrl],
    ['no motion', [], [ding], dingUrl],
    ['no events', [], [], '<Recording Not Found>']
]) {
    test(`a doorbell can select ding recordings with ${label}`, async t => {
        t.mock.method(utils, 'getHostFqdn', async () => 'localhost')
        const camera = Object.assign(Object.create(Camera.prototype), {
            deviceId: '123',
            device: { isDoorbot: true, name: 'Test Doorbell', getHealth: async () => null },
            entity: { event_select: { options: ['Ding 1'] }, event_stream: {} },
            data: {
                motion: { events: motion }, ding: { events: [] },
                stream: { live: {}, event: {} },
                event_select: { state: 'Motion 1', recordingUrlExpire: 0 }
            },
            async getDeviceHistory({ event_types }) { return { items: event_types === 'ding' ? dings : motion } },
            debug() {},
            updateDeviceState() {},
            publishEventSelectState() {}
        })

        const passes = []
        for (let pass = 0; pass < 2; pass++) {
            await camera.initAttributeEntities()
            const stream = Boolean(camera.entity.event_stream)
            const select = Boolean(camera.entity.event_select)
            if (select) await camera.setEventSelect('Ding 1')
            passes.push({ stream, select, url: camera.data.event_select.recordingUrl })
        }
        assert.deepEqual(passes, [
            { stream: true, select: true, url: expected },
            { stream: true, select: true, url: expected }
        ], 'initial discovery and rediscovery on the same camera')
    })
}

test('selecting a ready event without a URL clears the previous clip and ID', async () => {
    const motionHistory = Promise.withResolvers()
    const camera = Object.assign(Object.create(Camera.prototype), {
        entity: { event_select: { options: ['Ding 1', 'Motion 1'] } },
        data: {
            stream: { event: {} },
            event_select: { state: 'Ding 1', recordingUrlExpire: 0 }
        },
        async getDeviceHistory({ event_types }) {
            return { items: event_types === 'ding' ? [ding] : await motionHistory.promise }
        },
        debug() {},
        updateDeviceState() {},
        publishEventSelectState() {}
    })

    await camera.setEventSelect('Ding 1')
    assert.equal(camera.data.event_select.recordingUrl, dingUrl)
    assert.equal(camera.data.event_select.eventId, ding.event_id)
    camera.data.event_select.recordingUrlExpire = Date.now() + 60_000
    const selection = camera.setEventSelect('Motion 1')
    assert.equal(camera.data.event_select.recordingUrl, null)
    assert.equal(camera.data.event_select.eventId, '0')
    motionHistory.resolve([readyWithoutVideo])
    await selection
    assert.equal(camera.data.event_select.recordingUrl, '<Recording Not Found>')
    assert.equal(camera.data.event_select.eventId, '0')
})

test('ringstream receives an error instead of an unavailable clip', async () => {
    const camera = Object.assign(Object.create(Camera.prototype), {
        data: { event_select: { state: 'Ding 1' } },
        getDeviceHistory: async () => ({ items: [] }),
        debug() {}
    })
    const result = await camera.getEventRecording()
    assert.match(result.error, /No recording available/)
    assert.equal(result.recordingUrl, undefined)
})

test('a late Motion lookup cannot overwrite a newer Motion selection after selecting Ding', async () => {
    const firstMotion = Promise.withResolvers()
    const publishedUrls = []
    let motionRequests = 0
    const camera = Object.assign(Object.create(Camera.prototype), {
        entity: { event_select: { options: ['Motion 1', 'Ding 1'] } },
        data: {
            stream: { event: {} },
            event_select: { state: 'Motion 1', recordingUrlExpire: 0 }
        },
        async getDeviceHistory({ event_types }) {
            if (event_types === 'ding') return { items: [ding] }
            return { items: ++motionRequests === 1 ? await firstMotion.promise : [readyWithoutVideo] }
        },
        debug() {},
        updateDeviceState() {},
        publishEventSelectState() { publishedUrls.push(this.data.event_select.recordingUrl) }
    })

    const stale = camera.setEventSelect('Motion 1')
    await camera.setEventSelect('Ding 1')
    assert.equal(camera.data.event_select.recordingUrl, dingUrl)
    await camera.setEventSelect('Motion 1')
    assert.equal(camera.data.event_select.recordingUrl, '<Recording Not Found>')

    firstMotion.resolve([readyWithVideo])
    await stale
    assert.equal(camera.data.event_select.state, 'Motion 1')
    assert.equal(camera.data.event_select.recordingUrl, '<Recording Not Found>')
    assert.equal(camera.data.event_select.eventId, '0')
    assert.deepEqual(publishedUrls, [dingUrl, '<Recording Not Found>'])
})

test('a late transcoding response cannot publish progress for an old lookup of the same selection', async t => {
    const firstTranscode = Promise.withResolvers()
    const transcodingStarted = Promise.withResolvers()
    const publishedUrls = []
    t.mock.method(utils, 'sleep', async () => {})
    let motionRequests = 0
    const camera = Object.assign(Object.create(Camera.prototype), {
        device: {
            restClient: {
                async request({ method }) {
                    if (method === 'GET') return { status: 'done', result_url: motionUrl }
                    transcodingStarted.resolve()
                    return firstTranscode.promise
                }
            }
        },
        entity: { event_select: { options: ['Motion 1 (Transcoded)', 'Ding 1'] } },
        data: {
            stream: { event: {} },
            event_select: { state: 'Motion 1 (Transcoded)', recordingUrlExpire: 0 }
        },
        async getDeviceHistory({ event_types }) {
            if (event_types === 'ding') return { items: [ding] }
            return { items: ++motionRequests === 1 ? [readyWithVideo] : [] }
        },
        debug() {},
        updateDeviceState() {},
        publishEventSelectState() { publishedUrls.push(this.data.event_select.recordingUrl) }
    })

    const stale = camera.setEventSelect('Motion 1 (Transcoded)')
    await transcodingStarted.promise
    await camera.setEventSelect('Ding 1')
    await camera.setEventSelect('Motion 1 (Transcoded)')
    firstTranscode.resolve({ status: 'pending' })
    await stale
    assert.deepEqual(publishedUrls, [dingUrl, '<Recording Not Found>'])
})
