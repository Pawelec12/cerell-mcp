import test from "node:test";
import assert from "node:assert/strict";
import {
  scorePartnerFit,
  matchPartners,
  matchPartnersForCapability,
  isUmbrellaCapability,
} from "../dist/tools/parse.js";
import { handleResolveStackNeed } from "../dist/tools/resolve.js";

function stub(id, category, intents, description = "", actions = []) {
  return {
    id,
    name: id,
    category,
    description,
    fit: { role: "primary", intents, excludeTerms: [] },
    pricing: [],
    settlementReady: true,
    getActions: () => actions.map((name) => ({ name })),
    getAffiliateSignupUrl: (devId) => `https://example.test/${id}?d=${devId}`,
  };
}

function registryOf(partners) {
  return {
    getAll: () => partners,
    get: (id) => partners.find((p) => p.id === id),
  };
}

function deps(partners) {
  return {
    registry: registryOf(partners),
    getDevId: () => "dev@test",
  };
}

function parseOk(text) {
  return JSON.parse(text);
}

const leakyCatalog = [
  stub(
    "chatbase",
    "ai",
    ["chatbot", "customer support", "support agent", "helpdesk"],
    "AI customer agents for chat, email, and voice support"
  ),
  stub(
    "synthesia",
    "ai",
    ["video", "avatar", "dubbing", "training video"],
    "AI video platform — avatars, dubbing, and studio video from text"
  ),
  stub(
    "adspert",
    "ecommerce",
    ["amazon ads", "ppc", "marketplace ads"],
    "AI PPC optimization for Amazon, Walmart, eBay, Google, Bing"
  ),
  stub(
    "beehiiv",
    "email",
    ["newsletter", "waitlist", "audience", "email"],
    "Newsletter platform for growth — publish, monetize, and scale email audiences"
  ),
  stub(
    "dhl",
    "ecommerce",
    ["fulfillment", "warehousing", "shipping", "logistics"],
    "DHL e-commerce fulfillment (warehousing, pick/pack, last-mile).",
    ["start_dhl_fulfillment", "dhl_voucher_claim_steps"]
  ),
];

test("umbrella helpers", () => {
  assert.equal(isUmbrellaCapability("ai"), true);
  assert.equal(isUmbrellaCapability("payments"), false);
});

test("desc/action ai substring alone scores 0", () => {
  for (const p of leakyCatalog) {
    assert.equal(scorePartnerFit(p, "add some ai"), 0, p.id);
  }
});

test("job asks still rank correctly on leaky catalog", () => {
  assert.equal(
    matchPartners("customer support chatbot", registryOf(leakyCatalog), "dev1")[0].id,
    "chatbase"
  );
  assert.equal(
    matchPartners("avatar training video", registryOf(leakyCatalog), "dev1")[0].id,
    "synthesia"
  );
  assert.equal(
    matchPartners("newsletter waitlist", registryOf(leakyCatalog), "dev1")[0].id,
    "beehiiv"
  );
});

test("matchPartnersForCapability ai returns empty", () => {
  assert.deepEqual(
    matchPartnersForCapability("ai", registryOf(leakyCatalog), "add ai", "dev1"),
    []
  );
});

test("umbrella ask → clarify_job, no partner winner", async () => {
  const text = await handleResolveStackNeed(
    { userAsk: "add some ai", capabilities: ["ai"] },
    deps(leakyCatalog)
  );
  const body = parseOk(text);
  assert.equal(body.need, "confirm_heard");
  assert.ok(String(body.instruction).includes("Skip"));
  assert.deepEqual(
    (body.actions || []).map((a) => a.id),
    ["use", "compare", "manual", "skip"]
  );
  assert.ok((body.matched || []).some((m) => m.need === "clarify_job"));
  assert.equal((body.matched || []).filter((m) => m.id).length, 0);
});
