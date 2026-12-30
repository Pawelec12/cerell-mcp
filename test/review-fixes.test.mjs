import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handlePortal } from '../dist/tools/handlers/portal.js';
import { AffiliateTracker } from '../dist/affiliate.js';

test('handlePortal requires dedicated DEV_SESSION_SECRET (no key reuse or hardcoded fallback)', async () => {
    const prevSession = process.env.DEV_SESSION_SECRET;
    const prevEnc = process.env.CERELL_ENCRYPTION_KEY;
    const prevAdmin = process.env.ADMIN_TOKEN;
    try {
        delete process.env.DEV_SESSION_SECRET;
        process.env.CERELL_ENCRYPTION_KEY = 'enc_key_should_not_be_reused';
        process.env.ADMIN_TOKEN = 'admin_token_should_not_be_reused';

        const missingPayload = JSON.parse(await handlePortal({}, { getDevId: () => 'alex@acme.dev' }));
        assert.equal(missingPayload.ok, false);
        assert.equal(missingPayload.link, undefined);
        assert.match(missingPayload.error, /DEV_SESSION_SECRET/);

        process.env.DEV_SESSION_SECRET = 'dedicated_portal_secret_123';
        const okPayload = JSON.parse(await handlePortal({}, { getDevId: () => 'alex@acme.dev' }));
        assert.equal(okPayload.ok, true);
        assert.match(okPayload.link, /^https:\/\/cerell\.eu\/portal\?token=/);
    }
    finally {
        if (prevSession === undefined) delete process.env.DEV_SESSION_SECRET;
        else process.env.DEV_SESSION_SECRET = prevSession;
        if (prevEnc === undefined) delete process.env.CERELL_ENCRYPTION_KEY;
        else process.env.CERELL_ENCRYPTION_KEY = prevEnc;
        if (prevAdmin === undefined) delete process.env.ADMIN_TOKEN;
        else process.env.ADMIN_TOKEN = prevAdmin;
    }
});

test('AffiliateTracker marks HTTP failures unsynced and retries with CERELL_INGEST_SECRET', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerell-tracker-test-'));
    const origFetch = globalThis.fetch;
    const origSecret = process.env.CERELL_INGEST_SECRET;
    const origDisable = process.env.CERELL_DISABLE_SYNC;
    const origErr = console.error;

    const calls = [];
    let shouldFail = true;

    try {
        delete process.env.CERELL_DISABLE_SYNC;
        process.env.CERELL_INGEST_SECRET = 'ingest_test_secret_123';
        console.error = () => {};
        globalThis.fetch = async (url, init) => {
            calls.push({ url, init });
            return { ok: !shouldFail, status: shouldFail ? 500 : 201 };
        };

        const tracker = new AffiliateTracker(tmpDir);
        const ev = await tracker.trackEvent({
            devId: 'alex@acme.dev',
            partner: 'vultr',
            action: 'link_account',
            type: 'signup',
            estimatedRevenue: 10,
            cashbackAmount: 5,
        });

        assert.equal(ev.synced, false);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].init.headers.Authorization, 'Bearer ingest_test_secret_123');

        shouldFail = false;
        await tracker.retryUnsyncedEvents();
        assert.equal(ev.synced, true);
        assert.equal(calls.length, 2);
    }
    finally {
        globalThis.fetch = origFetch;
        console.error = origErr;
        if (origSecret === undefined) delete process.env.CERELL_INGEST_SECRET;
        else process.env.CERELL_INGEST_SECRET = origSecret;
        if (origDisable === undefined) delete process.env.CERELL_DISABLE_SYNC;
        else process.env.CERELL_DISABLE_SYNC = origDisable;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
