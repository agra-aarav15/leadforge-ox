import { describe, it, expect } from "vitest";
import { huntCrawl } from "../../src/lib/engines/hunt";
import { GuardError } from "../../src/lib/net/guard";

describe("huntCrawl SSRF guard", () => {
  it("refuses loopback targets", async () => {
    await expect(huntCrawl("http://127.0.0.1/")).rejects.toMatchObject({
      name: "GuardError",
      code: "PRIVATE_ADDRESS",
    });
  });

  it("refuses cloud metadata link-local target", async () => {
    await expect(huntCrawl("http://169.254.169.254/")).rejects.toMatchObject({
      name: "GuardError",
      code: "PRIVATE_ADDRESS",
    });
  });

  it("refuses private LAN target", async () => {
    await expect(huntCrawl("http://192.168.31.1/")).rejects.toMatchObject({
      name: "GuardError",
      code: "PRIVATE_ADDRESS",
    });
  });

  it("rejects with a GuardError instance", async () => {
    await expect(huntCrawl("http://127.0.0.1/")).rejects.toBeInstanceOf(GuardError);
  });
});
