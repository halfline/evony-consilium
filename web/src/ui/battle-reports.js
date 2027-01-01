import { createReportHistory } from "./report-history.js";
import { view } from "./dom.js";

export function createBattleReports({
  root,
  tab,
  getWorkspace,
  getPlan,
  expired,
  openPlayer,
  changed,
}) {
  const $ = view(root);
  const area = $("report-import"),
    input = $("report-file"),
    drop = $("report-drop"),
    run = $("report-run"),
    status = $("report-status"),
    bar = root.querySelector("progress");
  const history = createReportHistory({
    root,
    tab,
    getPlan,
    openPlayer,
    changed,
  });
  let worker, file, key, expiry;
  function stop(message = "") {
    worker?.terminate();
    worker = null;
    input.disabled = false;
    bar.hidden = true;
    area.hidden = !message;
    status.textContent = message;
    run.textContent = "Retry scan";
    if (!message) file = null;
  }
  function reset() {
    clearTimeout(expiry);
    key = null;
    stop();
    history.reset();
  }
  function enter() {
    const workspace = getWorkspace();
    if (!workspace?.healthy() || !workspace.key()) return expired();
    if (key !== workspace.key()) {
      reset();
      key = workspace.key();
      expiry = setTimeout(() => {
        reset();
        if (!root.hidden) expired();
      }, workspace.expiresIn());
    }
    history.enter(workspace);
  }
  function scan(recording) {
    if (!recording || input.disabled) return;
    if (!getWorkspace()?.healthy() || getWorkspace().key() !== key)
      return expired();
    file = recording;
    if (!file.size || file.size > 4 * 1024 ** 3)
      return stop("Choose a nonempty video under 4 GiB.");
    if (!window.VideoDecoder || !window.OffscreenCanvas || !window.WebAssembly)
      return stop("This browser cannot scan recordings. Try Chrome or Edge.");
    area.hidden = bar.hidden = false;
    input.disabled = true;
    bar.removeAttribute("value");
    run.textContent = "Cancel";
    status.textContent = "Preparing scanner…";
    try {
      const task = new Worker(new URL("reports/worker.js", document.baseURI));
      worker = task;
      task.onerror = () => {
        if (worker === task) stop("The scanner stopped unexpectedly.");
      };
      task.onmessage = ({ data: item }) => {
        if (worker !== task) return;
        if (item.status) status.textContent = item.status;
        else if (item.error) stop(item.error);
        else if (item.result) {
          if (
            !item.result.reports.length &&
            !item.result.mailbox_entries.length
          )
            return stop("No battles found.");
          stop();
          history.receive(item.result);
        } else if (item.duration) {
          bar.value = item.seconds / item.duration;
          status.textContent =
            "Scanning · " + Math.floor(bar.value * 100) + "%";
        }
      };
      task.postMessage(file);
    } catch (error) {
      stop(error.message);
    }
  }
  input.onchange = () => {
    scan(input.files[0]);
    input.value = "";
  };
  drop.ondragover = (event) => {
    event.preventDefault();
    drop.classList.add("over");
  };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (event) => {
    event.preventDefault();
    drop.ondragleave();
    scan(event.dataTransfer.files[0]);
  };
  run.onclick = () => (worker ? stop("Cancelled") : scan(file));
  return { enter, reset, route: history.route, show: history.show };
}
