import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikePhone } from "@/lib/phone-request";

const ANDROID_PHONE = "Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const ANDROID_TABLET = "Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD_OLD = "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const GOOGLEBOT_PHONE = "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

test("phones, by user agent alone", () => {
  for (const ua of [ANDROID_PHONE, IPHONE, GOOGLEBOT_PHONE]) assert.equal(looksLikePhone(null, ua), true, ua);
});

test("tablets and desktops get the wide layout: both are 768px or more", () => {
  for (const ua of [ANDROID_TABLET, IPAD_OLD, MAC]) assert.equal(looksLikePhone(null, ua), false, ua);
});

test("the client hint wins over the user agent", () => {
  assert.equal(looksLikePhone("?1", MAC), true);
  assert.equal(looksLikePhone("?0", ANDROID_PHONE), false);
});

test("a malformed hint is ignored, and nothing at all means the wide layout", () => {
  assert.equal(looksLikePhone("yes", IPHONE), true);
  assert.equal(looksLikePhone(null, null), false);
});
