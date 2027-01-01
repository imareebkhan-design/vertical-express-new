import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { useMobileSurface } from "@/hooks/use-mobile-surface";
import { SHELL_COVER_ATTRIBUTE, SHELL_COVER_SCRIPT } from "@/lib/native/shell-cover";

/**
 * ISS-120: the server's HTML carries a real layout, chosen from the request,
 * and the browser corrects it. The correction must not be a hydration error:
 * React throws the server's HTML away when that happens.
 */

let narrow = false;
let listeners: (() => void)[] = [];
window.matchMedia = ((query: string) => ({
  get matches() { return narrow; },
  media: query,
  addEventListener: (_: string, fn: () => void) => listeners.push(fn),
  removeEventListener: (_: string, fn: () => void) => { listeners = listeners.filter((l) => l !== fn); },
})) as unknown as typeof window.matchMedia;

function Page({ phoneFirst, isNative = false }: { phoneFirst: boolean; isNative?: boolean }) {
  return useMobileSurface(isNative, phoneFirst) ? <h1>Phone</h1> : <main>Desktop</main>;
}

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function hydrate(phoneFirst: boolean) {
  const host = document.createElement("div");
  host.innerHTML = renderToString(<Page phoneFirst={phoneFirst} />);
  document.body.append(host);
  const served = host.textContent;
  const errors: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(host, <Page phoneFirst={phoneFirst} />, { onRecoverableError: (e) => errors.push(e) });
  });
  return { host, served, errors };
}

test("a right guess: the served layout stays", async () => {
  narrow = true;
  const { host, served, errors } = await hydrate(true);
  assert.equal(served, "Phone");
  assert.equal(host.textContent, "Phone");
  assert.deepEqual(errors, []);
});

test("a wrong guess is corrected both ways, with no hydration error", async () => {
  for (const [guess, screen, servedText, finalText] of [
    [true, false, "Phone", "Desktop"],
    [false, true, "Desktop", "Phone"],
  ] as const) {
    narrow = screen;
    const { host, served, errors } = await hydrate(guess);
    assert.equal(served, servedText);
    assert.equal(host.textContent, finalText);
    assert.deepEqual(errors, []);
    await act(async () => root?.unmount());
    root = null;
  }
});

test("resizing switches the layout without a reload", async () => {
  narrow = false;
  const { host } = await hydrate(false);
  narrow = true;
  await act(async () => listeners.forEach((l) => l()));
  assert.equal(host.textContent, "Phone");
});

test("the native shell always gets the phone layout", () => {
  assert.match(renderToString(<Page phoneFirst={false} isNative />), /Phone/);
});

/* ---- the app lock: served content must not show before it ---- */

function covered(native: boolean, stored: Record<string, string>, storageFails = false): boolean {
  const attributes: string[] = [];
  new Function("window", SHELL_COVER_SCRIPT)({
    Capacitor: native ? { isNativePlatform: () => true } : undefined,
    localStorage: { getItem: (k: string) => { if (storageFails) throw new Error("blocked"); return stored[k] ?? null; } },
    document: { documentElement: { setAttribute: (name: string) => attributes.push(name) } },
  });
  return attributes.includes(SHELL_COVER_ATTRIBUTE);
}

test("the page is covered in the shell when a lock or onboarding is due", () => {
  assert.equal(covered(true, { ve_onboarded: "true", ve_biometric_enabled: "true" }), true);
  assert.equal(covered(true, {}), true);
  assert.equal(covered(true, {}, true), true, "unreadable settings fail closed");
});

test("nothing is covered in a browser, or in the shell with nothing due", () => {
  assert.equal(covered(false, { ve_biometric_enabled: "true" }), false);
  assert.equal(covered(true, { ve_onboarded: "true" }), false);
});
