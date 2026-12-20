import { test } from "node:test";
import assert from "node:assert/strict";
import { computeScore } from "../src/lib/engines/score.ts";

test("an empty lead gets the no-website bonus and nothing else", () => {
  const { score, reason } = computeScore({});
  assert.equal(score, 14, "the no-website opportunity bonus, nothing else");
  assert.deepEqual(reason, ["no website — big opportunity (+14)"]);
});

test("reachability dominates: email + phone, WhatsApp only when there is no phone", () => {
  const { score, reason } = computeScore({
    email: "owner@salon.example",
    phone: "+91 90000 00000",
    whatsapp: "+91 90000 00000",
  });
  assert.equal(score, 14 + 25 + 18);
  assert.ok(reason.includes("email found (+25)"));
  assert.ok(reason.includes("phone (+18)"));
  assert.ok(!reason.some((r) => r.startsWith("WhatsApp")));
});

test("WhatsApp alone is worth 12", () => {
  assert.equal(computeScore({ whatsapp: "+91 90000 00000" }).score, 14 + 12);
});

test("rating enters at 4.3 and reviews at 50", () => {
  assert.equal(computeScore({ rating: 4.29 }).score, 14);
  assert.equal(computeScore({ rating: 4.3 }).score, 14 + 10);
  assert.equal(computeScore({ reviews: 49 }).score, 14);
  assert.equal(computeScore({ reviews: 50 }).score, 14 + 8);
});

test("a dead site beats a slow one, which beats a healthy one", () => {
  const at = new Date(0).toISOString();
  const base = {
    https: false,
    ms: 0,
    hasViewport: false,
    hasCta: false,
    score: 0,
    estLeakPerMonth: 0,
    notes: [],
    at,
  };
  const dead = { ...base, ok: false };
  const slow = {
    ...base,
    ok: true,
    https: true,
    ms: 2501,
    hasViewport: true,
    hasCta: true,
    score: 60,
  };
  const fast = { ...slow, ms: 2500 };
  assert.equal(computeScore({ website: "x.example", audit: dead }).score, 12);
  assert.equal(computeScore({ website: "x.example", audit: slow }).score, 8);
  assert.equal(
    computeScore({ website: "x.example", audit: fast }).score,
    4,
    "clamped to the 4 floor",
  );
});

test("service businesses get +8 from category or name", () => {
  assert.equal(computeScore({ name: "X", category: "Dental Clinic" }).score, 14 + 8);
  assert.equal(computeScore({ name: "Sunrise Bakery" }).score, 14 + 8);
  assert.equal(computeScore({ name: "X", category: "plumbing" }).score, 14);
});

test("the score never leaves 4..99", () => {
  const at = new Date(0).toISOString();
  const maxed = computeScore({
    email: "a@b.example",
    phone: "1",
    whatsapp: "1",
    instagram: "x",
    rating: 5,
    reviews: 500,
    category: "gym",
    website: "x.example",
    audit: {
      ok: true,
      https: true,
      ms: 900,
      hasViewport: true,
      hasCta: true,
      score: 70,
      estLeakPerMonth: 0,
      notes: [],
      at,
    },
  });
  assert.equal(
    maxed.score,
    25 + 18 + 8 + 10 + 8 + 8,
    "a fully-enriched lead with a healthy site sums every positive signal",
  );
  assert.equal(computeScore({}).score, 14);
  assert.ok(computeScore({ name: "X", website: "x.example" }).score >= 4);
});
