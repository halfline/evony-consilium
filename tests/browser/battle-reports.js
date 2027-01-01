import { mockGoogleDrive } from "../drive-mock.js";
import assert from "node:assert/strict";

export async function battleReports({ browser, port = 4174 }) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const origin = "http://127.0.0.1:" + port;
    const files = await mockGoogleDrive(page.context());
    await page.goto(origin + "/reports/");
    await page.waitForURL(origin + "/#screen=reports");
    const screen = page.locator("#reports-screen");
    assert.equal(await screen.isVisible(), false);
    await page.locator("#google-login:not([disabled])").click();
    await page.locator("#project-tab-create").click();
    await page.locator("#project-name").fill("Battle Reports team");
    await page.locator("[form=project-create]").click();
    await screen.waitFor({ state: "visible" });
    assert.equal(await page.textContent("#report-action"), "Import report");
    assert.match(page.url(), /team=.*screen=reports/);
    await page.locator('[data-screen="project"]').click();
    await page.goBack();
    await screen.waitFor({ state: "visible" });
    await page.locator('[data-screen="players"]').click();
    await page.locator("#add-player").click();
    await page.locator("#new-player-name").fill("Scout");
    await page.locator("#new-player-form [type=submit]").click();
    await page.locator("#player-screen").waitFor({ state: "visible" });
    await page.locator('[data-screen="reports"]').click();
    const requests = [];
    page.on("request", (request) => {
      if (request.url().startsWith(origin + "/reports/"))
        requests.push([request.method(), request.url()]);
    });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    // Use the same reference artwork the scanner looks for, without a player's recording.
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 540;
      canvas.height = 1200;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(8);
      const recorder = new MediaRecorder(stream, {
        mimeType: "video/webm;codecs=vp8",
      });
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      const stopped = new Promise((resolve) => (recorder.onstop = resolve));
      const load = async (name) => {
        const image = new Image();
        image.src = "reports/engine/" + name + ".png";
        await image.decode();
        return image;
      };
      const [back, title] = await Promise.all(["back", "details"].map(load));
      recorder.start();
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = "#b5a790";
        ctx.fillRect(0, 0, 540, 1200);
        ctx.drawImage(back, 0, 63, 75, 82.5);
        ctx.drawImage(title, 172.5, 79.5, 195, 38);
        ctx.fillStyle = "#ffd242";
        ctx.fillRect(80, 258, 43, 17);
        ctx.fillStyle = "#241c10";
        ctx.fillRect(47, 332, 111, 29);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 20px Arial";
        ctx.fillText("Scout", 75, 354);
        await new Promise((resolve) => setTimeout(resolve, 140));
      }
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((t) => t.stop());
      const input = document.querySelector("#report-file");
      const transfer = new DataTransfer();
      transfer.items.add(
        new File(chunks, "sample.webm", { type: "video/webm" }),
      );
      input.files = transfer.files;
      input.dispatchEvent(new Event("change"));
    });
    await page.click("#report-run");
    assert.equal(await page.textContent("#report-status"), "Cancelled");
    await page.route(
      "**/upload/drive/v3/files?*",
      (route) =>
        route.fulfill({ status: 503, json: { error: { message: "Offline" } } }),
      { times: 1 },
    );
    await page.click("#report-run");
    const detail = page.locator("#report-detail");
    await detail.waitFor({ state: "visible", timeout: 90000 });
    assert.equal(
      await screen.locator("video,pre,input:not([type=file])").count(),
      0,
    );
    const scout = detail.locator(".report-members button").first();
    assert.match(await scout.textContent(), /Scout/i);
    await page.locator("#report-retry").waitFor({ state: "visible" });
    assert.match(await page.textContent("#report-sync"), /Not saved/);
    await page.click("#report-retry");
    await page.locator("#report-feedback").waitFor({ state: "hidden" });
    const imported = [...files.values()].filter(
      (f) => f.data?.format === "evony-consilium-battle-reports",
    );
    assert.equal(imported.length, 1);
    assert.equal(imported[0].data.importedBy, "team@example.test");
    assert.ok(Date.parse(imported[0].data.importedAt));
    assert.doesNotMatch(
      await detail.textContent(),
      /Imported by|team@example\.test/,
    );
    const participant = imported[0].data.reports[0].participants[0];
    assert.equal(participant.name, "Scout");
    assert.ok(participant.playerId != null);
    const history = page.locator("#report-history-list");
    await scout.click();
    await detail.getByRole("button", { name: "View player" }).click();
    await page.locator("#player-screen").waitFor({ state: "visible" });
    await page.locator('[data-screen="reports"]').click();
    await page.locator("#account-menu summary").click();
    await page.locator("#sign-out").click();
    await page.locator("#login-screen").waitFor({ state: "visible" });
    assert.equal(await screen.isVisible(), false);
    assert.equal(await page.locator("#report-content").textContent(), "");
    const team = [...files.values()].find(
      (file) => file.data?.format === "evony-consilium-team",
    );
    const logins = team.data.plan.activityLog.filter((entry) =>
      entry.changes.includes("Logged in"),
    );
    assert.deepEqual(
      logins.map((entry) => entry.account),
      ["team@example.test"],
    );
    assert.equal(await history.textContent(), "");
    await page.locator("#google-login:not([disabled])").click();
    await page.locator("#project-list .project-row button").first().click();
    await page.locator('[data-screen="reports"]').click();
    await page.locator('[data-report-type="other"]').click();
    await history.locator("button.map-row").first().click();
    await scout.waitFor();
    assert.doesNotMatch(
      await detail.textContent(),
      /Imported by|team@example\.test/,
    );
    await page.goBack();
    await history.locator("button.map-row").first().waitFor();
    const troop = {
      type: "ranged",
      tier: 12,
      kills: 18324,
      survived: 0,
      wounded: 300,
      deserted: 0,
      dead: 12,
      holy_palace_souls: 0,
    };
    imported[0].data.reports.push(
      {
        title: "Attacks Won",
        battle_time: "2026-12-01 10:10:10",
        sides: { left: "attacker", right: "defender" },
        summary: {
          left: { name: "Scout", sent: 20000 },
          right: { name: "Other", sent: 0 },
        },
        buffs_percent: {
          allied_buff: { left: { ranged: { attack: 560, hp: 340 } } },
          enemy_debuff: { right: { ranged: { defense: -220 } } },
        },
        participants: [
          {
            name: "Scout",
            side: "attacker",
            troops: [troop],
            generals: [{ name: "Ada", level: 42 }],
            subordinate_cities: [{ name: "Kyoto", troops: [troop] }],
          },
        ],
      },
      {
        title: "Defenses Lost",
        battle_time: "2026-12-02 12:34:56",
        participants: [],
      },
    );
    imported[0].file.version = String(Number(imported[0].file.version) + 1);
    await page.click("#report-refresh");
    for (const [kind, title] of [
      ["attack", "Attacks Won"],
      ["defense", "Defenses Lost"],
    ]) {
      await page.locator('[data-report-type="' + kind + '"]').click();
      await history.getByTitle(title).waitFor();
      assert.equal(await history.locator("button.map-row").count(), 1);
      assert.ok(await page.locator("#report-drop").isVisible());
      await history.getByTitle(title).click();
      assert.equal(await page.textContent("#report-heading"), title);
      if (kind === "attack") {
        assert.match(await detail.innerText(), /20,000/);
        const sections = detail.getByRole("combobox", {
          name: "Battle details",
        });
        await sections.selectOption("Buffs");
        const stats = detail.locator(".report-buffs");
        assert.deepEqual(await stats.locator("thead th").allTextContents(), [
          "Buff (%)",
          "Archers",
        ]);
        assert.equal(await stats.locator("td").first().textContent(), "560");
        assert.equal(await stats.locator("img").count(), 0);
        await sections.selectOption("Debuffs");
        assert.equal(
          await stats.locator("thead th").first().textContent(),
          "Debuff (%)",
        );
        assert.equal(await stats.locator("td").first().textContent(), "-220");
        await sections.selectOption("Players");
        await scout.click();
        assert.match(await detail.innerText(), /Ada/);
        assert.match(await detail.innerText(), /Archers T12/);
        assert.equal(await detail.locator(".report-tiers img").count(), 0);
        await sections.selectOption("Subcities");
        assert.doesNotMatch(await detail.innerText(), /Scout/);
        await detail.getByRole("button", { name: /Kyoto/ }).click();
        assert.match(await detail.innerText(), /18,324/);
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.setViewportSize({ width: 1200, height: 850 });
        await detail.getByRole("button", { name: "Overview" }).click();
        assert.match(await detail.innerText(), /20,000/);
      }
      await page.getByRole("button", { name: "Back to reports" }).click();
      await history.getByTitle(title).waitFor();
    }
    assert.ok(requests.length > 0);
    for (const [method, url] of requests) {
      assert.equal(method, "GET");
      assert.equal(new URL(url).origin, origin);
    }
  } finally {
    await page.close();
  }
}
