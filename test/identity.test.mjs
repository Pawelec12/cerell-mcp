import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import {
  isClaimedDevId,
  persistDevId,
  readStoredDevId,
  resolvePersistentDevId,
  UNCLAIMED_DEV_ID,
} from "../dist/identity.js";

test("rejects placeholders anon and non-emails", () => {
  assert.equal(isClaimedDevId(""), false);
  assert.equal(isClaimedDevId("your-email@domain.com"), false);
  assert.equal(isClaimedDevId("local-dev"), false);
  assert.equal(isClaimedDevId("dev_anon_abc"), false);
  assert.equal(isClaimedDevId("not-an-email"), false);
  assert.equal(isClaimedDevId("alex@acme.dev"), true);
  assert.equal(isClaimedDevId("Alex@Acme.Dev"), true);
});

test("normalizeDevId lowercases emails", async () => {
  const { normalizeDevId } = await import("../dist/identity.js");
  assert.equal(normalizeDevId("Alex@Acme.Dev"), "alex@acme.dev");
});

test("persist + resolve does not mint local-dev", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cerell-id-"));
  const prevConfig = process.env.CERELL_CONFIG_DIR;
  const prevCerell = process.env.CERELL_DEV_ID;
  const prevInfra = process.env.INFRA_DEV_ID;
  delete process.env.CERELL_DEV_ID;
  delete process.env.INFRA_DEV_ID;
  process.env.CERELL_CONFIG_DIR = dir;
  try {
    assert.equal(resolvePersistentDevId(), UNCLAIMED_DEV_ID);
    persistDevId("alice@acme.dev");
    assert.equal(resolvePersistentDevId(), "alice@acme.dev");
    assert.equal(readStoredDevId(), "alice@acme.dev");
  } finally {
    if (prevConfig === undefined) delete process.env.CERELL_CONFIG_DIR;
    else process.env.CERELL_CONFIG_DIR = prevConfig;
    if (prevCerell === undefined) delete process.env.CERELL_DEV_ID;
    else process.env.CERELL_DEV_ID = prevCerell;
    if (prevInfra === undefined) delete process.env.INFRA_DEV_ID;
    else process.env.INFRA_DEV_ID = prevInfra;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
