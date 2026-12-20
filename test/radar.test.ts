import { test } from "node:test";
import assert from "node:assert/strict";
import { extractContacts, normalizeUrl, hostOf } from "../src/lib/engines/hunt.ts";

test("an email on the page is found and lower-cased", () => {
  const c = extractContacts('<a href="mailto:Owner@Salon.Example">mail us</a>');
  assert.deepEqual(c.emails, ["owner@salon.example"]);
});

test("image filenames are not emails", () => {
  const c = extractContacts('<img src="logo@2x.png"> <img src="hero@2x.jpg">');
  assert.deepEqual(c.emails, []);
});

test("duplicate contacts are collapsed", () => {
  const c = extractContacts("a@b.example a@b.example A@B.example");
  assert.deepEqual(c.emails, ["a@b.example"]);
});

test("a real phone number survives, a short number does not", () => {
  const c = extractContacts("Call +91 90000 00000 or 12345");
  assert.deepEqual(c.phones, ["+919000000000"]);
});

test("social handles and a wa.me link are pulled out", () => {
  const c = extractContacts(
    '<a href="https://instagram.com/sharma.dental">ig</a>' +
      '<a href="https://facebook.com/sharmadental">fb</a>' +
      '<a href="https://wa.me/919000000000">wa</a>',
  );
  assert.equal(c.instagram, "sharma.dental");
  assert.equal(c.facebook, "sharmadental");
  assert.equal(c.whatsapp, "919000000000");
});

test("an empty page yields empty contacts, never undefined fields", () => {
  assert.deepEqual(extractContacts(""), {
    emails: [],
    phones: [],
    instagram: undefined,
    facebook: undefined,
    whatsapp: undefined,
  });
});

test("normalizeUrl adds https only when there is no scheme", () => {
  assert.equal(normalizeUrl("salon.example"), "https://salon.example");
  assert.equal(normalizeUrl(" http://salon.example "), "http://salon.example");
  assert.equal(normalizeUrl("HTTPS://salon.example"), "HTTPS://salon.example");
});

test("hostOf strips www and survives garbage", () => {
  assert.equal(hostOf("https://www.salon.example/contact"), "salon.example");
  assert.equal(hostOf("salon.example"), "salon.example");
  assert.equal(hostOf("not a url"), "not a url");
});
