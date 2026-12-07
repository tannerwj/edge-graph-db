import { chromium } from "playwright";
import assert from "node:assert/strict";
import { base, testKey, access } from "./support.mjs";
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || "chrome",
  headless: true,
});
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    if (Object.keys(access).length)
      await page.route(new URL(base).origin + "/**", async (route) => {
        try {
          const response = await route.fetch({
            headers: { ...route.request().headers(), ...access },
            maxRedirects: 0,
          });
          await route.fulfill({ response });
        } catch {
          throw Error("Authenticated browser request did not complete.");
        }
      });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(() => document.querySelector("#vertex-count")?.textContent === "8");
    await page.selectOption("#vertex", "checkout");
    assert.match(await page.locator("#details").innerText(), /ledger/);
    await page.selectOption("#operation", "neighbors");
    await page.getByRole("button", { name: "Run query" }).click();
    await page.waitForFunction(() =>
      document.querySelector("#result").textContent.includes("checkout.ledger"),
    );
    await page.selectOption("#operation", "walk");
    await page.getByRole("button", { name: "Run query" }).click();
    const profile = page.getByRole("region", { name: "Traversal work" });
    await profile.getByText(/Edges examined 3 · Vertices reached 3/).waitFor();
    assert.equal(await profile.locator("li").count(), 2);
    const walkArgs = JSON.parse(await page.locator("#args").inputValue());
    await page.locator("#args").fill(JSON.stringify({ ...walkArgs, budget: 1 }));
    await page.getByRole("button", { name: "Run query" }).click();
    await page.locator("#result").filter({ hasText: "Expansion budget exceeded" }).waitFor();
    await profile.getByText("Edges examined 2 · Budget 1").waitFor();
    await page.selectOption("#operation", "pathPage");
    await page
      .locator("#args")
      .fill(
        JSON.stringify({
          id: "checkout",
          steps: [{ type: "DEPENDS_ON" }, { type: "DEPENDS_ON" }],
          budget: 1,
          limit: 1,
        }),
      );
    await page.getByRole("button", { name: "Run query" }).click();
    const advance = page.getByRole("button", { name: "Next page" });
    await advance.waitFor();
    const empty = JSON.parse(await page.locator("#result").textContent()).result;
    assert.deepEqual(empty.items, []);
    assert.ok(empty.next);
    await advance.click();
    await page.waitForFunction(() =>
      document.querySelector("#result").textContent.includes('"events.warehouse"'),
    );
    assert.deepEqual(JSON.parse(await page.locator("#result").textContent()).result.items, [
      {
        vertices: ["events", "warehouse"],
        edges: ["checkout.events", "events.warehouse"],
      },
    ]);
    await page.selectOption("#operation", "vertices");
    await page.locator("#args").fill(JSON.stringify({ limit: 1 }));
    await page.getByRole("button", { name: "Run query" }).click();
    const next = page.getByRole("button", { name: "Next page" });
    await next.waitFor();
    const first = JSON.parse(await page.locator("#result").textContent()).result;
    await next.click();
    await page.waitForFunction(
      (id) => JSON.parse(document.querySelector("#result").textContent).result.items[0].id !== id,
      first.items[0].id,
    );
    const args = JSON.parse(await page.locator("#args").inputValue());
    assert.equal(args.after, first.next);
    assert.equal(args.revision, first.revision);
    await page.selectOption("#operation", "getMany");
    assert.equal(await next.isVisible(), false);
    await page.getByRole("button", { name: "Run query" }).click();
    await page.waitForFunction(
      () => JSON.parse(document.querySelector("#result").textContent).result.items.length === 5,
    );
    await page.getByRole("button", { name: "Connect graph" }).click();
    await page.locator("#graph").fill("browser-" + crypto.randomUUID());
    await page.locator("#key").fill("incorrect");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.locator("#login-error").filter({ hasText: "credential" }).waitFor();
    await page.locator("#key").fill(testKey());
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByRole("button", { name: "Disconnect" }).waitFor();
    await page.selectOption("#operation", "transact");
    await page.getByRole("button", { name: "Run query" }).click();
    await page.waitForFunction(() => document.querySelector("#vertex-count").textContent === "1");
    await page.reload();
    await page.getByRole("button", { name: "Connect graph" }).waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    assert.deepEqual(errors, []);
    await page.waitForFunction(() => document.querySelector("#vertex-count").textContent === "8");
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
    console.log(
      "PASS browser example, inspection, query, auth, mutation, credential lifetime and layout at",
      width,
    );
  }
} finally {
  await browser.close();
}
