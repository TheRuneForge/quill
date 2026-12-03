import assert from "node:assert/strict";
import test from "node:test";
import { publicMessage } from "../src/public-error.ts";

test("messages written for the user pass through", () => {
  assert.equal(publicMessage(new Error("Lösenordet måste vara minst 10 tecken"), "x"), "Lösenordet måste vara minst 10 tecken");
  assert.equal(publicMessage("not an error", "Okänt fel"), "Okänt fel");
});

test("database and upstream errors are masked", () => {
  for (const message of ["D1_ERROR: no such table", "UNIQUE constraint failed: accounts.email", "x SQLITE_BUSY", '{"error":"x"}', "<html>502</html>", "AADSTS70000 bad"])
    assert.equal(publicMessage(new Error(message), "x"), "Något gick fel. Försök igen senare.", message);
  assert.equal(publicMessage(new Error("a".repeat(500)), "x").length, 300);
});
