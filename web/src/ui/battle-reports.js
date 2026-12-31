import { createReportHistory, downloadJSON } from "./report-history.js";
import { view } from "./dom.js";

export function createBattleReports({
  root,
  getWorkspace,
  getPlan,
  expired,
  openPlayer,
}) {
  const $ = view(root),
    video = root.querySelector("video"),
    run = $("report-run"),
    statusBox = $("report-status"),
    bar = root.querySelector("progress"),
    drop = $("report-drop");
  const history = createReportHistory(root, getPlan, openPlayer);
  let file, controller, json;
  const profiles = new Set();
  const plates = new Map();
  let nameKey, expiry;
  function active() {
    const workspace = getWorkspace();
    return (
      workspace?.healthy() &&
      !!workspace.key() &&
      nameKey === "consilium:reports:names:" + workspace.key()
    );
  }
  function reset() {
    history.reset();
    clearTimeout(expiry);
    stop();
    clearResults();
    file = null;
    nameKey = null;
    video.pause();
    if (video.src) URL.revokeObjectURL(video.src);
    video.removeAttribute("src");
    video.hidden = true;
    $("report-file").value = "";
    $("report-fileName").innerHTML =
      "Drop a recording or <em>browse files</em>";
    $("report-meta").textContent = "MP4, MOV, WebM or MKV · Up to 4 GiB";
    $("report-output").hidden = true;
    $("report-roster").replaceChildren();
    run.disabled = true;
    statusBox.textContent = "";
  }
  function enter() {
    const workspace = getWorkspace();
    if (!workspace?.healthy() || !workspace.key()) {
      expired();
      return;
    }
    if (!active()) {
      reset();
      nameKey = "consilium:reports:names:" + workspace.key();
      expiry = setTimeout(() => {
        reset();
        if (!root.hidden) expired();
      }, workspace.expiresIn());
    }
    history.enter(workspace);
    for (const update of profiles) update();
    $("report-roster").replaceChildren(
      ...getPlan().keeps.map((p) => new Option(p.name, p.name)),
    );
  }

  function savedNames() {
    try {
      const entries = JSON.parse(localStorage.getItem(nameKey) || "[]");
      return entries.filter(
        (e) =>
          typeof e?.name === "string" &&
          typeof e.fingerprint === "string" &&
          /^[A-Za-z0-9+/]+$/.test(e.fingerprint) &&
          e.fingerprint.length % 32 === 0,
      );
    } catch {
      return [];
    }
  }
  function similarity(a, b) {
    const left = atob(a),
      right = atob(b);
    const w = left.length / 24,
      v = right.length / 24;
    if (!w || !v || Math.abs(w - v) > 1) return 0;
    let best = 0;
    for (const offset of [0, -0.5, 0.5]) {
      let dot = 0,
        aa = 0,
        bb = 0,
        valid = true;
      for (let start = 0; start < w; start += 12) {
        let cross = 0,
          x2 = 0,
          y2 = 0;
        for (let x = start; x < Math.min(w, start + 12); x++) {
          const position = Math.max(
            0,
            Math.min(v - 1, ((x + 0.5) * v) / w - 0.5 + offset),
          );
          const col = Math.floor(position),
            fraction = position - col;
          for (let y = 0; y < 24; y++) {
            const m = left.charCodeAt(y * w + x),
              n =
                right.charCodeAt(y * v + col) * (1 - fraction) +
                right.charCodeAt(y * v + Math.min(v - 1, col + 1)) * fraction;
            cross += m * n;
            x2 += m * m;
            y2 += n * n;
          }
        }
        // Check each strip as well as the whole plate. A single digit can distinguish two players.
        if (x2 + y2 > 500000 && cross < 0.84 * Math.sqrt(x2 * y2)) {
          valid = false;
          break;
        }
        dot += cross;
        aa += x2;
        bb += y2;
      }
      if (valid) best = Math.max(best, dot / Math.sqrt(aa * bb));
    }
    return best;
  }
  function recall(plate) {
    const ranked = savedNames()
      .map((entry) => ({
        entry,
        score: similarity(plate.fingerprint, entry.fingerprint),
      }))
      .filter((m) => m.score > 0.92)
      .sort((a, b) => b.score - a.score);
    const top = ranked[0];
    if (
      !top ||
      top.score < 0.96 ||
      ranked.some(
        (m) => m.entry.name !== top.entry.name && top.score - m.score < 0.035,
      )
    )
      return null;
    return top.entry;
  }
  function nameControls(parent, plate, input) {
    const box = document.createElement("div"),
      img = document.createElement("img");
    const remember = document.createElement("button"),
      forget = document.createElement("button"),
      note = document.createElement("small");
    box.className = "plate";
    img.alt = "Player name reconstructed from " + plate.frames + " frame(s)";
    img.src = "data:image/png;base64," + plate.image;
    let saved = recall(plate);
    const original = input.value;
    function update(value) {
      input.value = value;
      input.dispatchEvent(new Event("input"));
    }
    function display() {
      remember.disabled = !input.value.trim() || input.value === saved?.name;
      forget.hidden = !saved;
      note.textContent = saved
        ? "Saved here · scan read " + (original || "unknown")
        : "";
    }
    remember.textContent = "Remember name";
    forget.textContent = "Forget";
    function store(value) {
      const entries = savedNames().filter(
        (e) =>
          e.fingerprint !== saved?.fingerprint &&
          e.fingerprint !== plate.fingerprint,
      );
      const next = value
        ? { name: value, fingerprint: plate.fingerprint, image: plate.image }
        : null;
      if (next) entries.push(next);
      try {
        localStorage.setItem(nameKey, JSON.stringify(entries));
      } catch {
        note.textContent =
          "Could not save in this browser. Check site storage.";
        return;
      }
      saved = next;
      update(value || original);
      display();
    }
    remember.onclick = () => store(input.value.trim());
    forget.onclick = () => store("");
    input.addEventListener("input", display);
    if (saved) update(saved.name);
    display();
    box.append(img, remember, forget, note);
    parent.append(box);
  }

  const stitches = new Map();
  function clearResults() {
    for (const links of stitches.values())
      for (const url of links) URL.revokeObjectURL(url);
    stitches.clear();
    json = null;
    $("report-json").textContent = "";
    profiles.clear();
    plates.clear();
    $("report-list").replaceChildren();
  }
  function addStitch(item) {
    const bytes = Uint8Array.from(atob(item.stitch), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
    const links = stitches.get(item.player_seconds) || [];
    links.push(url);
    stitches.set(item.player_seconds, links);
  }
  function showStitches(a, p) {
    const links = stitches.get(p.seconds);
    if (!links) return;
    const panel = document.createElement("details"),
      label = document.createElement("summary");
    label.textContent =
      links.length === 1
        ? "View stitched list"
        : "View stitched list · " + links.length + " sections";
    panel.append(label);
    const body = document.createElement("div");
    body.className = "scroll";
    links.forEach((url, i) => {
      const link = document.createElement("a"),
        img = document.createElement("img");
      link.href = url;
      link.download = "march-" + p.seconds + "-" + (i + 1) + ".jpg";
      link.textContent =
        links.length === 1 ? "Download image" : "Download section " + (i + 1);
      img.alt = "Troop list at " + p.seconds + " seconds, section " + (i + 1);
      img.loading = "lazy";
      img.src = url;
      body.append(link, img);
    });
    panel.append(body);
    a.append(panel);
  }
  function choose(f) {
    if (!f || controller || !active()) return;
    clearResults();
    file = f;
    $("report-output").hidden = true;
    if (video.src) URL.revokeObjectURL(video.src);
    video.src = URL.createObjectURL(f);
    video.hidden = true;
    video.onloadedmetadata = () => (video.hidden = false);
    $("report-fileName").textContent = f.name;
    $("report-meta").textContent =
      (f.size / 1048576).toFixed(1) + " MiB · Click to replace";
    run.disabled = !f.size || f.size > 4 * 1024 ** 3;
    statusBox.textContent = run.disabled
      ? "Choose a nonempty video under 4 GiB."
      : "";
  }
  $("report-file").onchange = (e) => choose(e.target.files[0]);
  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add("over");
  };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.ondragleave();
    choose(e.dataTransfer.files[0]);
  };
  function render(result) {
    const entries = result.mailbox_entries || [];
    if (!result.reports.length && !entries.length) {
      statusBox.textContent =
        "No battles found. Check that the English Evony text is visible and readable.";
      return;
    }
    let ready = false;
    function refresh() {
      if (ready) history.save(result, true);
      json = JSON.stringify({ source: file.name, ...result }, null, 2);
      $("report-json").textContent = json;
    }
    refresh();
    $("report-list").replaceChildren();
    for (const r of result.reports) {
      const a = document.createElement("article");
      a.textContent = [
        r.title || "Battle Details",
        r.battle_time,
        r.participants.length + " players",
        r.buffs_percent ? "Buffs captured" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      a.append(document.createElement("br"));
      for (const p of r.participants) {
        const b = document.createElement("button");
        const input = document.createElement("input");
        input.value = p.name || "";
        input.placeholder = "Unknown player";
        input.setAttribute("list", "report-roster");
        const profile = document.createElement("button");
        profile.textContent = "View player";
        const matches = () =>
          getPlan().keeps.filter((k) => k.name === input.value);
        function showProfile() {
          profile.hidden = matches().length !== 1;
        }
        profile.onclick = () => {
          const found = matches();
          if (found.length === 1) openPlayer(found[0].id);
          else showProfile();
        };
        profiles.add(showProfile);
        input.addEventListener("input", showProfile);
        showProfile();
        input.setAttribute(
          "aria-label",
          "Player name at " + p.seconds + " seconds",
        );
        const summary = Object.entries(r.summary || {}).find(
          ([column, entry]) => {
            const name = entry.name?.split("]").pop().trim();
            return r.sides?.[column] === p.side && name && name === p.name;
          },
        )?.[1];
        const prefix =
          summary?.name.slice(0, summary.name.lastIndexOf("]") + 1) || "";
        input.oninput = () => {
          p.name = input.value || null;
          if (summary) summary.name = p.name ? prefix + p.name : null;
          refresh();
        };
        b.textContent =
          "▶ " +
          p.seconds +
          "s · " +
          p.side +
          " · " +
          p.troops.length +
          " rows";
        b.onclick = () => {
          if (video.readyState) {
            video.currentTime = p.seconds;
            video.scrollIntoView({ block: "center" });
          }
        };
        a.append(input, profile, b, document.createElement("br"));
        if (plates.has(p.seconds))
          nameControls(a, plates.get(p.seconds), input);
        showStitches(a, p);
        if (p.subordinate_cities?.length) {
          const cities = document.createElement("details"),
            heading = document.createElement("summary");
          heading.textContent =
            p.subordinate_cities.length +
            " subordinate cities · " +
            p.subordinate_cities.reduce((n, c) => n + c.troops.length, 0) +
            " rows";
          cities.append(heading);
          for (const city of p.subordinate_cities) {
            const field = document.createElement("input"),
              jump = document.createElement("button");
            field.placeholder = "Unknown city";
            field.value = city.name || "";
            field.setAttribute(
              "aria-label",
              "City name at " + city.seconds + " seconds",
            );
            field.oninput = () => {
              city.name = field.value || null;
              refresh();
            };
            jump.textContent =
              "▶ " + city.seconds + "s · " + city.troops.length + " rows";
            jump.onclick = () => {
              if (video.readyState) {
                video.currentTime = city.seconds;
                video.scrollIntoView({ block: "center" });
              }
            };
            cities.append(field, jump, document.createElement("br"));
          }
          a.append(cities);
        }
      }
      $("report-list").append(a);
    }
    if (entries.length) {
      const details = document.createElement("details"),
        summary = document.createElement("summary");
      summary.textContent =
        "Battlefield mail · " + entries.length + " visible entries";
      details.append(summary);
      details.open = !result.reports.length;
      for (const e of entries) {
        const line = document.createElement("div");
        line.textContent = [e.date, e.title, e.opponent]
          .filter(Boolean)
          .join(" · ");
        details.append(line);
      }
      $("report-list").append(details);
    }
    ready = true;
    history.save(result);
    $("report-output").hidden = false;
    statusBox.textContent =
      "Finished · " +
      result.reports.length +
      (result.reports.length === 1 ? " report · " : " reports · ") +
      entries.length +
      " mailbox entries";
  }
  run.onclick = () => {
    if (!active()) {
      expired();
      return;
    }
    if (controller) {
      stop("Cancelled");
      return;
    }
    if (
      !window.VideoDecoder ||
      !window.OffscreenCanvas ||
      !window.WebAssembly
    ) {
      statusBox.textContent =
        "This browser lacks video decoding or WebAssembly support. Try a current desktop browser on HTTPS or localhost.";
      return;
    }
    clearResults();
    bar.hidden = false;
    $("report-output").hidden = true;
    $("report-file").disabled = true;
    bar.removeAttribute("value");
    run.textContent = "Cancel";
    statusBox.textContent = "Preparing scanner…";
    try {
      const worker = new Worker(new URL("reports/worker.js", document.baseURI));
      controller = worker;
      worker.onerror = () => {
        if (controller === worker)
          stop(
            "The scanner stopped unexpectedly. Reload the page and try again.",
          );
      };
      worker.onmessage = ({ data: item }) => {
        if (controller !== worker) return;
        if (item.nameplate) {
          plates.set(item.player_seconds, item.nameplate);
          return;
        }
        if (item.stitch) {
          addStitch(item);
          return;
        }
        if (item.status) {
          statusBox.textContent = item.status;
          return;
        }
        if (item.error) {
          stop(item.error);
          return;
        }
        if (item.result) {
          stop();
          render(item.result);
          return;
        }
        statusBox.textContent =
          "Scanned " +
          item.seconds.toFixed(1) +
          "s of " +
          Math.ceil(item.duration) +
          "s · " +
          item.reports +
          (item.reports === 1 ? " report" : " reports");
        bar.value = item.seconds / item.duration;
      };
      worker.postMessage(file);
    } catch (e) {
      stop(e.message);
    }
  };
  function stop(message) {
    controller?.terminate();
    controller = null;
    bar.hidden = true;
    run.textContent = "Extract JSON →";
    $("report-file").disabled = false;
    if (message) {
      clearResults();
      statusBox.textContent = message;
    }
  }
  $("report-save").onclick = () => {
    downloadJSON(file.name.replace(/\.[^.]+$/, "") + ".json", json);
  };

  return { enter, reset, leave: () => video.pause() };
}
