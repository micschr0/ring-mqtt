import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { webTemplate } from '../lib/web-template.js'

const chrome = process.env.CHROME_BIN

test('the browser submits the current attempt ID from the other form', {
    skip: !chrome && 'Set CHROME_BIN to run the browser test'
}, async t => {
    const page = webTemplate.replace('</body>', `
        <script>
            const ids = ['synthetic-first', 'synthetic-second'];
            const attempts = [];
            const json = (body, ok = true) => ({ ok, json: async () => body });
            window.fetch = async (path, request) => {
                if (path === 'get-state') return json({ connected: false });
                if (path === 'submit-account') {
                    return json({ requires2fa: true, attempt: ids.shift() });
                }
                if (path === 'submit-code') {
                    attempts.push(request.body.get('attempt'));
                    return request.body.get('code') === '000000'
                        ? json({ error: 'Try again' }, false)
                        : json({ success: true });
                }
                throw new Error('Unexpected request: ' + path);
            };

            const tick = () => new Promise(resolve => setTimeout(resolve, 0));
            const field = id => document.getElementById(id);
            async function submitAccount() {
                field('email').value = 'synthetic@example.invalid';
                field('password').value = 'synthetic';
                field('loginForm').requestSubmit();
                await tick();
            }
            async function submitCode(code) {
                field('code').value = code;
                field('twoFactorForm').requestSubmit();
                await tick();
            }

            document.addEventListener('DOMContentLoaded', async () => {
                await submitAccount();
                await submitCode('000000');
                field('backToLogin').click();
                await submitAccount();
                await submitCode('123456');
                const result = document.createElement('output');
                result.id = 'test-result';
                const signedIn = !field('successMessage').classList.contains('hidden');
                result.textContent = attempts.join(',') + ':' + signedIn;
                document.body.append(result);
            });
        </script>
    </body>`)
    const server = createServer((request, response) => {
        response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"
        }).end(page)
    }).listen(0, '127.0.0.1')
    t.after(() => new Promise(resolve => server.close(resolve)))
    await once(server, 'listening')
    const profile = await mkdtemp(join(tmpdir(), 'ring-mqtt-chrome-'))
    t.after(() => rm(profile, { recursive: true, force: true }))
    const { stdout } = await promisify(execFile)(chrome, [
        '--headless', '--disable-background-networking', `--user-data-dir=${profile}`,
        '--dump-dom', '--virtual-time-budget=1000', `http://127.0.0.1:${server.address().port}`
    ], { timeout: 15_000 })
    assert.equal(stdout.match(/<output id="test-result">(.*?)<\/output>/)?.[1],
        'synthetic-first,synthetic-second:true')
})
