const format = "evony-consilium-battle-reports";

function content(value) {
  return JSON.stringify(value, (key, item) =>
    key === "seconds" || key === "playerId" ? undefined : item,
  );
}

async function scanFingerprint(result) {
  const bytes = new TextEncoder().encode(
    content([result.reports, result.mailbox_entries]),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export function groupBattles(imports) {
  const groups = new Map();
  for (const entry of imports) {
    for (const report of entry.reports) {
      const key =
        report.battle_time && report.title
          ? JSON.stringify([
              report.battle_time,
              report.title.trim().toLowerCase(),
            ])
          : content(report);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ entry, report });
    }
  }
  return [...groups.values()];
}

export function linkPlayers(result, players) {
  const copy = structuredClone(result);
  for (const report of copy.reports) {
    for (const participant of report.participants) {
      const matches = players.filter(
        (player) => player.name && player.name === participant.name,
      );
      if (matches.length === 1) participant.playerId = matches[0].id;
    }
  }
  return copy;
}

export class ReportHistory {
  constructor(workspace) {
    this.workspace = workspace;
    this.key = workspace.key();
    this.team = workspace.sync.file.id;
    this.folder = workspace.project.folder;
    this.drive = workspace.drive;
    this.cache = new Map();
    this.uploads = new Map();
    this.invalid = new Set();
  }
  get editable() {
    return (
      this.workspace.key() === this.key &&
      !!this.workspace.sync.file?.capabilities?.canEdit
    );
  }
  check() {
    if (this.workspace.key() !== this.key || !this.workspace.healthy())
      throw new Error("Reopen the team to access its reports.");
    if (this.workspace.sync.file.parents?.[0] !== this.folder.id)
      throw new Error(
        "Open the team through its Drive folder to access reports.",
      );
  }
  async list() {
    this.check();
    const files = await this.drive.children(this.folder);
    const entries = [];
    this.invalid.clear();
    for (const file of files) {
      if (file.appProperties?.reportTeam !== this.team) continue;
      this.check();
      let saved = this.cache.get(file.id);
      if (!saved || saved.file.version !== file.version) {
        try {
          saved = await this.drive.loadJSON(file, (data) => {
            if (
              data?.format !== format ||
              data.team !== this.team ||
              typeof data.importedBy !== "string" ||
              typeof data.importedAt !== "string" ||
              !Number.isFinite(Date.parse(data.importedAt)) ||
              !Array.isArray(data.mailbox_entries) ||
              !Array.isArray(data.reports) ||
              !data.reports.every(
                (r) =>
                  Array.isArray(r?.participants) &&
                  r.participants.every((p) => p && typeof p === "object") &&
                  (r.title == null || typeof r.title === "string"),
              )
            )
              throw new SyntaxError("Invalid report file in the team folder.");
            return data;
          });
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          this.invalid.add(file.id);
          continue;
        }
        this.invalid.delete(file.id);
        this.cache.set(file.id, saved);
      }
      entries.push(saved.data);
    }
    return entries.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
  }
  async save(importId, result) {
    this.check();
    if (!this.editable) throw new Error("This team is read-only.");
    const fingerprint = await scanFingerprint(result);
    const entries = await this.list();
    this.check();
    if (!this.editable) throw new Error("This team is read-only.");
    const previous = this.uploads.get(importId);
    const existing =
      previous?.data || entries.find((e) => e.importId === importId);

    const duplicate = entries.find(
      (e) =>
        e.originalFingerprint === fingerprint || e.fingerprint === fingerprint,
    );
    if (!existing && duplicate)
      return { entries, duplicate: true, matched: duplicate };
    const data = existing
      ? { ...existing, ...result, fingerprint }
      : {
          ...result,
          format,
          originalFingerprint: fingerprint,
          fingerprint,
          team: this.team,
          importId,
          importedAt: new Date().toISOString(),
          importedBy:
            this.workspace.account.email || this.workspace.account.sub,
        };
    let file;
    if (existing) {
      const saved =
        previous ||
        [...this.cache.values()].find((item) => item.data === existing);
      file = await this.drive.conditionalSave(
        saved.file,
        data,
        saved.file.name,
        "application/json",
      );
    } else {
      file = await this.drive.createJSON(
        "Battle reports " + data.importedAt + ".json",
        data,
        this.folder,
        { appProperties: { reportTeam: this.team } },
      );
    }
    this.uploads.set(importId, { file, data });
    this.cache.set(file.id, { file, data });
    return {
      entries: [data, ...entries.filter((e) => e.importId !== importId)],
    };
  }
}
