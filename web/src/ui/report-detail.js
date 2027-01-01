import { element, table, columns, names } from "./player-fields.js";
import { BUFF_TYPES } from "../domain/troops.js";
import { labelWithIcon } from "./icons.js";
import { option } from "./dom.js";

const number = new Intl.NumberFormat("en-US");
const format = (value) =>
  typeof value === "number" ? number.format(value) : (value ?? "—");
const labels = {
  hp: "HP",
  sent: "Troops sent",
  lost_power: "Power lost",
  troop_amount: "Troops",
  holy_palace_troop_soul: "Holy Palace souls",
  holy_palace_souls: "Holy Palace souls",
  subordinate_cities_power: "Subcity power",
  turned_death_to_survival: "Death to survival",
  killing: "Kills",
  fire_arrow: "Fire arrow",
  tower: "Archer tower",
};
function label(key) {
  return (
    labels[key] ||
    names[key] ||
    key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase())
  );
}
const fields = [
  "kills",
  "survived",
  "wounded",
  "dead",
  "deserted",
  "holy_palace_souls",
];
const troopRows = (owner) => (Array.isArray(owner.troops) ? owner.troops : []);
const cities = (player) =>
  Array.isArray(player.subordinate_cities) ? player.subordinate_cities : [];
const playerName = (p) =>
  p.name || (p.slot ? "Player " + p.slot : "Unknown player");

function dataTable(parent, headings, title) {
  const box = element("div", undefined, "player-table-scroll");
  const grid = table(headings);
  grid.setAttribute("aria-label", title);
  box.append(grid);
  parent.append(box);
  return grid;
}
function row(grid, title, values) {
  const tr = grid.tBodies[0].insertRow();
  const th = element("th");
  th.scope = "row";
  th.append(title);
  tr.append(th);
  for (const value of values) tr.insertCell().textContent = format(value);
  return tr;
}
export function battleSides(report) {
  return ["left", "right"].map((key, i) => {
    const side =
      report.sides?.[key] ||
      (/^defen/i.test(report.title)
        ? ["defender", "attacker"]
        : /^attack/i.test(report.title)
          ? ["attacker", "defender"]
          : [])[i];
    const leader =
      side && report.participants.find((p) => p.side === side && p.slot === 1);
    return {
      key,
      role: side ? label(side) : label(key),
      name: (report.summary?.[key]?.name || leader?.name)?.replace(
        /^\[\s*([^\]]+?)\s*\]\s*/,
        "[$1] ",
      ),
    };
  });
}
function overview(panel, report, teams) {
  for (const [key, title] of [
    ["summary", "Overview"],
    ["reinforcements", "Reinforcements"],
    ["main_general", "Main general"],
    ["assistant_general", "Assistant general"],
    ["subordinate_city", "Subcities"],
  ]) {
    const pair = teams.map((team) => report[key]?.[team.key] || {});
    const stats = [...new Set(pair.flatMap(Object.keys))].filter(
      (field) => field !== "name",
    );
    if (!stats.length && !pair.some((entry) => entry.name)) continue;
    const grid = dataTable(panel, [title, ...teams.map((t) => t.role)], title);
    grid.classList.add("report-comparison");
    if (key === "summary")
      row(
        grid,
        "Player",
        teams.map((t) => t.name),
      );
    else if (pair.some((entry) => entry.name))
      row(
        grid,
        "Name",
        pair.map((entry) => entry.name),
      );
    for (const stat of stats)
      row(
        grid,
        label(stat),
        pair.map((entry) => entry[stat]),
      );
  }
}
function buffs(panel, teams, group, title) {
  if (!group) return;
  const types = [
    ...new Set([
      ...columns,
      ...Object.keys(group.left || {}),
      ...Object.keys(group.right || {}),
    ]),
  ].filter((type) => group.left?.[type] || group.right?.[type]);
  for (const team of teams) {
    const stats = group[team.key];
    if (!stats) continue;
    const heading = [team.role, team.name].filter(Boolean).join(" · ");
    panel.append(element("h3", heading));
    const grid = dataTable(
      panel,
      [title + " (%)", ...types.map(label)],
      heading + " " + title,
    );
    grid.classList.add("report-buffs");
    for (const stat of BUFF_TYPES) {
      const values = types.map((type) => stats[type]?.[stat]);
      if (values.some((v) => v != null)) row(grid, label(stat), values);
    }
  }
}
function total(rows, key) {
  if (!rows.length || rows.some((r) => !Number.isFinite(r[key]))) return null;
  return rows.reduce((n, r) => n + r[key], 0);
}
function troops(panel, owner) {
  const rows = troopRows(owner);
  if (!rows.length) {
    panel.append(element("p", "No troop details recorded.", "muted"));
    return;
  }
  const grid = dataTable(
    panel,
    ["Troops", ...fields.map(label)],
    "Troops by tier",
  );
  grid.classList.add("report-tiers");
  row(
    grid,
    "Total",
    fields.map((key) => total(rows, key)),
  );
  for (const troop of rows) {
    let unit = troop.type ? label(troop.type) : troop.label_ocr || "Unknown";
    if (troop.tier)
      unit += (troop.type === "tower" ? " Lv. " : " T") + troop.tier;
    row(
      grid,
      unit,
      fields.map((key) => troop[key]),
    );
  }
}
function roster(panel, participants, subcities, getPlan, openPlayer) {
  const title = subcities ? "Subcities" : "Players";
  function showList() {
    panel.replaceChildren();
    for (const side of new Set(participants.map((p) => p.side))) {
      const members = participants.filter((p) => p.side === side);
      const entries = members.flatMap((player) =>
        (subcities ? cities(player) : [player]).map((owner) => ({
          player,
          owner,
        })),
      );
      if (!entries.length) continue;
      const group = side ? label(side) + "s" : title;
      panel.append(element("h3", group + " · " + entries.length));
      const grid = dataTable(
        panel,
        [subcities ? "Subcity" : "Player", "Kills", "Wounded", "Dead"],
        group,
      );
      grid.classList.add("report-members");
      for (const { player, owner } of entries) {
        const button = element(
          "button",
          subcities ? owner.name || "Unknown subcity" : playerName(player),
        );
        const tr = row(
          grid,
          button,
          ["kills", "wounded", "dead"].map((key) =>
            total(troopRows(owner), key),
          ),
        );
        tr.onclick = () => showMember(player, owner, button);
      }
    }
  }
  function showMember(player, owner, button) {
    const list = [...panel.children];
    panel.replaceChildren();
    const toolbar = element("div", undefined, "player-march-toolbar");
    const back = element("button");
    labelWithIcon(back, "back");
    back.setAttribute("aria-label", "Back to " + title.toLowerCase());
    back.onclick = () => {
      panel.replaceChildren(...list);
      button.focus();
    };
    toolbar.append(back, element("h3", button.textContent));
    const matches = getPlan().keeps.filter((k) =>
      player.playerId != null
        ? k.id === player.playerId
        : player.name && k.name === player.name,
    );
    if (matches.length === 1) {
      const profile = element("button", "View player");
      profile.onclick = () => openPlayer(matches[0].id);
      toolbar.append(profile);
    }
    panel.append(toolbar);
    if (player.generals?.length && !subcities) {
      const grid = dataTable(
        panel,
        ["General", "Level", "Power", "Status"],
        "Generals",
      );
      for (const g of player.generals)
        row(grid, g.name || g.label || "Unknown general", [
          g.level,
          g.power,
          g.status,
        ]);
    }
    troops(panel, owner);
    back.focus();
  }
  showList();
}
export function renderBattle(panel, entry, report, getPlan, openPlayer) {
  const teams = battleSides(report);
  const players = report.participants;
  const stats = report.buffs_percent;
  const sections = [];
  if (
    [
      "summary",
      "main_general",
      "assistant_general",
      "subordinate_city",
      "reinforcements",
    ].some((key) => report[key])
  )
    sections.push(["Overview", (body) => overview(body, report, teams)]);
  if (stats?.allied_buff || stats?.traps)
    sections.push([
      "Buffs",
      (body) => {
        buffs(body, teams, stats.allied_buff, "Buff");
        buffs(body, teams, stats.traps, "Traps");
      },
    ]);
  if (stats?.enemy_debuff)
    sections.push([
      "Debuffs",
      (body) => buffs(body, teams, stats.enemy_debuff, "Debuff"),
    ]);
  if (players.length)
    sections.push([
      "Players",
      (body) => roster(body, players, false, getPlan, openPlayer),
    ]);
  if (players.some((p) => cities(p).length))
    sections.push([
      "Subcities",
      (body) => roster(body, players, true, getPlan, openPlayer),
    ]);
  if (entry.mailbox_entries.length)
    sections.push([
      "Mail",
      (body) => {
        const grid = dataTable(
          body,
          ["Battle", "Opponent", "Date"],
          "Battlefield mail",
        );
        for (const mail of entry.mailbox_entries)
          row(grid, mail.title || "Battle", [mail.opponent, mail.date]);
      },
    ]);
  panel.replaceChildren();
  if (!sections.length) {
    panel.append(element("p", "No further battle details recorded.", "muted"));
    return;
  }
  const tabs = element("div", undefined, "tabs player-detail-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Battle details");
  const picker = element("label", "Section", "player-section-select");
  const select = element("select");
  picker.append(select);
  select.setAttribute("aria-label", "Battle details");
  const body = element("div", undefined, "report-section");
  function activate(index) {
    select.selectedIndex = index;
    [...tabs.children].forEach((button, i) => {
      button.classList.toggle("active", i === index);
      button.setAttribute("aria-pressed", String(i === index));
    });
    body.replaceChildren();
    sections[index][1](body);
  }
  sections.forEach(([name], index) => {
    const button = element("button", name);
    button.onclick = () => activate(index);
    tabs.append(button);
    select.append(option(name, name));
  });
  select.onchange = () => activate(select.selectedIndex);
  panel.append(tabs, picker, body);
  activate(0);
}
