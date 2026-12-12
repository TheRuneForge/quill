import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../public/app-settings.js", import.meta.url), "utf8");

function fixture(saveError?: Error) {
  const state = { me: { email: "owner@example.com", passwordSetByUser: false, totpEnabled: false } };
  const notices: string[] = [];
  const calls: string[] = [];
  const refresh = Promise.withResolvers<typeof state.me>();
  const refreshing = Promise.withResolvers<void>();
  let closed = false;
  const button: { onclick?: () => void } = {};
  const form: { onsubmit?: (event: { preventDefault(): void; currentTarget: unknown }) => Promise<void> } = {};
  const elements = { "#settings-panel": {}, "#change-pw": button, "#pw-form": form, "#delete-account": {} };
  runInNewContext(source + "\nrenderAccountSettings();", {
    state,
    $: (selector: keyof typeof elements) => elements[selector],
    esc: String,
    showModal() {},
    closeModal() { closed = true; },
    notice: (_text: string, kind: string) => notices.push(kind),
    FormData: class extends Map<string, string> {
      constructor() { super([["newPassword", "new-password-123"]]); }
    },
    async api(path: string) {
      calls.push(path);
      if (path === "/api/set-password") {
        if (saveError) throw saveError;
        return { ok: true };
      }
      assert.equal(path, "/api/me");
      refreshing.resolve();
      return refresh.promise;
    },
  });
  button.onclick!();
  const submit = () => form.onsubmit!({ preventDefault() {}, currentTarget: form });
  return { state, notices, calls, refresh, refreshing: refreshing.promise, submit, closed: () => closed };
}

test("password save refreshes account flags while preserving a concurrent in-place edit", async () => {
  const f = fixture();
  const save = f.submit();
  await f.refreshing;
  assert.equal(f.closed(), true);
  assert.deepEqual(f.notices, ["success"]);
  f.state.me.totpEnabled = true;
  f.refresh.resolve({ ...f.state.me, passwordSetByUser: true, totpEnabled: false });
  await save;
  assert.deepEqual(f.calls, ["/api/set-password", "/api/me"]);
  assert.equal(f.state.me.passwordSetByUser, true);
  assert.equal(f.state.me.totpEnabled, true);
});

test("account replacement during refresh prevents a stale response from overwriting state", async () => {
  const f = fixture();
  const save = f.submit();
  await f.refreshing;
  const old = f.state.me;
  const replacement = { ...old, email: "other@example.com" };
  f.state.me = replacement;
  f.refresh.resolve({ ...old, passwordSetByUser: true });
  await save;
  assert.equal(f.state.me, replacement);
});

test("failed account refresh warns after a successful save and retains the cached account", async () => {
  const f = fixture();
  const cached = f.state.me;
  const save = f.submit();
  await f.refreshing;
  f.refresh.reject(new Error("offline"));
  await save;
  assert.equal(f.state.me, cached);
  assert.deepEqual(f.notices, ["success", "warning"]);
});

test("failed password save leaves the dialog open without refreshing the account", async () => {
  const f = fixture(new Error("save failed"));
  await f.submit();
  assert.equal(f.closed(), false);
  assert.deepEqual(f.calls, ["/api/set-password"]);
  assert.deepEqual(f.notices, ["error"]);
});
