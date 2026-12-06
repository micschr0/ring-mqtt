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

test('the browser ignores overlapping login submissions and allows retries', {
    skip: !chrome && 'Set CHROME_BIN to run the browser test'
}, async t => {
    const page = webTemplate.replace('</body>', `
        <script>
            const responses = [];
            const attempts = [];
            let finishFirst;
            const json = (body, ok = true) => ({ ok, json: async () => body });
            window.fetch = async (path, request) => {
                if (path === 'get-state') return json({ connected: true });
                if (path === 'submit-account') {
                    const account = request.body.get('email').split('@')[0];
                    if (account === 'first') await new Promise(resolve => { finishFirst = resolve; });
                    responses.push(account);
                    return account === 'invalid'
                        ? json({ error: 'Check the account and try again' }, false)
                        : json({ requires2fa: true, attempt: 'synthetic-' + account });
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
            async function submitAccount(account) {
                field('email').value = account + '@example.invalid';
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
                await tick();
                const sameAccountNotice = !field('reauthMessage').classList.contains('hidden') &&
                    field('reauthMessage').textContent.includes('same Ring account');
                field('reauth').click();
                await submitAccount('invalid');
                const loginError = !field('error').classList.contains('hidden') &&
                    !field('loginForm').classList.contains('hidden');
                await submitAccount('first');
                await submitAccount('overlap');
                finishFirst();
                await tick();
                await submitCode('000000');
                field('backToLogin').click();
                await submitAccount('second');
                await submitCode('123456');
                const result = document.createElement('output');
                result.id = 'test-result';
                const signedIn = !field('successMessage').classList.contains('hidden');
                const icon = new Image();
                icon.src = document.querySelector('link[rel="icon"]').href;
                await icon.decode();
                result.textContent = JSON.stringify({ responses, loginError, attempts, signedIn, sameAccountNotice, hasIcon: icon.naturalWidth > 0 });
                document.body.append(result);
            });
        </script>
    </body>`)
    const server = createServer((request, response) => {
        response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'"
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
    assert.deepEqual(JSON.parse(stdout.match(/<output id="test-result">(.*?)<\/output>/)?.[1] ?? 'null'), {
        responses: ['invalid', 'first', 'second'],
        loginError: true,
        attempts: ['synthetic-first', 'synthetic-second'],
        signedIn: true,
        sameAccountNotice: true,
        hasIcon: true
    })
})
