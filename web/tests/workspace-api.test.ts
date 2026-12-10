import { describe, expect, test } from "bun:test";
import { getWorkspaceId, isWatchEvent, rawFileUrl, workspaceApiPrefix } from "../src/lib/api";

describe("workspace URL routing", () => {
  const workspace = "/w/abc123def456/";

  test("recognizes workspace IDs at a path boundary", () => {
    expect(getWorkspaceId(workspace)).toBe("abc123def456");
    expect(getWorkspaceId("/w/a_B-9")).toBe("a_B-9");
    expect(getWorkspaceId("/w/a_B-9/api/config")).toBe("a_B-9");
    expect(getWorkspaceId("/w/abc.invalid/")).toBeNull();
    expect(getWorkspaceId("/other/w/abc123def456/")).toBeNull();
    expect(getWorkspaceId("/")).toBeNull();
  });

  test("chooses workspace and standalone API prefixes", () => {
    expect(workspaceApiPrefix(workspace)).toBe("/w/abc123def456/api");
    expect(workspaceApiPrefix("/")).toBe("/api");
  });

  test("scopes raw URLs and preserves encoding and options", () => {
    for (const [pathname, prefix] of [[workspace, "/w/abc123def456/api"], ["/", "/api"]]) {
      expect(rawFileUrl("docs/a b#c.md", { pathname, download: true, rev: 0 }))
        .toBe(`${prefix}/raw/docs/a%20b%23c.md?download=1&rev=0`);
      expect(rawFileUrl("docs/a b#c.md", { pathname, gitRef: "refs/heads/main" }))
        .toBe(`${prefix}/git/raw/refs%2Fheads%2Fmain/docs/a%20b%23c.md`);
    }
  });

  test("validates SSE watch events including config updates", () => {
    expect(isWatchEvent({ type: "config", path: "", isDir: false, ts: 123 })).toBe(true);
    expect(isWatchEvent({ type: "git", path: "", isDir: false, ts: 123 })).toBe(true);
    expect(isWatchEvent({ type: "create", path: ".git", isDir: true, ts: 123 })).toBe(true);
    expect(isWatchEvent({ type: "unknown", path: "", isDir: false, ts: 123 })).toBe(false);
    expect(isWatchEvent(null)).toBe(false);
  });
});
