function box(s) {
  const eyes =
    s.state === "waiting" ? (hasMascot ? "<i></i>" : "<b>?</b>") : "";
  return `<li class="box ${s.state} ${s.clientId ? "" : "bare"}" ${paint(s.clientId)}>
    <span class="hole" aria-hidden="true">${eyes}</span>
    <p class="state">${STATES[s.state]}<span>${since(s.lastTime)}</span></p>
    <h3>${s.projectId ? esc(projectOf(s.projectId).name) : "Unassigned"}</h3>
    ${s.clientId ? `<p class="client">${esc(clientOf(s.clientId).name)}</p>` : `<label class="assign"><span class="sr">Assign to project</span><select data-assign="${esc(s.id)}"><option value="">Assign to project</option>${projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>`}
    <p class="branch" title="${esc(s.branch)}">${esc(s.branch)}</p>
    <p class="path" title="${esc(s.path)}">${esc(s.path)}</p>
    <p class="facts"><span>${s.ticket ?? "No ticket"}</span><span>${tokens(s.tokens)} tokens</span><span>${cost(s.cost)}</span></p>
  </li>`;
}

function item(e) {
  return `<li class="item ${e.unread ? "unread" : ""}" ${paint(e.clientId)}>
    <span class="hole" aria-hidden="true"></span>
    <div>
      <p class="kind">${e.kind}${e.unread ? ' <span class="sr">(unread)</span>' : ""}<time>${since(e.time)}</time></p>
      <a href="#pr">${esc(e.title)}</a>
      ${e.text ? `<p class="quote">${esc(e.text)}</p>` : ""}
      <p class="tag">${esc(clientOf(e.clientId).name)} / ${esc(projectOf(e.projectId).name)}, ${esc(e.author)}</p>
    </div>
  </li>`;
}

// One pose at a time, most important first. The words on the page always say the same thing.
function renderOwl(live, unread) {
  if (!hasMascot) return;
  let pose = "idle";
  if (live.some((s) => s.state === "running")) pose = "walking";
  if (unread.length)
    pose = unread.every((e) => e.kind === "Approved") ? "happy" : "flying";
  $("owl").className = `owl ${pose}`;
}

function renderDashboard() {
  if (isEmpty) {
    renderOwl([], []);
    $("summary").textContent = "Nobody has moved in yet.";
    $("sessions").innerHTML =
      `<div class="wall first"><div class="box bare idle"><span class="hole"></span><h3>Empty box</h3></div>
      <div><h3>Add your first project</h3><p>Pick a folder. Holk reads the provider and repository from its git remote, and you confirm.</p>
      <a class="button" href="settings.html">Add project</a></div></div>`;
    $("attention").innerHTML =
      '<p class="none">Pull request news aimed at you shows up here after you add a project.</p>';
    return;
  }
  const shown = sessions.filter(visible);
  const live = shown.filter((s) => s.state !== "ended");
  const ended = shown.filter((s) => s.state === "ended");
  const news = events.filter(visible);
  const waiting = live.filter((s) => s.state === "waiting").length;
  const unread = news.filter((e) => e.unread);
  renderOwl(live, unread);
  $("summary").textContent =
    `${waiting ? plural(waiting, "session") : "No sessions"} waiting for you, ${unread.length} unread`;

  const options = [
    ["all", "All clients"],
    ...clients.map((c) => [c.id, c.name]),
    ["none", "Unassigned"],
  ];
  $("filter").innerHTML = options
    .map(
      ([id, name]) =>
        `<button type="button" data-client="${id}" aria-pressed="${id === clientFilter}" ${paint(clientOf(id)?.id)} class="${id}">${esc(name)}</button>`,
    )
    .join("");
  $("sessions").innerHTML =
    (live.length
      ? list("wall", live, box)
      : '<p class="none">No live sessions for this client.</p>') +
    (ended.length
      ? `<details><summary>${plural(ended.length, "ended session")} in the last 24 hours</summary>${list("wall", ended, box)}</details>`
      : "");

  const fresh = news.filter((e) => e.time > lastLooked);
  const older = news.filter((e) => e.time <= lastLooked);
  $("attention").innerHTML = news.length
    ? `${list("items", fresh, item)}<p class="divider">You last looked ${since(lastLooked)} ago</p>${list("items", older, item)}`
    : '<p class="none">Nothing aimed at you from this client.</p>';
}

document.addEventListener("click", (e) => {
  const id = e.target.dataset?.client;
  if (!id) return;
  clientFilter = id;
  renderDashboard();
  document.querySelector(`[data-client="${id}"]`).focus();
});
document.addEventListener("change", (e) => {
  const s = sessions.find((row) => row.id === e.target.dataset?.assign);
  if (!s || !e.target.value) return;
  s.projectId = e.target.value;
  s.clientId = projectOf(s.projectId).clientId;
  renderDashboard();
});

renderDashboard();
renderBar();
