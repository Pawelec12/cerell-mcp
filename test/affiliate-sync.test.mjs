import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { AffiliateTracker } from "../dist/affiliate.js";

test("trackEvent syncs claimed email events to Cerell API", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cerell-aff-"));
  const calls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ success: true }), { status: 201 });
  };

  try {
    const tracker = new AffiliateTracker(dir);
    const ev = await tracker.trackEvent({
      devId: "Alex@Acme.Dev",
      partner: "vultr",
      action: "signup",
      type: "signup",
      estimatedRevenue: 10,
      cashbackAmount: 1,
    });

    assert.equal(ev.status, "pending");
    assert.equal(ev.unlockedAmount, 0);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/mcp\/events$/);
    assert.equal(calls[0].body.devId, "alex@acme.dev");
    assert.equal(calls[0].body.partner, "vultr");
    assert.equal(calls[0].body.id, ev.id);
  } finally {
    globalThis.fetch = prevFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("trackEvent skips sync for placeholder emails", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cerell-aff-"));
  const calls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(url);
    return new Response("{}", { status: 200 });
  };

  try {
    const tracker = new AffiliateTracker(dir);
    await tracker.trackEvent({
      devId: "your-email@domain.com",
      partner: "vultr",
      action: "signup",
      type: "signup",
      estimatedRevenue: 1,
      cashbackAmount: 0.1,
    });
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = prevFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
