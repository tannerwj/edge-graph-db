import { chromium } from "playwright";
import assert from "node:assert/strict";
import { base, testKey, access, call } from "./support.mjs";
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
    await page.locator("#args").fill(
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
    await page.selectOption("#operation", "vertexIds");
    await page.locator("#args").fill(JSON.stringify({ label: "Service", limit: 1 }));
    await page.getByRole("button", { name: "Run query" }).click();
    await next.waitFor();
    await next.click();
    await page.waitForFunction(
      () =>
        JSON.parse(document.querySelector("#result").textContent).result.items[0] === "checkout",
    );
    await page.selectOption("#operation", "relationshipPresence");
    await page.getByRole("button", { name: "Run query" }).click();
    await page.locator("#result").filter({ hasText: "unconnected" }).waitFor();
    const graph = "browser-" + crypto.randomUUID();
    const connect = page.getByRole("button", { name: "Connect graph" });
    const disconnect = page.getByRole("button", { name: "Disconnect" });
    await connect.click();
    await page.locator("#key").fill("cancelled");
    await page.keyboard.press("Escape");
    await connect.click();
    assert.equal(await page.locator("#key").inputValue(), "");
    await page.locator("#graph").fill(graph);
    await page.locator("#key").fill("incorrect");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.locator("#login-error").filter({ hasText: "credential" }).waitFor();
    const privateCalls = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/v1/graphs/")) privateCalls.push(path.split("/").at(-1));
    });
    await page.locator("#key").fill(testKey());
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await disconnect.waitFor();
    assert.deepEqual(privateCalls, ["overview"]);
    assert.equal(await page.locator("#scope").innerText(), "Owner");
    await page.selectOption("#operation", "preview");
    await page.getByRole("button", { name: "Run query" }).click();
    await page.getByRole("button", { name: "Prepare transaction" }).click();
    assert.equal(await page.locator("#operation").inputValue(), "transact");
    const prepared = JSON.parse(await page.locator("#args").inputValue());
    assert.equal(prepared.ifRevision, 0);
    assert.equal(prepared.operations[0].id, "my-service");
    assert.equal(await page.locator("#vertex-count").innerText(), "0");
    await page.getByRole("button", { name: "Run query" }).click();
    await page.waitForFunction(() => document.querySelector("#vertex-count").textContent === "1");
    assert.equal(await page.locator("#operation").inputValue(), "transactionStatus");
    assert.deepEqual(JSON.parse(await page.locator("#args").inputValue()), prepared);
    await page.getByRole("button", { name: "Run query" }).click();
    await page.locator("#result").filter({ hasText: '"state": "committed"' }).waitFor();
    if (width === 1280 && !Object.keys(access).length) {
      await page.selectOption("#operation", "transact");
      await page.route(
        "**/transact",
        async (route) => {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          await route.abort();
        },
        { times: 1 },
      );
      await page.getByRole("button", { name: "Run query" }).click();
      await page.locator("#result").filter({ hasText: "Commit unconfirmed" }).waitFor();
      assert.equal(await page.locator("#operation").inputValue(), "transactionStatus");
      await page.getByRole("button", { name: "Run query" }).click();
      await page.locator("#result").filter({ hasText: '"state": "committed"' }).waitFor();
      assert.equal((await call(graph, "stats")).result.revision, 2);
    }
    await disconnect.click();
    await connect.waitFor();
    assert.doesNotMatch(await page.locator("#args").inputValue(), /my-service/);
    const reader = (await call(graph, "issueKey", { role: "read", name: "browser" })).result;
    try {
      await connect.click();
      await page.locator("#graph").fill(graph);
      await page.locator("#key").fill(reader.token);
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      await disconnect.waitFor();
      assert.equal(await page.locator("#scope").innerText(), "Read only");
      for (const op of [
        "preview",
        "transact",
        "transactionStatus",
        "issueKey",
        "revokeKey",
        "keys",
      ])
        assert.equal(await page.locator(`#operation option[value="${op}"]`).count(), 0);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      if (width === 1280 && !Object.keys(access).length) await disconnectDuringRefresh(page, graph);
      else {
        await call(graph, "revokeKey", { id: reader.id });
        await page.getByRole("button", { name: "Refresh" }).click();
        await connect.waitFor();
        await page.locator("#result").filter({ hasText: "Access ended" }).waitFor();
        assert.doesNotMatch(await page.locator("#details").innerText(), /my-service/);
      }
    } finally {
      await call(graph, "revokeKey", { id: reader.id });
    }
    await connect.click();
    await page.locator("#graph").fill(graph);
    await page.locator("#key").fill(testKey());
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await disconnect.waitFor();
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

async function disconnectDuringRefresh(page, graph) {
  const target = base + "/v1/graphs/" + graph + "/overview";
  const pending = Promise.withResolvers();
  const resume = Promise.withResolvers();
  await page.route(
    target,
    async (route) => {
      const response = await route.fetch();
      pending.resolve();
      await resume.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Refresh" }).click();
  await pending.promise;
  const response = page.waitForResponse(target);
  try {
    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.waitForFunction(() => document.querySelector("#vertex-count").textContent === "8");
  } finally {
    resume.resolve();
  }
  await (await response).finished();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page.getByRole("button", { name: "Connect graph" }).waitFor();
  assert.equal(await page.locator("#graph-name").innerText(), "Service dependencies");
  assert.doesNotMatch(await page.locator("#details").innerText(), /my-service/);
}
