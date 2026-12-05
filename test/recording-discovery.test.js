import assert from 'node:assert/strict'
import test from 'node:test'
import Camera from '../devices/camera.js'
import utils from '../lib/utils.js'

const dingUrl = 'https://recording.example.invalid/ding.mp4'
const ding = {
    event_id: 'synthetic-ding',
    recording_status: 'ready',
    visualizations: { cloud_media_visualization: { media: [{ file_type: 'VIDEO', url: dingUrl }] } }
}

for (const [label, motion, dings, expected] of [
    ['motion without video', [{ event_id: 'synthetic-motion', recording_status: 'ready' }], [ding], dingUrl],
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

        await camera.initAttributeEntities()
        assert.ok(camera.entity.event_stream)
        await camera.setEventSelect('Ding 1')
        assert.equal(camera.data.event_select.recordingUrl, expected)
    })
}
