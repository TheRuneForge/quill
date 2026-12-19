import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/dependabot-automerge.yml", import.meta.url), "utf8");

test("Dependabot auto-merge requires the repository owner to approve the exact current head", () => {
  assert.match(workflow, /pull_request_review:\s*\n\s*types: \[submitted, dismissed\]/);
  assert.match(workflow, /review\.user\.login == 'DataRunesmith'/);
  assert.match(workflow, /review\.commit_id == github\.event\.pull_request\.head\.sha/);
  assert.match(workflow, /pull_request\.state == 'open'/);
  assert.match(workflow, /pull_request\.base\.ref == 'dev'/);
  assert.match(workflow, /--match-head-commit/);
  assert.match(workflow, /update-type == 'version-update:semver-minor'/);
  assert.match(workflow, /update-type == 'version-update:semver-patch'/);
  assert.doesNotMatch(workflow, /update-type != 'version-update:semver-major'/);
  assert.doesNotMatch(workflow, /gh pr review --approve/);
  assert.doesNotMatch(workflow, /actions\/checkout@/);
  assert.match(workflow, /permissions: \{\}/);
  assert.match(workflow, /disable-auto-merge:[\s\S]*?pull-requests: write/);
});

test("pending auto-merge is disabled after a push, draft conversion, or non-approval review", () => {
  assert.match(workflow, /pull_request_target:[\s\S]*?types: \[synchronize, reopened, converted_to_draft, edited\]/);
  assert.match(workflow, /github\.event_name == 'pull_request_target'/);
  assert.match(workflow, /github\.event\.action == 'synchronize'/);
  assert.match(workflow, /github\.event\.action == 'converted_to_draft'/);
  assert.match(workflow, /github\.event\.action == 'dismissed'/);
  assert.match(workflow, /github\.event\.review\.state != 'approved'/);
  assert.match(workflow, /gh pr merge --disable-auto/);
});
