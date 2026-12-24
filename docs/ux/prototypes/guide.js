// Shared by the pages with the large nesting box. Loaded after common.js.
const nestBox = (color, lit, inside = "", cls = "") =>
  `<svg class="box ${lit ? "lit" : ""} ${cls}" ${color ? `style="--paint:${color}"` : ""} viewBox="0 0 28 34" aria-hidden="true"><path class="front" d="M3 11 14 4 25 11V33H3Z"/><circle class="hole" cx="14" cy="21" r="7"/><g>${inside}</g><path class="roof" d="M14 0 28 9V13L14 4 0 13V9Z"/></svg>`;

const paintHouse = (color) =>
  $("house").style.setProperty("--paint", color || "var(--wood)");

function tell([words, pose, buttons], color, count) {
  const changed = $("say").textContent !== words;
  if (changed) $("say").textContent = words;
  $("answers").innerHTML = buttons;
  $("owl").className = `owl ${pose}`;
  $("number").textContent = hasMascot ? "" : count;
  $("guide").classList.toggle("lit", count > 0);
  paintHouse(color);
  if (changed)
    for (const a of $("guide").getAnimations({ subtree: true }))
      if (a instanceof CSSAnimation) {
        a.cancel();
        a.play();
      }
}

document.body.classList.toggle("noowl", !hasMascot);
for (const a of document.querySelectorAll(".top a")) a.search = location.search;
