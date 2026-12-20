import { test } from "node:test";
import assert from "node:assert/strict";
import { ruleReply } from "../src/lib/engines/negotiator.ts";
import { buildSequence, outreachLinks } from "../src/lib/engines/outreach.ts";
import type { ChatMessage, Lead } from "../src/lib/types.ts";

function lead(over: Partial<Lead> = {}): Lead {
  return {
    id: "lf-test",
    name: "Sharma Dental, Sector 12",
    category: "dentist",
    city: "Jaipur",
    rating: 4.5,
    reviews: 120,
    website: "sharmadental.example",
    source: "manual",
    stage: "new",
    chat: [],
    createdAt: new Date(0).toISOString(),
    score: 50,
    ...over,
  };
}

const turns = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? ("assistant" as const) : ("user" as const),
    text: "x",
    at: new Date(0).toISOString(),
  }));

test("an agreement closes the deal with a price and the won stage", () => {
  const r = ruleReply(lead({ stage: "negotiating" }), "yes, let's do it", turns(2));
  assert.equal(r.stage, "won");
  assert.equal(r.locked, true);
  assert.equal(typeof r.dealValue, "number");
  assert.match(r.reply, /14,999/);
});

test("agreement before four turns on a new lead does not close", () => {
  const r = ruleReply(lead({ stage: "new" }), "ok", turns(1));
  assert.notEqual(r.stage, "won");
  assert.equal(r.locked, false);
});

test("one clear question advances the close on every reply", () => {
  for (const msg of [
    "too expensive",
    "can you prove it",
    "I'm busy",
    "we already have an agency",
    "hi",
  ]) {
    const r = ruleReply(lead(), msg, turns(2));
    assert.ok(r.reply.includes("?"), `${msg} -> ${r.reply.slice(0, 60)}`);
    assert.equal(r.locked, false, `${msg} must not close`);
  }
});

test("objections map to the right stage", () => {
  assert.equal(ruleReply(lead({ stage: "new" }), "hello", []).stage, "contacted");
  assert.equal(
    ruleReply(lead({ stage: "negotiating" }), "that's too costly", turns(3)).stage,
    "negotiating",
  );
  assert.equal(
    ruleReply(lead({ stage: "negotiating" }), "are you a scam?", turns(3)).stage,
    "negotiating",
  );
});

test("Hinglish agreement closes too", () => {
  const r = ruleReply(lead({ stage: "negotiating" }), "haan theek hai, deal final", turns(3));
  assert.equal(r.stage, "won");
});

test("the email sequence is three days with subjects", () => {
  const seq = buildSequence(lead(), "email", "english");
  assert.deepEqual(
    seq.map((m) => m.day),
    [1, 3, 7],
  );
  assert.ok(seq.every((m) => typeof m.subject === "string" && m.subject.length > 0));
  assert.ok(seq.every((m) => m.body.length > 40));
});

test("the WhatsApp sequence is three days with no subject", () => {
  const seq = buildSequence(lead(), "whatsapp", "hinglish");
  assert.deepEqual(
    seq.map((m) => m.day),
    [1, 3, 7],
  );
  assert.ok(seq.every((m) => m.subject === undefined));
});

test("a lead with no website is pitched on invisibility, not site speed", () => {
  const body = buildSequence(lead({ website: undefined }), "email", "english")[0].body;
  assert.match(body, /can't find you at all/);
});

test("deep links are built only for details the lead actually has", () => {
  const bare = outreachLinks(lead({ website: undefined }));
  assert.equal(bare.whatsapp, undefined);
  assert.equal(bare.email, undefined);
  assert.equal(bare.instagram, undefined);
  assert.equal(bare.facebook, undefined);

  const full = outreachLinks(
    lead({
      phone: "+91 90000 00000",
      email: "a@b.example",
      instagram: "sharma",
      facebook: "sharmadental",
    }),
  );
  assert.match(full.whatsapp!, /^https:\/\/wa\.me\/919000000000\?text=/);
  assert.match(full.email!, /^mailto:a@b\.example\?subject=/);
  assert.equal(full.instagram, "https://ig.me/m/sharma");
  assert.equal(full.facebook, "https://m.me/sharmadental");
  assert.equal(full.call, "tel:+91 90000 00000");
});
