import chalk from 'chalk'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname } from 'path'
import { fileURLToPath } from 'url'
import utils from './utils.js'
import { createHash, randomBytes } from 'crypto'
import writeFileAtomic from 'write-file-atomic'
import debugModule from 'debug'
const debug = debugModule('ring-mqtt')

export default new class State {
    constructor() {
        this.valid = false
        this.writeScheduled = false
        this.data = {
            ring_token: '',
            systemId: '',
            devices: {}
        }
    }

    async init() {
        this.file = (process.env.RUNMODE === 'standard')
            ? dirname(fileURLToPath(new URL('.', import.meta.url)))+'/ring-state.json'
            : '/data/ring-state.json'
        await this.loadStateData()

        // Only temporary to remove any legacy values from state file
        if (this.data.hasOwnProperty('push_credentials')) {
            delete this.data.push_credentials
            await this.saveStateFile()
        }
    }

    async loadStateData() {
        let file
        try {
            file = await open(this.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        } catch (error) {
            if (error.code !== 'ENOENT') throw new Error('Could not open private Ring state.')
            await this.initStateData()
            return
        }
        try {
            if (!(await file.stat()).isFile()) throw new Error()
            await file.chmod(0o600)
            debug('Reading latest data from state file: '+this.file)
            this.data = JSON.parse(await file.readFile('utf8'))
            if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data)) throw new Error()
            if (!Object.hasOwn(this.data, 'systemId')) {
                this.data.systemId = createHash('sha256').update(randomBytes(32)).digest('hex')
            }
            // Convert legacy state file with empty device array.
            if (!this.data.devices || typeof this.data.devices !== 'object' || Array.isArray(this.data.devices)) {
                this.data.devices = {}
            }
            this.valid = true
        } catch {
            throw new Error('Could not read private Ring state; the saved file was preserved.')
        } finally {
            await file.close()
        }
    }

    async initStateData() {
        this.data.systemId = (createHash('sha256').update(randomBytes(32)).digest('hex'))
        debug(chalk.yellow('State file '+this.file+' not found. No saved state data available.'))
    }

    async saveStateFile() {
        // The writeScheduled flag is a hack to keep from writing too often when there are burst
        // of state updates such as during startup. If a state file update is already scheduled
        // then calls to this function are skipped.
        if (!this.writeScheduled) {
            this.writeScheduled = true
            await utils.sleep(1)
            this.writeScheduled = false
            try {
                await writeFileAtomic(this.file, JSON.stringify(this.data), { mode: 0o600 })
                debug('Successfully saved updated state file: '+this.file)
            } catch (err) {
                debug(chalk.red('Failed to save updated state file: '+this.file))
            }
        }
    }

    updateToken(newRefreshToken) {
        debug('Saving updated refresh token to state file')
        this.data.ring_token = newRefreshToken
        this.saveStateFile()
    }

    setDeviceSavedState(deviceId, stateData) {
        this.data.devices[deviceId] = stateData
        this.saveStateFile()
    }

    getDeviceSavedState(deviceId) {
        return this.data.devices.hasOwnProperty(deviceId) ? this.data.devices[deviceId] : false
    }

    getAllSavedStates() {
        return this.data.devices
    }
}
