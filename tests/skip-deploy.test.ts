/**
 * Which commits Vercel builds (scripts/skip-deploy.sh, run through ignoreCommand).
 * Skipping a real change would leave production behind without any red check, so the
 * script is run for real, in a throwaway repository.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const script = path.resolve("scripts/skip-deploy.sh");
const repo = mkdtempSync(path.join(tmpdir(), "skip-deploy-"));
after(() => rmSync(repo, { recursive: true, force: true }));

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" }).trim();

function commit(file: string): string {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), String(Math.random()));
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", file);
  return git("rev-parse", "HEAD");
}

function decision(previous?: string, target = "production"): "skip" | "build" {
  const env: NodeJS.ProcessEnv = { ...process.env, VERCEL_GIT_PREVIOUS_SHA: previous ?? "", VERCEL_ENV: target };
  const { status } = spawnSync("sh", [script], { cwd: repo, env });
  // Vercel knows two answers; anything else fails the deployment.
  assert.ok(status === 0 || status === 1, `exit ${status}`);
  return status === 0 ? "skip" : "build";
}

git("init", "-q");
const first = commit("src/app/page.tsx");

test("bookkeeping, docs and tests do not deploy", () => {
  commit("corpus/scripture/ingest-progress.json");
  assert.equal(decision(), "skip");
  commit("docs/NOT_ALONE.md");
  commit("tests/x.test.ts");
  commit("ROADMAP.md");
  assert.equal(decision(first), "skip");
});

test("anything the site is built from deploys", () => {
  for (const file of ["src/lib/csp.ts", "data/canon.json", "package-lock.json", "vercel.json", "eval/src/compare.ts"]) {
    const before = git("rev-parse", "HEAD");
    commit(file);
    assert.equal(decision(before), "build", file);
  }
});

test("a bookkeeping commit on top does not hide a real one below it", () => {
  const before = git("rev-parse", "HEAD");
  commit("src/app/layout.tsx");
  commit("corpus/scripture/manifest.json");
  assert.equal(decision(before), "build");
});

test("an unknown previous deployment builds", () => {
  assert.equal(decision("0123456789012345678901234567890123456789"), "build");
});

test("a preview is never built: it has no environment variables", () => {
  const before = git("rev-parse", "HEAD");
  commit("src/app/page.tsx");
  assert.equal(decision(before, "preview"), "skip");
  assert.equal(decision(before), "build");
});

test("Vercel runs the script", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as { ignoreCommand?: string };
  assert.equal(config.ignoreCommand, "sh scripts/skip-deploy.sh");
});
