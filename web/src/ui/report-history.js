import {
  groupBattles,
  linkPlayers,
  ReportHistory,
} from "../services/report-history.js";
import { view } from "./dom.js";

export function downloadJSON(name, json) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([json], { type: "application/json" }),
  );
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function createReportHistory(root, getPlan, openPlayer) {
  const $ = view(root);
  const list = $("report-history-list"),
    status = $("report-sync"),
    retry = $("report-retry");
  let history,
    timer,
    current,
    queue,
    revision = 0;
  function render(entries) {
    const groups = groupBattles(entries);
    list.replaceChildren();
    if (history.invalid.size)
      list.append(
        element(
          "p",
          "Some report files could not be read. Check the team folder in Drive.",
        ),
      );
    else if (!entries.length) list.textContent = "No saved reports yet.";
    const players = getPlan().keeps;
    for (const captures of groups) {
      const { report, entry } = captures[0];
      const panel = element("details", "");
      panel.append(
        element(
          "summary",
          [
            report.title || "Battle Details",
            report.battle_time,
            report.participants.length + " players",
            report.buffs_percent ? "Buffs captured" : "",
            captures.length > 1 ? captures.length + " captures" : "",
            entry.importedBy,
            new Date(entry.importedAt).toLocaleString(),
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      for (const capture of captures) {
        const { entry, report } = capture;
        const row = element("article", "");
        row.append(
          element(
            "small",
            entry.importedBy +
              " · " +
              new Date(entry.importedAt).toLocaleString(),
          ),
        );
        const names = element("div", "");
        for (const p of report.participants) {
          const matches = players.filter((player) =>
            p.playerId != null
              ? player.id === p.playerId
              : p.name && player.name === p.name,
          );
          if (matches.length === 1) {
            const button = element("button", matches[0].name);
            button.onclick = () => openPlayer(matches[0].id);
            names.append(button);
          } else names.append(element("span", p.name || "Unknown player"));
        }
        row.append(names);
        const preview = element("details", "");
        preview.append(element("summary", "View report JSON"));
        preview.ontoggle = () => {
          if (preview.open && !preview.querySelector("pre"))
            preview.append(element("pre", JSON.stringify(report, null, 2)));
        };
        row.append(preview, download(entry));
        panel.append(row);
      }
      list.append(panel);
    }
    for (const entry of entries) {
      if (!entry.reports.length)
        list.append(
          element(
            "p",
            "Battlefield mail · " +
              entry.importedBy +
              " · " +
              new Date(entry.importedAt).toLocaleString(),
          ),
          download(entry),
        );
    }
  }
  function download(entry) {
    const button = element("button", "Download import JSON ↓");
    button.onclick = () =>
      downloadJSON("battle-reports.json", JSON.stringify(entry, null, 2));
    return button;
  }
  async function refresh() {
    const token = ++revision;
    try {
      const entries = await history.list();
      if (token === revision) render(entries);
    } catch (error) {
      if (token === revision)
        list.textContent = "Could not load report history. " + error.message;
    }
  }
  function enter(workspace) {
    if (!history) {
      history = new ReportHistory(workspace);
      queue = Promise.resolve();
    }
    $("report-sharing").textContent = history.editable
      ? "Reports, visible mail entries and name edits save automatically to the team’s Drive folder with your account and import time."
      : "This team is read-only. Download your results to keep them.";
    refresh();
  }
  function flush() {
    clearTimeout(timer);
    if (!current || !history?.editable) return;
    const target = history,
      pending = current;
    const result = linkPlayers(pending.result, getPlan().keeps);
    retry.hidden = true;
    status.textContent = "Saving to Drive…";
    queue = queue.then(async () => {
      if (history !== target) return;
      try {
        const { entries, duplicate } = await target.save(pending.id, result);
        if (history !== target) return;
        revision++;
        render(entries);
        if (current === pending)
          status.textContent = duplicate
            ? "Already in team history"
            : "Saved to team history";
      } catch (error) {
        if (current !== pending) return;
        status.textContent =
          "Not saved. " + error.message + " Download JSON to keep a copy.";
        retry.hidden = false;
      }
    });
  }
  function save(result, edit = false) {
    if (!history?.editable) {
      status.textContent = "Read-only · Download JSON to keep your results.";
      retry.hidden = true;
      return;
    }
    clearTimeout(timer);
    current = {
      id: edit && current ? current.id : crypto.randomUUID(),
      result,
    };
    if (edit) {
      status.textContent = "Saving edits…";
      timer = setTimeout(flush, 600);
    } else flush();
  }
  function reset() {
    revision++;
    clearTimeout(timer);
    current = history = queue = null;
    list.replaceChildren();
    status.textContent = "";
    retry.hidden = true;
  }
  retry.onclick = flush;
  $("report-refresh").onclick = refresh;
  return { enter, reset, save };
}
