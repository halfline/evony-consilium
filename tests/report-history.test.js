import test from "node:test";
import assert from "node:assert/strict";
import {
  ReportHistory,
  groupBattles,
  linkPlayers,
} from "../web/src/services/report-history.js";

function fixture() {
  const files = new Map();
  const workspace = {
    key: () => "account:folder:team",
    healthy: () => true,
    project: { folder: { id: "folder" } },
    sync: {
      file: {
        id: "team",
        parents: ["folder"],
        capabilities: { canEdit: true },
      },
    },
    account: { email: "editor@example.test" },
    drive: {
      children: async () => [...files.values()].map((item) => item.file),
      createJSON: async (name, data, folder, { appProperties }) => {
        assert.equal(folder.id, "folder");
        const file = {
          name,
          id: String(files.size),
          version: "1",
          appProperties,
        };
        files.set(file.id, { file, data });
        return file;
      },
      loadJSON: async (file, read) => ({
        file,
        data: read(files.get(file.id).data),
      }),
    },
  };
  return { workspace, files, history: new ReportHistory(workspace) };
}
const report = {
  title: "Attack",
  battle_time: "2026-08-01 12:03:50",
  participants: [{ name: "Scout", seconds: 12 }],
};
const result = { reports: [report], mailbox_entries: [] };

test("overlapping recordings keep distinct data and group matching battles", async () => {
  const { workspace, history, files } = fixture();
  await history.save("first", result);
  const fresh = new ReportHistory(workspace);
  const repeat = structuredClone(result);
  repeat.reports[0].participants[0].seconds = 71;
  const saved = await fresh.save("repeat", repeat);
  assert.equal(saved.duplicate, true);
  assert.equal(saved.matched.importId, "first");
  assert.equal(files.size, 1);
  const other = { ...report, battle_time: "2026-08-01 13:00:00" };
  const overlap = {
    reports: [{ ...report, buffs_percent: { attack: 300 } }, other],
    mailbox_entries: [],
  };
  const { entries } = await fresh.save("second", overlap);
  assert.equal(files.size, 2);
  assert.deepEqual(
    groupBattles(entries)
      .map((group) => group.length)
      .sort(),
    [1, 2],
  );
  assert.equal(entries[0].importedBy, workspace.account.email);
  assert.ok(Date.parse(entries[0].importedAt));
});
test("undated battles with distinct participants remain separate", () => {
  const entries = [
    {
      reports: [
        { participants: [{ name: "A" }] },
        { participants: [{ name: "B" }] },
      ],
    },
  ];
  assert.equal(groupBattles(entries).length, 2);
});
test("only unique roster names get a persistent player link", () => {
  const players = [{ id: 4, name: "Scout" }];
  assert.equal(
    linkPlayers(result, players).reports[0].participants[0].playerId,
    4,
  );
  players.push({ id: 5, name: "Scout" });
  assert.equal(
    linkPlayers(result, players).reports[0].participants[0].playerId,
    undefined,
  );
  assert.equal(report.participants[0].playerId, undefined);
});
test("read-only teams can load reports without creating imports", async () => {
  const { workspace, history, files } = fixture();
  await history.save("first", result);
  workspace.sync.file.capabilities.canEdit = false;
  assert.equal((await history.list()).length, 1);
  await assert.rejects(history.save("second", result), /read-only/);
  assert.equal(files.size, 1);
});
test("changing teams during a Drive lookup cancels the upload", async () => {
  const { workspace, history, files } = fixture();
  workspace.drive.children = async () => {
    workspace.key = () => "another team";
    return [];
  };
  await assert.rejects(history.save("first", result), /Reopen/);
  assert.equal(files.size, 0);
});

test("replaying the original recording preserves a corrected name", async () => {
  const { workspace, history, files } = fixture();
  workspace.drive.conditionalSave = async (file, data) => {
    const updated = { ...file, version: "2" };
    files.set(file.id, { file: updated, data });
    return updated;
  };
  await history.save("first", result);
  const corrected = structuredClone(result);
  corrected.reports[0].participants[0].name = "★Scout★";
  await history.save("first", corrected);
  const fresh = new ReportHistory(workspace);
  const repeat = await fresh.save("second", result);
  assert.equal(repeat.duplicate, true);
  assert.equal(repeat.entries[0].reports[0].participants[0].name, "★Scout★");
  assert.equal(files.size, 1);
});

test("a damaged import does not block other reports", async () => {
  const { history, files } = fixture();
  files.set("broken", {
    file: { id: "broken", appProperties: { reportTeam: "team" } },
    data: {},
  });
  const saved = await history.save("first", result);
  assert.equal(saved.entries.length, 1);
  assert.equal(history.invalid.size, 1);
});
