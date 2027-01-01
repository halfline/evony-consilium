import {
  groupBattles,
  linkPlayers,
  ReportHistory,
} from "../services/report-history.js";
import { view, option } from "./dom.js";
import { element } from "./player-fields.js";
import { battleSides, renderBattle } from "./report-detail.js";

export function createReportHistory({
  root,
  tab,
  getPlan,
  openPlayer,
  changed,
}) {
  const $ = view(root, tab);
  const list = $("report-history-list"),
    status = $("report-sync"),
    retry = $("report-retry"),
    library = $("report-library"),
    detail = $("report-detail"),
    picker = $("report-capture");
  let history,
    revision = 0,
    saved = [],
    local = [],
    pending = null,
    current = null,
    displayed = null;
  const tabs = root.querySelectorAll("[data-report-type]");
  const notice = $("report-history-status");
  let selected = "attack",
    groups = [];
  function type(report) {
    if (/^attack/i.test(report.title) || report.sides?.left === "attacker")
      return "attack";
    if (/^defen/i.test(report.title) || report.sides?.left === "defender")
      return "defense";
    return "other";
  }
  function render() {
    const entries = [
      ...local,
      ...saved.filter(
        (e) => !local.some((item) => item.importId === e.importId),
      ),
    ];
    groups = groupBattles(entries);
    for (const entry of entries) {
      if (!entry.reports.length)
        groups.push([
          { entry, report: { title: "Battlefield mail", participants: [] } },
        ]);
    }

    notice.textContent = history.invalid.size
      ? "Some report files could not be read."
      : "";
    showGrid();
  }
  for (const button of tabs)
    button.onclick = () => {
      selected = button.dataset.reportType;
      showGrid();
    };
  function showGrid() {
    const other = groups.some(([{ report }]) => type(report) === "other");
    if (!other && selected === "other") selected = "attack";
    for (const button of tabs) {
      const kind = button.dataset.reportType;
      button.hidden = kind === "other" && !other;
      button.classList.toggle("active", kind === selected);
      button.setAttribute("aria-pressed", String(kind === selected));
    }
    list.replaceChildren();
    for (const captures of groups) {
      const { report } = captures[0];
      if (type(report) !== selected) continue;
      const tile = element("button", "");
      tile.className = "map-row";
      const portrait = element("span", "");
      portrait.className = "map-portrait";
      const icon = element("img", "");
      icon.src = "reports/" + selected + ".svg";
      icon.alt = "";
      portrait.append(icon);
      const outcome = report.title || "Battle Details";
      const result = outcome.match(/Won|Lost|Victory|Defeat/i)?.[0];
      if (result) {
        const badge = element("span", result);
        badge.className = /lost|defeat/i.test(result)
          ? "result lost"
          : "result";
        portrait.append(badge);
      }
      const opponent = battleSides(report)[1].name;
      const caption = element("strong", opponent || outcome);
      tile.append(portrait, caption);
      tile.title = outcome;
      if (report.battle_time) tile.append(element("small", report.battle_time));
      if (captures.length > 1)
        tile.append(element("small", captures.length + " recordings"));
      tile.onclick = () => navigate(id(captures[0]));
      list.append(tile);
    }
  }
  function id({ entry, report }) {
    return entry.importId + "." + entry.reports.indexOf(report);
  }
  function show(key) {
    current = key || null;
    $("reports-return-arrow").hidden = !current;
    tab.setAttribute(
      "aria-label",
      current ? "Back to reports" : "Battle Reports",
    );
    library.hidden = !!current;
    detail.hidden = !current;
    if (!current) {
      displayed = null;
      $("report-content").replaceChildren();
      picker.replaceChildren();
      picker.onchange = null;
      return;
    }
    const captures = groups.find((items) =>
      items.some((item) => id(item) === current),
    );
    if (!captures) {
      displayed = null;
      $("report-heading").textContent = "Loading report…";
      $("report-content").replaceChildren();
      $("report-date").textContent = "";
      picker.hidden = true;
      return;
    }
    const { entry, report } = captures.find((item) => id(item) === current);
    selected = type(report);
    showGrid();
    $("report-icon").src = "reports/" + selected + ".svg";
    const title = report.title || "Battle Details";
    $("report-heading").textContent = title;
    $("report-date").textContent = report.battle_time || "";
    picker.hidden = captures.length === 1;
    picker.replaceChildren(
      ...captures.map((item, index) =>
        option(id(item), "Recording " + (index + 1)),
      ),
    );
    picker.value = current;
    picker.onchange = () => navigate(picker.value);
    if (displayed !== report) {
      renderBattle($("report-content"), entry, report, getPlan, openPlayer);
      displayed = report;
    }
  }
  function navigate(key) {
    show(key);
    changed();
    (key ? $("report-heading") : $("report-file")).focus();
  }
  function feedback(text) {
    $("report-feedback").hidden = !text;
    status.textContent = text;
  }
  async function refresh() {
    const token = ++revision;
    try {
      const entries = await history.list();
      if (token !== revision) return;
      saved = entries;
      render();
      if (
        current &&
        !local.some((entry) => current.startsWith(entry.importId + "."))
      ) {
        if (groups.some((group) => group.some((item) => id(item) === current)))
          show(current);
        else {
          navigate(null);
          notice.textContent = "Report unavailable.";
        }
      }
    } catch (error) {
      if (token !== revision) return;
      if (
        current &&
        !groups.some((group) => group.some((item) => id(item) === current))
      )
        navigate(null);
      notice.textContent = "Could not load report history. " + error.message;
    }
  }
  function enter(workspace) {
    history ??= new ReportHistory(workspace);
    $("report-action").textContent = history.editable
      ? "Import report"
      : "Scan recording";
    $("report-drop").title = history.editable
      ? "Import report"
      : "Scan recording · Read-only team";
    refresh();
  }
  function receive(result) {
    const linked = linkPlayers(result, getPlan().keeps);
    const entry = { ...linked, importId: crypto.randomUUID() };
    local.unshift(entry);
    selected = type(entry.reports[0] || {});
    render();
    if (!root.hidden && !current && entry.reports.length <= 1)
      navigate(entry.importId + "." + (entry.reports.length ? 0 : -1));
    if (!history.editable) {
      feedback("Read-only team · Reports available until you leave the team.");
      return;
    }
    pending = { entry, result: linked };
    save();
  }
  async function save() {
    const target = history;
    const { entry, result } = pending;
    retry.hidden = true;
    $("report-file").disabled = true;
    feedback("Saving to Drive…");
    try {
      const { entries, duplicate, matched } = await target.save(
        entry.importId,
        result,
      );
      if (target !== history) return;
      revision++;
      saved = entries;
      local = local.filter((item) => item !== entry);
      pending = null;
      render();
      if (duplicate && current?.startsWith(entry.importId + "."))
        navigate(matched.importId + current.slice(entry.importId.length));
      feedback(duplicate ? "Already in team history" : "");
      $("report-file").disabled = false;
    } catch (error) {
      if (target !== history) return;
      feedback("Not saved. " + error.message);
      retry.hidden = false;
    }
  }
  function reset() {
    revision++;
    history = pending = null;
    selected = "attack";
    saved = [];
    local = [];
    groups = [];
    show(null);
    $("report-heading").textContent = $("report-date").textContent = "";
    notice.textContent = "";
    list.replaceChildren();
    feedback("");
    retry.hidden = true;
  }
  retry.onclick = save;
  $("report-refresh").onclick = refresh;
  return { enter, reset, receive, show, route: () => current };
}
