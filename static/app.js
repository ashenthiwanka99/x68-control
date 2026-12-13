/* X68 Control: UI logic. Distances from the keyboard are in 0.01 mm; TRAVEL is the full stroke. */
const TRAVEL = 350;
// label, KeyboardEvent.code, HID usage, matrix index, row, x, width (in key units)
const KEYS = [];
(function layout() {
  const rows = [
    [["Esc","Escape",41,1],["1","Digit1",30,7],["2","Digit2",31,13],["3","Digit3",32,19],["4","Digit4",33,25],["5","Digit5",34,31],["6","Digit6",35,37],["7","Digit7",36,43],["8","Digit8",37,49],["9","Digit9",38,55],["0","Digit0",39,61],["-","Minus",45,67],["=","Equal",46,73],["Backspace","Backspace",42,79,2],["Del","Delete",76,85]],
    [["Tab","Tab",43,2,1.5],["Q","KeyQ",20,8],["W","KeyW",26,14],["E","KeyE",8,20],["R","KeyR",21,26],["T","KeyT",23,32],["Y","KeyY",28,38],["U","KeyU",24,44],["I","KeyI",12,50],["O","KeyO",18,56],["P","KeyP",19,62],["[","BracketLeft",47,68],["]","BracketRight",48,74],["\\","Backslash",49,80,1.5],["PgUp","PageUp",75,86]],
    [["Caps","CapsLock",57,3,1.75],["A","KeyA",4,9],["S","KeyS",22,15],["D","KeyD",7,21],["F","KeyF",9,27],["G","KeyG",10,33],["H","KeyH",11,39],["J","KeyJ",13,45],["K","KeyK",14,51],["L","KeyL",15,57],[";","Semicolon",51,63],["'","Quote",52,69],["Enter","Enter",40,81,2.25],["PgDn","PageDown",78,87]],
    [["Shift","ShiftLeft",225,4,2.25],["Z","KeyZ",29,16],["X","KeyX",27,22],["C","KeyC",6,28],["V","KeyV",25,34],["B","KeyB",5,40],["N","KeyN",17,46],["M","KeyM",16,52],[",","Comma",54,58],[".","Period",55,64],["/","Slash",56,70],["Shift","ShiftRight",229,76,1.75],["Up","ArrowUp",82,82]],
    [["Ctrl","ControlLeft",224,5,1.25],["Win","MetaLeft",227,17,1.25],["Alt","AltLeft",226,23,1.25],["Space","Space",44,41,6.25],["Fn","",0,59],["Ctrl","ControlRight",228,65],null,["Left","ArrowLeft",80,77],["Down","ArrowDown",81,83],["Right","ArrowRight",79,89]],
  ];
  rows.forEach((r, row) => { let x = 0; r.forEach(k => { if (!k) { x += 1; return; } const w = k[4] || 1; KEYS.push({ label: k[0], code: k[1], hid: k[2], idx: k[3], row, x, w }); x += w; }); });
})();
const BY_IDX = Object.fromEntries(KEYS.map(k => [k.idx, k]));
const BY_CODE = Object.fromEntries(KEYS.filter(k => k.code).map(k => [k.code, k]));
const BY_HID = Object.fromEntries(KEYS.filter(k => k.hid).map(k => [k.hid, k]));
const name = k => ({ 225: "Left Shift", 229: "Right Shift", 224: "Left Ctrl", 228: "Right Ctrl" })[k.hid] || k.label;

const $ = (s, el = document) => el.querySelector(s);
const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const mm = (v, d = 2) => (v / 100).toFixed(d);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

let S = null;                       // keyboard state from the bridge
let screen = "rapid";
let gtab = "games", clip = null;
const sel = new Set();              // selected matrix indices (Rapid Trigger)
let draft = null;                   // unsaved panel values
let live = new Array(126).fill(0);
const T = { seen: new Set(), sensor: {}, press: {}, dbl: {}, up: {}, evt: {}, order: [], rest: {}, was: {}, quiet: {} };
// Wobble readings are kept in the browser, so a refresh does not forget which keys wobble.
const REST_KEY = "x68-rest", REST_DAYS = 7;
try { const r = JSON.parse(localStorage.getItem(REST_KEY) || "null"); if (r && Date.now() - r.t < REST_DAYS * 864e5) T.rest = r.v; } catch { }
let restT = 0;
function keepRest(clear) {
  try { clear ? localStorage.removeItem(REST_KEY) : localStorage.setItem(REST_KEY, JSON.stringify({ t: restT || (restT = Date.now()), v: T.rest })); } catch { }
}
try { restT = JSON.parse(localStorage.getItem(REST_KEY) || "{}").t || 0; } catch { }
const CHATTER = 30;                 // ms: a new press this soon after the same key's release is not a finger   // key test counters
// Limits the bridge enforces: Rapid Trigger sensitivity and press point, and the press-release gap (0.01 mm)
const LIM = () => (S && S.limits) || { rtSens: 105, rtPress: 150, gap: 110 };
const CHECK_SECONDS = 40, CHECK_LINE = "the quick brown fox jumps over the lazy dog";
let check = null, checkNext = false;  // the typing check on the Key test screen
let slot = 0, macroDraft = null, recording = null;
const FNKEY = 59;

function toast(msg, err) { const t = $("#toast"); t.textContent = msg; t.className = "toast show" + (err ? " err" : ""); clearTimeout(toast.t); toast.t = setTimeout(() => t.className = "toast", 2600); }
async function api(path, body) {
  const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  return r.json();
}
async function load() {
  let d; try { d = await api("/api/state"); } catch { d = { connected: false }; }
  const was = !!S; S = d.connected ? d : null;
  const c = $("#conn"); c.className = "conn " + (S ? "on" : "off");
  $("span", c).textContent = S ? "Connected" : "Keyboard not connected";
  $("#device").innerHTML = S ? `<dt>Keyboard</dt><dd>${S.device}</dd><dt>Firmware</dt><dd>${S.firmware}</dd><dt>Profile</dt><dd>${S.profile + 1}</dd>` : `<dt>Keyboard</dt><dd>Not found</dd>`;
  if (was !== !!S || S) render();
}
function took(d, ok) { if (d.error) return toast(d.error, true); if (d.connected) { S = d; toast(d.savedTo ? `${ok} · kept in ${d.savedTo}` : ok); render(); } }

/* ---------- shared keyboard drawing ---------- */
function board(inner, pressed) {
  const b = h(`<div class="board-scroll"><div class="board"></div></div>`), bd = b.firstElementChild;
  for (const k of KEYS) {
    const el = h(`<div class="key" style="left:${k.x / 16 * 100}%;top:${k.row * 20}%;width:${k.w / 16 * 100}%;height:20%"><button type="button" data-idx="${k.idx}" aria-label="${esc(name(k))}" ${pressed ? `aria-pressed="${pressed(k)}"` : ""}>${inner(k)}</button></div>`);
    bd.append(el);
  }
  return b;
}

/* ---------- Rapid Trigger ---------- */
const rtOn = i => (S.mode[i] & 0x80) !== 0;
const badKeys = () => KEYS.filter(k => S.release[k.idx] >= S.actuation[k.idx] || S.release[k.idx] < Math.min(30, S.actuation[k.idx] / 2));
function startDraft() {
  const i = [...sel][0];
  const L = LIM();                                 // Rapid Trigger values below the limits are never used: show the limit
  draft = sel.size ? { actuation: S.actuation[i], rt: rtOn(i), rtPress: Math.max(S.rtPress[i], L.rtSens), rtLift: Math.max(S.rtLift[i], L.rtSens), dead: S.dead[i], dirty: false } : null;
}
// Problems the app can see on a key. Each has a plain description and an automatic fix.
function issues(k) {
  const i = k.idx, out = [], rest = T.rest[i] || 0;
  if (S.release[i] >= S.actuation[i]) out.push({ id: "release", text: "Releases deeper than it presses, so it types double letters." });
  else if (S.release[i] < Math.min(30, S.actuation[i] / 2)) out.push({ id: "release", text: `Release point is only ${mm(S.release[i])} mm from the top, so the key can stay held and repeat by itself.` });
  if (T.dbl[i]) out.push({ id: "double", text: `Typed twice on one press ${T.dbl[i]} time${T.dbl[i] > 1 ? "s" : ""} in the key test.` });
  if (rest && rest + 20 >= S.actuation[i]) out.push({ id: "near", text: `Resting wobble of ${mm(rest)} mm reaches almost to the press point at ${mm(S.actuation[i])} mm, so it can type by itself.` });
  if (rtOn(i) && rest && Math.min(S.rtPress[i], S.rtLift[i]) <= rest) out.push({ id: "wobble", text: `Rapid Trigger sensitivity of ${mm(Math.min(S.rtPress[i], S.rtLift[i]))} mm is inside this key's resting wobble of ${mm(rest)} mm, so it can fire by itself.` });
  return out;
}
const problemKeys = () => KEYS.filter(k => issues(k).length);
async function fixKeys(ks, btn) {
  if (!ks.length) return;
  if (btn) { btn.disabled = true; btn.textContent = "Writing"; }
  const perKey = {};
  for (const k of ks) {
    const i = k.idx, rest = T.rest[i] || 0, p = perKey[i] = {};
    let act = S.actuation[i];
    for (const x of issues(k)) {
      if (x.id === "double") { act = doubleFix(i, act, p); delete T.dbl[i]; }   // one step safer
      if (x.id === "near" && act <= rest + 20) { act = Math.min(320, Math.ceil((rest + 50) / 10) * 10); p.actuation = act; }
      if (x.id === "wobble") { const v = Math.min(150, Math.ceil((rest + 6) / 5) * 5); p.rtPress = Math.max(p.rtPress || S.rtPress[i], v); p.rtLift = Math.max(p.rtLift || S.rtLift[i], v); }
    }
    p.release = autoRelease(act);
  }
  const r = await api("/api/keys", { indices: ks.map(k => k.idx), perKey });
  took(r, `Fixed ${ks.length} key${ks.length > 1 ? "s" : ""}`);
  startDraft(); panel();
  return r;
}
// One step safer for a key that typed twice. Rapid Trigger gets coarser (0.2 mm a step) and goes off once it is
// as coarse as it gets; a normal key gets a deeper press point, which leaves room for a wider press-release gap.
function doubleFix(i, act, p) {
  const L = LIM();
  if (rtOn(i)) {
    const s = Math.min(S.rtPress[i], S.rtLift[i]);
    if (s < 150) { p.rtPress = p.rtLift = Math.min(150, Math.max(L.rtSens, s + 20)); act = Math.max(act, L.rtPress); }
    else { p.rt = false; act = Math.max(act, 200); }
  } else act = act < 200 ? 200 : Math.min(300, act + 20);
  p.actuation = act;
  return act;
}
function fixText(i) {
  const p = {}, act = doubleFix(i, S.actuation[i], p);
  if (p.rt === false) return `Rapid Trigger off, press ${mm(act, 1)} mm`;
  if (p.rtPress) return `Rapid Trigger ${mm(p.rtPress)} mm, press ${mm(act, 1)} mm`;
  return `Press ${mm(act, 1)} mm, wider gap`;
}
const setting = i => rtOn(i) ? `Rapid Trigger ${mm(Math.min(S.rtPress[i], S.rtLift[i]))} mm, press ${mm(S.actuation[i], 1)} mm` : `Press ${mm(S.actuation[i], 1)} mm, release ${mm(S.release[i])} mm`;
// The dot on problem keys, their hover text, and the Fix button at the top (Gaming and Key test)
function markIssues() {
  if (!S || (screen !== "rapid" && screen !== "test")) return;
  document.querySelectorAll(".board button[data-idx]").forEach(b => {
    const k = BY_IDX[+b.dataset.idx], is = k ? issues(k) : [];
    b.classList.toggle("issue", is.length > 0);
    if (is.length) b.dataset.tip = is.map(x => x.text).join("\n") + "\n" + (screen === "rapid" ? "Select the key for a fix button." : "Use the Fix button at the top."); else delete b.dataset.tip;
  });
  const n = problemKeys().length; let fb = $("#fixall");
  if (!n) { if (fb) fb.remove(); return; }
  if (!fb) { fb = h(`<button class="btn primary" id="fixall"></button>`); $("#actions").prepend(fb); fb.onclick = () => fixKeys(problemKeys(), fb); }
  if (!fb.disabled) fb.textContent = `Fix ${n} problem key${n > 1 ? "s" : ""}`;
}
// A proper confirmation box. Resolves true only when the action button is clicked.
function ask(title, text, ok = "Delete", danger = true) {
  return new Promise(res => {
    const d = h(`<dialog class="ask"><h2>${esc(title)}</h2><p class="sub">${esc(text)}</p><div class="panel-foot foot-end"><button class="btn" value="no">Cancel</button><button class="btn ${danger ? "danger" : "primary"}" value="yes">${esc(ok)}</button></div></dialog>`);
    document.body.append(d);
    const done = yes => { if (d.isConnected) { d.close(); d.remove(); res(yes); } };   // answer at once: the close event can arrive late
    d.querySelectorAll("button").forEach(x => x.onclick = () => done(x.value === "yes"));
    d.onclick = e => { if (e.target === d) done(false); };
    d.oncancel = e => { e.preventDefault(); done(false); };
    d.showModal();
  });
}
function dialog(inner, wire) {
  return new Promise(res => {
    const d = h(`<dialog class="ask">${inner}</dialog>`);
    document.body.append(d);
    const done = v => { if (d.isConnected) { d.close(); d.remove(); res(v); } };
    d.onclick = e => { if (e.target === d) done(null); };
    d.oncancel = e => { e.preventDefault(); done(null); };
    wire(d, done); d.showModal();
  });
}
function askText(title, text, ok, placeholder, info) {
  return dialog(`<h2>${esc(title)}</h2><p class="sub">${esc(text)}</p><textarea id="ask-in" rows="3" maxlength="200" placeholder="${esc(placeholder)}" aria-label="${esc(title)}"></textarea><p class="faint" id="ask-n">${esc(info(""))}</p><div class="panel-foot foot-end"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>${esc(ok)}</button></div>`, (d, done) => {
    const i = d.querySelector("#ask-in");
    d.querySelector("[data-x]").onclick = () => done(null);
    d.querySelector("[data-ok]").onclick = () => done(i.value);
    i.oninput = () => { d.querySelector("#ask-n").textContent = info(i.value); };
    i.onkeydown = e => e.stopPropagation(); i.onkeyup = e => e.stopPropagation();
  });
}
function askList(title, text, rows, btn) {
  return dialog(`<h2>${esc(title)}</h2><p class="sub">${esc(text)}</p><div class="setrows games asklist">${rows.map((r, n) => `<div class="setrow"><div><span class="name">${esc(r.label)}</span><p class="faint">${esc(r.sub)}</p></div><button class="btn small" data-n="${n}">${esc(btn)}</button></div>`).join("")}</div><div class="panel-foot foot-end"><button class="btn" data-x>Close</button></div>`, (d, done) => {
    d.querySelector("[data-x]").onclick = () => done(null);
    d.querySelectorAll("[data-n]").forEach(b => b.onclick = () => done(+b.dataset.n));
  });
}
// Text to key presses (US layout). Shift is held across a run of capitals or symbols.
const TXT = (() => {
  const m = {};
  "abcdefghijklmnopqrstuvwxyz".split("").forEach((c, i) => { m[c] = [4 + i, 0]; m[c.toUpperCase()] = [4 + i, 1]; });
  "1234567890".split("").forEach((c, i) => { m[c] = [30 + i, 0]; });
  "!@#$%^&*()".split("").forEach((c, i) => { m[c] = [30 + i, 1]; });
  [[" ", 44], ["\n", 40], ["\t", 43], ["-", 45], ["=", 46], ["[", 47], ["]", 48], ["\\", 49], [";", 51], ["'", 52], ["`", 53], [",", 54], [".", 55], ["/", 56]].forEach(([c, k]) => { m[c] = [k, 0]; });
  [["_", 45], ["+", 46], ["{", 47], ["}", 48], ["|", 49], [":", 51], ['"', 52], ["~", 53], ["<", 54], [">", 55], ["?", 56]].forEach(([c, k]) => { m[c] = [k, 1]; });
  return m;
})();
function textEvents(t) {
  const ev = [], bad = []; let shift = false;
  for (const c of t.replace(/\r/g, "")) {
    const x = TXT[c]; if (!x) { bad.push(c); continue; }
    if (!!x[1] !== shift) { shift = !!x[1]; ev.push({ hid: 225, down: shift, delay: 10 }); }
    ev.push({ hid: x[0], down: true, delay: 10 }, { hid: x[0], down: false, delay: 10 });
  }
  if (shift) ev.push({ hid: 225, down: false, delay: 10 });
  return { ev, bad: [...new Set(bad)] };
}
const autoRelease = a => Math.max(5, a - Math.min(50, Math.round(a / 2)));
function rapid(main) {
  const bad = badKeys(), rtN = KEYS.filter(k => rtOn(k.idx)).length;
  const acts = [...new Set(KEYS.map(k => S.actuation[k.idx]))];
  $("#finding").innerHTML = bad.length ? `<b>${bad.length} keys have a bad release point</b> and will repeat letters` :
    (S.auto.enabled && S.auto.active ? `${esc(S.auto.active)} is in front` : "Set the keyboard up per game, and let it switch by itself");

  const cols = h(`<div class="cols"><section class="card"><div class="card-head"><h2>Keys</h2><div class="chips">
    <button class="btn small" data-pick="all">All keys</button><button class="btn small" data-pick="wasd">W A S D</button><button class="btn small" data-pick="letters">Letters</button><button class="btn small" data-pick="none">Clear</button></div></div></section><aside class="card" id="panel"></aside></div>`);
  const card = cols.firstElementChild;
  const b = board(k => {
    const a = S.actuation[k.idx], top = a / TRAVEL * 100, rt = rtOn(k.idx);
    return `${rt ? `<span class="zone" style="top:0;bottom:0"></span>` : ""}<span class="depth" style="height:calc(${top}% - 10px)"></span><span class="lab">${esc(k.label)}</span><span class="val">${rt ? "<i>RT </i>" + mm(S.rtPress[k.idx], 2) : mm(a, 1)}</span>`;
  }, k => sel.has(k.idx)); b.classList.add("feel");
  card.append(b, h(`<div class="legend"><span><i class="g"></i>Orange bar: how far down the key presses</span><span><i class="z"></i>Rapid Trigger on</span><span>Click keys to select them, or drag across several.</span></div>`));
  let drag = null;                                  // true while adding, false while removing
  const mark = () => b.querySelectorAll("button[data-idx]").forEach(x => x.setAttribute("aria-pressed", sel.has(+x.dataset.idx)));
  const touch = i => { drag ? sel.add(i) : sel.delete(i); mark(); };
  b.addEventListener("pointerdown", e => {
    const btn = e.target.closest("button[data-idx]"); if (!btn || e.button) return;
    e.preventDefault(); drag = !sel.has(+btn.dataset.idx); touch(+btn.dataset.idx);
    addEventListener("pointerup", () => { drag = null; startDraft(); render(); }, { once: true });
  });
  b.addEventListener("pointerover", e => { const btn = e.target.closest("button[data-idx]"); if (drag !== null && btn) touch(+btn.dataset.idx); });
  b.addEventListener("click", e => {               // keyboard users: Enter or Space on a focused key
    const btn = e.target.closest("button[data-idx]"); if (!btn || e.detail) return;
    const i = +btn.dataset.idx; sel.has(i) ? sel.delete(i) : sel.add(i); startDraft(); render();
  });
  card.querySelectorAll("[data-pick]").forEach(btn => btn.onclick = () => {
    sel.clear(); const p = btn.dataset.pick;
    const pick = p === "all" ? KEYS : p === "wasd" ? ["KeyW", "KeyA", "KeyS", "KeyD"].map(c => BY_CODE[c]) : p === "letters" ? KEYS.filter(k => /^Key/.test(k.code)) : [];
    pick.forEach(k => sel.add(k.idx)); startDraft(); render();
  });
  card.querySelector("h2").textContent = "Press points and Rapid Trigger";
  const gc = h(`<section class="card"><div class="card-head"><h2>Game setups</h2><div class="chips"><input type="text" id="g-name" maxlength="40" placeholder="Name, for example Valorant" aria-label="Name for this setup" style="width:230px"><button class="btn small primary" id="g-save">Save current setup</button></div></div>
    <table><tbody>${S.games.map(g => `<tr><td style="width:210px">${esc(g.name)}</td><td class="sub">${esc(g.summary)}</td><td class="num" style="white-space:nowrap">${g.builtin ? "" : `<button class="btn small" data-gdel="${esc(g.name)}">Delete</button> `}<button class="btn small" data-gapply="${esc(g.name)}">Use</button></td></tr>`).join("")}</tbody></table>
    <p class="faint" style="margin-top:12px">A setup holds every key's press point and Rapid Trigger, the last-key-wins pairs and the polling rate. Set the keyboard up for a game below, then save it here under the game's name. Use switches the whole keyboard to that setup.</p></section>`);
  const game = async (body, ok, btn) => {
    if (btn) {                                    // show that work is under way: it takes a few seconds
      btn.classList.add("busy");
      document.querySelectorAll(".setupbar button, [data-gapply], [data-gdel]").forEach(x => { x.disabled = true; });
      const bar0 = document.querySelector(".setupbar");
      if (bar0 && !document.querySelector(".working")) bar0.after(h(`<p class="working" role="status">${body.action === "apply" ? `Writing ${esc(body.name)} to the keyboard. This takes about 3 seconds.` : body.action === "save" ? "Saving the setup." : "Deleting the setup."}</p>`));
    }
    sel.clear(); draft = null;
    let r; try { r = await api("/api/game", body); } catch { r = { connected: false }; }
    if (r.error) { toast(r.error, true); render(); }
    else if (r.connected) took(r, ok);
    else { toast("The keyboard is reconnecting. Checking again"); await new Promise(f => setTimeout(f, 2500)); await load(); render(); }
  };
  $("#g-save", gc).onclick = e => { const n = $("#g-name", gc).value.trim(); if (!n) { toast("Type a name for the setup first", true); return $("#g-name", gc).focus(); } game({ action: "save", name: n }, `Saved as ${n}`, e.target); };
  $("#g-name", gc).onkeydown = e => { if (e.key === "Enter") $("#g-save", gc).click(); };
  gc.querySelectorAll("[data-gapply]").forEach(b2 => b2.onclick = () => { b2.textContent = "Writing"; game({ action: "apply", name: b2.dataset.gapply }, `${b2.dataset.gapply} is now on the keyboard`, b2); });
  gc.querySelectorAll("[data-gdel]").forEach(b2 => b2.onclick = async () => { if (await ask("Delete this setup?", `"${b2.dataset.gdel}" will be removed from your setups. The keyboard itself is not changed.`)) game({ action: "delete", name: b2.dataset.gdel }, "Setup deleted", b2); });

  const sc = h(`<section class="card"><div class="card-head"><h2>Last key wins</h2></div>
    <p class="sub">Hold A, tap D, and D takes over at once without lifting A. Useful for strafing. Some games ban it.</p>
    <div style="margin-top:12px">${S.snap.length ? `<table><tbody>${S.snap.map(([x, y]) => `<tr><td>${esc(name(BY_IDX[x]))} and ${esc(name(BY_IDX[y]))}</td><td class="num"><button class="btn small" data-unsnap="${x},${y}">Remove</button></td></tr>`).join("")}</tbody></table>` : `<p class="empty">No pairs set.</p>`}</div>
    <div class="grid2 slots" aria-live="polite"><div class="slot" id="sn-a">First key</div><div class="slot" id="sn-b">Second key</div></div>
    <div class="panel-foot" style="margin-top:10px"><button class="btn" id="sn-add">Add a pair</button></div>
    <p class="hint">Click Add a pair, then press the two keys on the keyboard, one after the other.</p></section>`);
  let snStop = null;                                // set while waiting for the two key presses
  $("#sn-add", sc).onclick = e => {
    if (snStop) return snStop();
    const got = [], slots = [$("#sn-a", sc), $("#sn-b", sc)], btn = e.target;
    const show = () => slots.forEach((s, i) => { s.textContent = got[i] ? name(got[i]) : i === got.length && snStop ? "Press a key" : i ? "Second key" : "First key"; s.className = "slot" + (got[i] ? " got" : i === got.length && snStop ? " on" : ""); });
    const key = async ev => {
      if (!sc.isConnected) return snStop();
      ev.preventDefault(); ev.stopPropagation();
      if (ev.repeat) return;
      const k = BY_CODE[ev.code];
      if (!k || !k.hid) return toast("That key cannot be used in a pair", true);
      if (got[0] === k) return toast("Press a different key for the second one", true);
      got.push(k); show();
      if (got.length === 2) { snStop(true); btn.disabled = true; took(await api("/api/snap", { a: got[0].idx, b: got[1].idx, on: true }), `${name(got[0])} and ${name(got[1])} paired`); }
    };
    snStop = done => { removeEventListener("keydown", key, true); snStop = null; btn.textContent = "Add a pair"; if (done !== true) got.length = 0; show(); };
    addEventListener("keydown", key, true); btn.textContent = "Cancel"; btn.blur(); show();
  };
  sc.querySelectorAll("[data-unsnap]").forEach(b2 => b2.onclick = async () => { const [x, y] = b2.dataset.unsnap.split(",").map(Number); took(await api("/api/snap", { a: x, b: y, on: false }), "Pair removed"); });
  const rc = h(`<section class="card"><div class="card-head"><h2>Polling rate</h2></div><p class="sub">How often the keyboard reports to the PC. Higher is quicker but uses more CPU. If keys stutter, go back to 1000 Hz.</p>
    <div class="rates" style="margin-top:12px">${[8000, 4000, 2000, 1000, 500, 250, 125].map(r => `<button class="btn" aria-pressed="${r === S.rate}" data-rate="${r}">${r} Hz</button>`).join("")}</div></section>`);
  rc.querySelectorAll("[data-rate]").forEach(b2 => b2.onclick = async () => { b2.disabled = true; const r = await api("/api/rate", { rate: +b2.dataset.rate }); if (r.connected === false) { toast("Rate sent. Waiting for the keyboard to reconnect"); S = null; render(); } else took(r, "Polling rate saved"); });

  const A = S.auto, setupOpts = cur => `<option value="">No change</option>` + S.games.map(g => `<option ${g.name === cur ? "selected" : ""}>${esc(g.name)}</option>`).join("");
  const ac = h(`<section class="card"><div class="card-head"><h2>Your games</h2><div class="chips"><button class="btn small" id="a-add">Add a game</button></div></div>
    <div class="setrows">
      <div class="setrow"><div><label for="a-on">Switch setups automatically</label><p class="faint">${A.enabled ? (A.active ? `${esc(A.active)} is in front, so its setup is on the keyboard.` : "Watching for your games. This works while X68 Control is running.") : "Off. Setups only change when you click one."}</p></div><span class="switch"><input id="a-on" type="checkbox" ${A.enabled ? "checked" : ""}></span></div>
      <div class="setrow"><label for="a-def">When no game is in front</label><select id="a-def"><option value="">Leave the keyboard as it is</option>${S.games.map(g => `<option ${g.name === A.default ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select></div>
      <div class="setrow"><div><label for="a-sig">Flash the keyboard when the setup changes</label><p class="faint">A fast green strobe for about a second, then your lighting comes back.</p></div><span class="switch"><input id="a-sig" type="checkbox" ${A.signal ? "checked" : ""}></span></div>
      <div class="setrow"><label for="a-start">Start with Windows, hidden</label><span class="switch"><input id="a-start" type="checkbox" ${A.startup ? "checked" : ""}></span></div>
    </div>
    <div id="a-pick"></div>
    ${A.games.length ? `<div class="setrows games"><div class="setrow head"><span>Game</span><span>Setup to use</span></div>${A.games.map((g, i) => `<div class="setrow"><div><span class="name">${esc(g.name)}</span><p class="faint">${esc(g.source)}</p></div><div class="pick">${g.source === "Added by you" ? `<button class="btn small" data-grm="${i}">Remove</button>` : ""}<select data-game="${i}" aria-label="Setup for ${esc(g.name)}">${setupOpts(g.setup)}</select></div></div>`).join("")}</div>` : `<p class="empty" style="margin-top:18px">No Steam or Epic games found. Use Add a game while the game is open.</p>`}</section>`);
  const auto = async (body, ok) => took(await api("/api/auto", body), ok);
  $("#a-on", ac).onchange = e => auto({ enabled: e.target.checked }, e.target.checked ? "Automatic switching on" : "Automatic switching off");
  $("#a-def", ac).onchange = e => auto({ default: e.target.value }, "Default setup saved");
  $("#a-sig", ac).onchange = e => auto({ signal: e.target.checked ? 101 : 0 }, e.target.checked ? "Light signal on. Watch the keyboard" : "Light signal off");
  $("#a-start", ac).onchange = e => auto({ startup: e.target.checked }, e.target.checked ? "Will start with Windows" : "Will not start with Windows");
  ac.querySelectorAll("[data-game]").forEach(el => el.onchange = () => auto({ assign: { path: A.games[+el.dataset.game].path, setup: el.value } }, "Saved"));
  ac.querySelectorAll("[data-grm]").forEach(el => el.onclick = () => auto({ remove: A.games[+el.dataset.grm].path }, "Game removed"));
  $("#a-add", ac).onclick = async () => {
    const box = $("#a-pick", ac), r = await api("/api/running");
    box.innerHTML = `<div class="field" style="margin:0"><label for="a-run">Open programs right now</label><div class="chips" style="flex-wrap:nowrap"><select id="a-run">${r.programs.map((x, i) => `<option value="${i}">${esc(x.name)} · ${esc(x.title.slice(0, 50))}</option>`).join("")}</select><button class="btn primary" id="a-ok" style="flex:none">Add</button></div><p class="hint">Start the game first if it is not in the list, then click Add a game again.</p></div>`;
    $("#a-ok", box).onclick = () => { const x = r.programs[+$("#a-run", box).value]; if (x) auto({ add: { name: x.title && x.title.length < 40 ? x.title : x.name, path: x.path } }, "Game added"); };
  };
  // ---- layout: pick a setup, see it on the keyboard, then games and extras below ----
  const pnl = $("#panel", cols), now = S.games.find(g => g.name === S.activeGame);
  const bar = h(`<section class="setupbar"><h2>Setup</h2><div class="setups">${S.games.map(g => `<button class="btn ${g === now ? "primary" : ""}" data-gapply="${esc(g.name)}" title="${esc(g.summary)}">${esc(g.name)}</button>`).join("")}</div>
    <div class="saverow"><input type="text" id="g-name" maxlength="40" placeholder="Save current as, for example Wardogs" aria-label="Name for a new setup"><button class="btn" id="g-save">Save</button>${now && !now.builtin ? `<button class="btn" data-gdel="${esc(now.name)}">Delete</button>` : ""}</div></section>`);
  $("#g-save", bar).onclick = e => { const n = $("#g-name", bar).value.trim(); if (!n) { toast("Type a name for the setup first", true); return $("#g-name", bar).focus(); } game({ action: "save", name: n }, `Saved as ${n}`, e.target); };
  $("#g-name", bar).onkeydown = e => { if (e.key === "Enter") $("#g-save", bar).click(); };
  bar.querySelectorAll("[data-gapply]").forEach(b2 => b2.onclick = () => { if (b2.classList.contains("primary")) return; game({ action: "apply", name: b2.dataset.gapply }, `${b2.dataset.gapply} is now on the keyboard`, b2); });
  bar.querySelectorAll("[data-gdel]").forEach(b2 => b2.onclick = async () => { if (await ask("Delete this setup?", `"${b2.dataset.gdel}" will be removed from your setups. The keyboard itself is not changed.`)) game({ action: "delete", name: b2.dataset.gdel }, "Setup deleted", b2); });
  card.querySelector("h2").textContent = now ? now.name : "Custom settings";
  card.querySelector(".card-head").after(h(`<p class="sub" style="margin:-8px 0 16px">${now ? esc(now.summary.charAt(0).toUpperCase() + now.summary.slice(1)) : "These settings are not in a setup. Built-in setups cannot be changed, so type a name above and click Save to keep them as your own"}. Polling at ${S.rate || "?"} Hz.</p>`));
  cols.remove();
  // two independent columns, so a short key panel never leaves a hole above the cards under it
  const grid = h(`<div class="cols"></div>`), left = h(`<div></div>`), side = h(`<aside></aside>`);
  const xo = now ? S.setupOpts[now.name] : null;
  const xc = h(`<section class="card"><div class="card-head"><h2>${now ? esc(now.name) + " extras" : "Setup extras"}</h2></div>` + (now ? `<div class="setrows">
      <div class="setrow"><div><label for="x-win">Lock the Windows key</label><p class="faint">The Windows key does nothing while this setup is on.</p></div><span class="switch"><input id="x-win" type="checkbox" ${xo.winlock ? "checked" : ""}></span></div>
      <div class="setrow"><div><label for="x-light">Own lighting</label><p class="faint">${xo.ownLight ? "Shown whenever this setup is on. Change it on the Lighting screen while this setup is on." : "Keeps the lighting showing now for this setup."}</p></div><span class="switch"><input id="x-light" type="checkbox" ${xo.ownLight ? "checked" : ""}></span></div>
      ${now.builtin ? "" : `<div class="setrow"><div><span class="name">Earlier versions</span><p class="faint">${xo.versions.length ? `${xo.versions.length} kept, latest from ${esc(xo.versions[0].t)}.` : "None yet. One is kept when this setup changes."}</p></div><button class="btn small" id="x-hist" ${xo.versions.length ? "" : "disabled"}>Go back</button></div>`}
    </div>` : `<p class="sub">Save these settings as a setup to give it a Windows key lock, its own lighting and earlier versions to go back to.</p>`) + `</section>`);
  if (now) {
    const su = async (body, ok) => { let r; try { r = await api("/api/setup", { name: now.name, ...body }); } catch { r = { error: "The keyboard is not answering. Try again." }; } took(r, ok); if (r.error) render(); };
    $("#x-win", xc).onchange = e => su({ winlock: e.target.checked }, e.target.checked ? `Windows key locked in ${now.name}` : `Windows key works again in ${now.name}`);
    $("#x-light", xc).onchange = e => su({ ownLight: e.target.checked }, e.target.checked ? `${now.name} keeps this lighting` : `${now.name} uses the usual lighting`);
    if ($("#x-hist", xc)) $("#x-hist", xc).onclick = async e => {
      const n = await askList(`Earlier versions of ${now.name}`, "Going back puts that version on the keyboard. The current one is kept as a version too.", xo.versions.map(v => ({ label: v.t, sub: v.summary })), "Go back");
      if (n == null) return;
      e.target.disabled = true; e.target.textContent = "Writing"; su({ restore: n }, `${now.name} is back to an earlier version`);
    };
  }
  left.append(card, ac); side.append(pnl, xc, sc, rc); grid.append(left, side);
  main.append(bar, grid); panel();
}
function panel() {
  const p = $("#panel"); if (!p) return;
  if (!sel.size || !draft) {
    p.innerHTML = `<h2>No keys selected</h2><p class="sub" style="margin-top:8px">Pick keys on the keyboard to set where they press, and whether Rapid Trigger is on.</p>
      <dl class="kv" style="margin-top:20px"><dt>Movement keys</dt><dd>Rapid Trigger ${mm(LIM().rtSens)} mm, press ${mm(LIM().rtPress, 1)} mm</dd><dt>Other keys</dt><dd>Fixed, 2.0 mm</dd></dl>
      <p class="faint" style="margin-top:16px">A key's reading jumps for a moment while it moves. Rapid Trigger finer than ${mm(LIM().rtSens)} mm or a press point shallower than ${mm(LIM().rtPress, 1)} mm makes keys fire twice, so the app does not allow it. Fix it at the top also checks your typing.</p>`;
    return;
  }
  const d = draft, rel = autoRelease(d.actuation), ks = [...sel].map(i => BY_IDX[i]).filter(Boolean);
  const noise = Math.max(0, ...ks.map(k => T.rest[k.idx] || 0));
  const mixed = new Set(ks.map(k => S.actuation[k.idx] + "/" + S.mode[k.idx])).size > 1;
  const y = v => (v / TRAVEL * 100).toFixed(1) + "%";
  const probs = ks.flatMap(k => issues(k).map(x => ({ k, x })));
  p.innerHTML = `<div class="card-head"><h2>${ks.length === 1 ? esc(name(ks[0])) : ks.length + " keys"}</h2>${mixed ? `<span class="pill">Mixed settings</span>` : ""}</div>
    ${probs.length ? `<div class="problem"><p>${ks.length === 1 ? probs.map(x => esc(x.x.text)).join("<br>") : `${new Set(probs.map(x => x.k)).size} of these keys have a problem.<br>` + probs.slice(0, 4).map(x => `${esc(name(x.k))}: ${esc(x.x.text)}`).join("<br>") + (probs.length > 4 ? `<br>And ${probs.length - 4} more.` : "")}</p><button class="btn" id="kfix">Fix automatically</button></div>` : ""}
    <div class="gauge"><div class="col"><span class="live" id="glive" style="height:0"></span>${d.rt ? `<span class="z" style="top:${y(d.actuation)};bottom:0"></span>` : ""}<span class="r" style="top:${y(rel)}"></span><span class="a" style="top:${y(d.actuation)}"></span></div>
    <div class="marks"><span style="top:0;transform:none">Top, 0 mm</span><span style="top:${y(rel)}">Releases <b>${mm(rel)} mm</b></span><span style="top:${y(Math.max(d.actuation, rel + 28))}">Presses <b>${mm(d.actuation)} mm</b></span><span style="top:100%;transform:translateY(-100%)">Bottom, ${mm(TRAVEL, 1)} mm</span></div></div>
    <div class="field"><label for="f-act">Press point<output>${mm(d.actuation)} <small>mm</small></output></label><input id="f-act" type="range" min="${d.rt ? LIM().rtPress : 20}" max="320" step="5" value="${d.actuation}"></div>
    <div class="field"><div class="switch"><label for="f-rt" style="margin:0">Rapid Trigger</label><input id="f-rt" type="checkbox" ${d.rt ? "checked" : ""}></div><p class="hint">Re-presses as soon as the key changes direction, without returning to the press point.</p></div>
    <div class="field"><label for="f-rtp">Press again after<output>${mm(d.rtPress)} <small>mm down</small></output></label><input id="f-rtp" type="range" min="${LIM().rtSens}" max="150" step="5" value="${d.rtPress}" ${d.rt ? "" : "disabled"}></div>
    <div class="field"><label for="f-rtl">Release after<output>${mm(d.rtLift)} <small>mm up</small></output></label><input id="f-rtl" type="range" min="${LIM().rtSens}" max="150" step="5" value="${d.rtLift}" ${d.rt ? "" : "disabled"}>
      ${d.rt && noise && Math.min(d.rtPress, d.rtLift) <= noise ? `<p class="hint warn">Measured wobble on ${ks.length === 1 ? "this key" : "these keys"} is ${mm(noise)} mm. Keep both above it.</p>` : ""}</div>
    <div class="field"><label for="f-dead">Bottom dead zone<output>${mm(d.dead)} <small>mm</small></output></label><input id="f-dead" type="range" min="0" max="100" step="5" value="${d.dead}"></div>
    <div class="panel-foot"><button class="btn" id="revert" ${d.dirty ? "" : "disabled"}>Revert</button><button class="btn primary" id="apply" ${d.dirty ? "" : "disabled"}>Apply to keyboard</button></div>
    <div class="panel-foot" style="margin-top:10px"><button class="btn" id="copy">Copy settings</button><button class="btn" id="paste" ${clip ? "" : "disabled"}>${clip ? `Paste ${mm(clip.actuation, 1)} mm${clip.rt ? ", RT" : ""}` : "Paste"}</button></div>
    <p class="hint">Copy from one key, select others, then paste. Pasting writes to the keyboard at once.</p>
    <div class="panel-foot"><button class="btn" id="kdef">Reset ${sel.size === 1 ? "this key" : "these " + sel.size + " keys"} to default</button></div>
    <p class="hint">Default is a 2.0 mm press point with Rapid Trigger off.</p>`;
  const bind = (id, key, fn) => {
    const el = $(id, p);
    el.addEventListener("input", e => {          // while dragging: update the number only, keep the slider alive
      d[key] = fn(e.target); d.dirty = true;
      const o = el.closest(".field").querySelector("output"); if (o && o.firstChild) o.firstChild.textContent = mm(d[key]) + " ";
      $("#apply").disabled = $("#revert").disabled = false;
    });
    el.addEventListener("change", () => { panel(); $(id).focus(); });
  };
  bind("#f-act", "actuation", t => +t.value); bind("#f-rtp", "rtPress", t => +t.value); bind("#f-rtl", "rtLift", t => +t.value); bind("#f-dead", "dead", t => +t.value);
  bind("#f-rt", "rt", t => {                      // Rapid Trigger on: lift the values to the limits the bridge keeps
    if (t.checked) { const L = LIM(); d.actuation = Math.max(d.actuation, L.rtPress); d.rtPress = Math.max(d.rtPress, L.rtSens); d.rtLift = Math.max(d.rtLift, L.rtSens); }
    return t.checked;
  });
  $("#revert").onclick = () => { startDraft(); panel(); };
  if ($("#kfix")) $("#kfix").onclick = e => fixKeys(ks.filter(k => issues(k).length), e.target);
  $("#copy").onclick = () => { clip = { actuation: d.actuation, rt: d.rt, rtPress: d.rtPress, rtLift: d.rtLift, dead: d.dead }; toast("Settings copied. Select other keys and paste"); panel(); };
  $("#kdef").onclick = async e => { e.target.disabled = true; e.target.textContent = "Writing"; const n = sel.size; took(await api("/api/keys", { indices: [...sel], actuation: 200, release: 150, rt: false, rtPress: 50, rtLift: 50, dead: 30 }), `${n} key${n > 1 ? "s" : ""} back to default`); startDraft(); panel(); };
  $("#paste").onclick = async e => { if (!clip) return; e.target.disabled = true; const n = sel.size; took(await api("/api/keys", { indices: [...sel], ...clip, release: autoRelease(clip.actuation) }), `Pasted to ${n} key${n > 1 ? "s" : ""}`); startDraft(); panel(); };
  $("#apply").onclick = async e => {
    e.target.disabled = true; e.target.textContent = "Writing";
    took(await api("/api/keys", { indices: [...sel], actuation: d.actuation, release: rel, rt: d.rt, rtPress: d.rtPress, rtLift: d.rtLift, dead: d.dead }), `Saved to ${sel.size} key${sel.size > 1 ? "s" : ""}`);
    startDraft(); panel();
  };
}

/* ---------- Key test ---------- */
function test(main) {
  $("#actions").innerHTML = `<button class="btn" id="reset">Start over</button><button class="btn primary" id="tcheck">Check for doubles</button>`;
  $("#reset").onclick = () => { stopCheck(); check = null; T.seen.clear(); T.sensor = {}; T.press = {}; T.dbl = {}; T.up = {}; T.order = []; T.rest = {}; restT = 0; keepRest(true); render(); };
  $("#tcheck").onclick = startCheck;
  const cols = h(`<div class="cols"><section class="card"><div class="card-head"><h2>Live travel</h2><span class="sub" id="tcount"></span></div></section><aside><section class="card" id="tdouble"></section><section class="card" id="twobble"></section></aside></div>`);
  cols.firstElementChild.append(board(k => `<span class="fill"></span><span class="lab">${esc(k.label)}</span><span class="val"></span>`),
    h(`<div class="legend"><span><i class="f"></i>How far the key is down</span><span><i class="w"></i>Past its press point</span><span>Keys you have pressed turn white in name.</span></div>`));
  main.append(h(`<section class="card check" id="tcheckcard" hidden></section>`), cols); testPanels(); checkCard();
  if (checkNext) { checkNext = false; startCheck(); }
}
/* ---------- Typing check: type and press game keys for a while, see which keys typed twice, fix them ---------- */
function startCheck() {
  stopCheck();
  T.press = {}; T.dbl = {}; T.up = {}; T.evt = {}; T.order = [];
  check = { end: performance.now() + CHECK_SECONDS * 1000, done: false, fixed: null };
  check.timer = setInterval(() => performance.now() >= check.end ? endCheck() : checkCount(), 250);
  if (document.activeElement) document.activeElement.blur();   // keys must reach the page, not a button
  checkCard(); testPanels(); markIssues();
}
function stopCheck() { if (check && check.timer) { clearInterval(check.timer); check.timer = null; } }
function endCheck() { if (!check) return; stopCheck(); check.done = true; checkCard(); testPanels(); markIssues(); }
function checkStats() {
  const pressed = KEYS.filter(k => T.press[k.idx]), bad = KEYS.filter(k => T.dbl[k.idx]);
  return { bad, presses: pressed.reduce((n, k) => n + T.press[k.idx], 0), dbls: bad.reduce((n, k) => n + T.dbl[k.idx], 0) };
}
function checkCount() {                          // while the check runs: only the numbers change
  const c = $("#tcheckcard"); if (!c || !check || check.done) return;
  const { presses, dbls } = checkStats();
  $("#cleft", c).textContent = `${Math.max(0, Math.ceil((check.end - performance.now()) / 1000))} s left`;
  $("#cnums", c).innerHTML = `${presses} presses · ${dbls ? `<b class="neg">${dbls} typed twice</b>` : "nothing typed twice yet"}`;
}
function checkCard() {
  const c = $("#tcheckcard"); if (!c) return;
  c.hidden = !check; if (!check) return;
  const again = `<button class="btn" id="cagain">Check again</button>`;
  if (!check.done) {
    c.innerHTML = `<div class="card-head"><h2>Typing check</h2><span class="sub" id="cleft"></span></div>
      <p class="sub">Type this line a few times, then press your game keys the way you play: taps, holds and quick strafes. Press Ctrl and Shift on their own, not with other keys.</p>
      <p class="check-line">${CHECK_LINE}</p>
      <div class="panel-foot foot-end" style="align-items:center"><span class="sub" id="cnums" style="margin-right:auto"></span><button class="btn" id="cstop">Done</button></div>`;
    $("#cstop", c).onclick = endCheck; checkCount(); return;
  }
  const { bad, presses, dbls } = checkStats(), rate = S.rate || 0;
  if (check.fixed) {
    c.innerHTML = `<div class="card-head"><h2>Typing check</h2><span class="pill good">Fixed</span></div>
      <p class="sub">Moved one step safer: ${esc(check.fixed.join(", "))}. Run the check again to confirm. Repeat until nothing types twice.</p>
      <div class="panel-foot foot-end">${again}</div>`;
  } else if (!presses) {
    c.innerHTML = `<div class="card-head"><h2>Typing check</h2></div><p class="sub">No keys reached the app. Keep this window in front while you type.</p><div class="panel-foot foot-end">${again}</div>`;
  } else if (!bad.length) {
    c.innerHTML = `<div class="card-head"><h2>Typing check</h2><span class="pill good">${presses} presses</span></div>
      <p class="sub">No key typed twice. The setup on the keyboard${S.activeGame ? ` (${esc(S.activeGame)})` : ""} is fine at ${rate} Hz.</p><div class="panel-foot foot-end">${again}</div>`;
  } else {
    c.innerHTML = `<div class="card-head"><h2>Typing check</h2><span class="pill bad">${dbls} typed twice in ${presses} presses</span></div>
      <table><thead><tr><th>Key</th><th class="num">Presses</th><th class="num">Twice</th><th>Now</th><th>Fix</th></tr></thead><tbody>
      ${bad.map(k => `<tr><td>${esc(name(k))}</td><td class="num">${T.press[k.idx]}</td><td class="num"><span class="pill bad">${T.dbl[k.idx]}</span></td><td class="sub">${setting(k.idx)}</td><td class="sub">${fixText(k.idx)}</td></tr>`).join("")}</tbody></table>
      ${rate > 1000 ? `<p class="sub" style="margin-top:12px">The keyboard is at ${rate} Hz. On a tested X68 HE, 1000 Hz typed about 9 times fewer doubles.</p>` : ""}
      <div class="panel-foot foot-end">${again}${rate > 1000 ? `<button class="btn" id="crate">Use 1000 Hz</button>` : ""}<button class="btn primary" id="cfix">Fix ${bad.length} key${bad.length > 1 ? "s" : ""}</button></div>
      <p class="faint" style="margin-top:12px">Each fix moves a key one step safer and is kept in your setup. Then run the check again.</p>`;
    $("#cfix", c).onclick = async e => {
      const names = bad.map(k => name(k)), r = await fixKeys(bad, e.target);
      if (r && !r.error && check) { check.fixed = names; checkCard(); }
    };
    if ($("#crate", c)) $("#crate", c).onclick = async e => { e.target.disabled = true; e.target.textContent = "Writing"; took(await api("/api/rate", { rate: 1000 }), "Polling rate set to 1000 Hz"); };
  }
  $("#cagain", c).onclick = startCheck;
}
// A last-key-wins pair lets go of one key when the other goes down: not a double.
function pairMoved(i, t0, t1) {
  return (S && S.snap || []).some(([a, b]) => (a === i || b === i) && (T.evt[a === i ? b : a] || -1e9) >= t0 - 5 && (T.evt[a === i ? b : a] || -1e9) <= t1 + 5);
}
function testPanels() {
  if (screen !== "test" || !$("#tdouble")) return;
  const extra = KEYS.filter(k => T.dbl[k.idx]);
  const missing = KEYS.length - 1 - [...T.seen].filter(i => BY_IDX[i] && BY_IDX[i].code).length;
  $("#finding").innerHTML = extra.length ? `<b>${extra.length} key${extra.length > 1 ? "s" : ""} typed twice on one press</b>` : T.seen.size ? `No double presses so far · ${missing} keys left to press` : "Press every key a few times. Fn cannot be seen by Windows.";
  $("#tcount").textContent = `${T.seen.size} of ${KEYS.length} keys pressed`;
  const shown = [...extra, ...T.order.map(i => BY_IDX[i]).filter(k => k && !T.dbl[k.idx])].slice(0, 8);   // doubles stay on top, then the latest keys
  $("#tdouble").innerHTML = `<div class="card-head"><h2>Key presses</h2><span class="faint">${extra.length ? "doubles first" : "latest first"}</span></div>` + (shown.length ?
    `<table><thead><tr><th>Key</th><th class="num">Presses</th><th class="num">Doubles</th></tr></thead><tbody>${shown.map(k => `<tr><td>${esc(name(k))}</td><td class="num">${T.press[k.idx] || 0}</td><td class="num">${T.dbl[k.idx] ? `<span class="pill bad">${T.dbl[k.idx]}</span>` : `<span class="faint">0</span>`}</td></tr>`).join("")}</tbody></table>` :
    `<p class="empty">Nothing pressed yet.</p>`) +
    `<p class="faint" style="margin-top:12px">A double is a second press that arrives within ${CHATTER} ms of the key's release, faster than a finger can move. Keep this window focused while testing.</p>`;
  const wob = KEYS.map(k => [k, T.rest[k.idx] || 0]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  $("#twobble").innerHTML = `<div class="card-head"><h2>Resting wobble</h2><span class="faint">largest first</span></div>` + (wob.length ?
    `<table><tbody>${wob.map(([k, v]) => `<tr><td>${esc(name(k))}<span class="bar" style="width:${Math.min(100, v)}%"></span></td><td class="num">${mm(v)} <span class="faint">mm</span></td></tr>`).join("")}</tbody></table>` :
    `<p class="empty">No movement seen on untouched keys.</p>`) + `<p class="faint" style="margin-top:12px">Movement the sensors report with nothing touching the key. The app keeps each key's release point at least 0.3 mm above its measured wobble.</p>`;
}
function onLive(v) {
  live = v;
  let changed = false, rested = false;
  for (const k of KEYS) {
    const x = v[k.idx] || 0, down = S && x >= S.actuation[k.idx];
    if (down && !T.was[k.idx]) { T.sensor[k.idx] = (T.sensor[k.idx] || 0) + 1; T.seen.add(k.idx); changed = true; }
    // Wobble is movement on a key nobody is pressing. A reading only counts once the key has stayed
    // shallow for a while on both sides of it, so the way down into a real press is never counted.
    const q = T.quiet[k.idx] || (T.quiet[k.idx] = { hot: 0, n: 0, peak: 0 });
    if (down || x >= 100) { q.hot = 12; q.n = q.peak = 0; }
    else if (q.hot) q.hot--;
    else { q.peak = Math.max(q.peak, x); if (++q.n >= 12) { if (q.peak > (T.rest[k.idx] || 0)) { T.rest[k.idx] = q.peak; changed = rested = true; } q.n = q.peak = 0; } }
    T.was[k.idx] = down;
  }
  if (rested) keepRest();
  if (changed) markIssues();
  if (listen && screen === "macros") heard();
  if (screen === "test") {
    document.querySelectorAll(".board button[data-idx]").forEach(b => {
      const i = +b.dataset.idx, x = v[i] || 0;
      b.firstElementChild.style.height = Math.min(100, x / TRAVEL * 100) + "%";
      b.classList.toggle("down", !!T.was[i]); b.classList.toggle("seen", T.seen.has(i));
    });
    if (changed) testPanels();
  } else if (screen === "rapid" && sel.size) {
    const g = $("#glive"); if (g) g.style.height = Math.min(100, Math.max(...[...sel].map(i => v[i] || 0)) / TRAVEL * 100) + "%";
  }
}
async function liveLoop() {
  if (S && (screen === "test" || screen === "rapid" || listen) && !document.hidden) {
    try { const d = await api("/api/live"); if (d.ok) onLive(d.v); } catch { }
  }
  setTimeout(liveLoop, 33);
}

/* ---------- Macros ---------- */
const FN = 59;
const MOUSE = { 240: "left button", 241: "right button", 242: "middle button", 243: "back button", 244: "forward button" };
const BTN = { 0: 240, 2: 241, 1: 242, 3: 243, 4: 244 };
const PLAYS = ["repeat", "toggle", "hold"];
const stepName = hid => MOUSE[hid] ? "mouse " + MOUSE[hid] : BY_HID[hid] ? name(BY_HID[hid]) : "key " + hid;
const comboName = a => (a.layer === "fn" ? "Fn + " : "") + name(a.k);
const summary = ev => ev.filter(e => e.down).map(e => MOUSE[e.hid] ? "Click" : BY_HID[e.hid] ? BY_HID[e.hid].label : "Key " + e.hid).join(" ");
let listen = null;
const made = () => S.macros.map((m, i) => i).filter(i => S.macros[i].exists);
function startMacro() {
  const ids = made(); if (!ids.includes(slot)) slot = ids.length ? ids[0] : null;
  if (slot == null) { macroDraft = null; return; }
  const m = S.macros[slot], k = m.key && BY_IDX[m.key.index] ? m.key : null;
  macroDraft = { name: m.name, repeat: m.repeat || 1, events: m.events.map(e => ({ ...e })), key: k ? k.index : null, layer: k ? k.layer : "base", play: k ? k.play : "repeat", games: k && k.games ? [...k.games] : null, dirty: false };
}
function macros(main) {
  if (!macroDraft) startMacro();
  const ids = made(), full = ids.length >= S.macros.length;
  $("#finding").textContent = `${ids.length} of ${S.macros.length} macros · the steps are stored on the keyboard, so they play without this app`;
  $("#actions").innerHTML = "";
  const cols = h(`<div class="cols" style="grid-template-columns:340px minmax(0,1fr)"><section class="card"><div class="card-head"><h2>Macros</h2><button class="btn small" id="m-new" ${full ? "disabled" : ""}>${full ? "All " + S.macros.length + " in use" : "New macro"}</button></div><div class="rows"></div></section><section class="card" id="editor"></section></div>`);
  const rows = $(".rows", cols);
  if (!ids.length) rows.innerHTML = `<p class="empty">No macros yet. Click New macro to make one.</p>`;
  ids.forEach(i => {
    const m = S.macros[i], k = m.key && BY_IDX[m.key.index] ? m.key : null;
    const steps = m.events.length ? summary(m.events) + (m.repeat > 1 ? " · " + m.repeat + " times" : "") : "No steps yet";
    const r = h(`<button class="row" aria-pressed="${i === slot}"><span>${esc(m.name)}</span><span>${k ? `<span class="pill">${esc(comboName({ k: BY_IDX[k.index], layer: k.layer }))}</span>` : `<span class="faint">Not on a key</span>`}</span><span class="l2">${esc(steps)}${k ? " · " + esc(k.games ? k.games.join(", ") : "every setup") : ""}</span></button>`);
    r.onclick = () => { slot = i; stopRec(); listen = null; startMacro(); render(); };
    rows.append(r);
  });
  $("#m-new", cols).onclick = async e => {
    const free = S.macros.findIndex(m => !m.exists); if (free < 0) return;
    e.target.disabled = true; stopRec(); listen = null;
    const r = await api("/api/macro", { slot: free });
    if (!r.error && r.connected) { slot = free; macroDraft = null; }
    took(r, "Macro added. Press Record to fill it");
  };
  main.append(cols); editor();
}
function editor() {
  const el = $("#editor"); if (!el) return; const d = macroDraft;
  if (!d) { el.innerHTML = `<div class="card-head"><h2>No macro selected</h2></div><p class="sub">A macro is a recorded run of key presses and mouse clicks that one key plays back. The keyboard holds up to ${S.macros.length}. Click New macro to start.</p>`; return; }
  const target = d.key != null && BY_IDX[d.key] ? comboName({ k: BY_IDX[d.key], layer: d.layer }) : null;
  const where = d.key == null ? "Put the macro on a key first, then choose where it works." :
    !d.games ? "The key plays this macro in every setup." :
    "When one of these setups goes on the keyboard, by hand or when its game starts, the key plays this macro. In every other setup the key does its normal job." +
    (d.games.length && !d.games.includes(S.activeGame) ? ` ${S.activeGame ? esc(S.activeGame) + " is" : "A custom setup is"} on the keyboard now, so the key will not play it until you switch.` : "");
  el.innerHTML = `<div class="card-head"><input type="text" id="m-name" class="title-input" maxlength="30" value="${esc(d.name)}" aria-label="Macro name" title="Click to rename"><div class="chips"><button class="btn small" id="m-text">Type text</button><button class="btn small ${recording ? "rec" : ""}" id="rec">${recording ? "Stop recording" : d.events.length ? "Record again" : "Record"}</button><button class="btn small" id="clear" ${d.events.length ? "" : "disabled"}>Clear steps</button><button class="btn small danger" id="m-del">Delete</button></div></div>
    ${recording ? `<div class="pad" id="pad" tabindex="0">Recording. Type keys anywhere, and click inside this box to record mouse buttons.</div>` : ""}
    <div class="steps">${d.events.length ? d.events.map((e, i) => `<span class="step ${e.down ? "" : "up"}">${e.down ? "Press" : "Release"} ${esc(stepName(e.hid))}<input type="number" min="1" max="60000" value="${e.delay}" data-i="${i}" aria-label="Wait after this step, in milliseconds"><small>ms</small></span>`).join("") : recording ? "" : `<p class="empty" style="flex:1">No steps. Press Record, then type and click.</p>`}</div>
    <div class="grid2" style="margin-top:22px">
      <div class="field" style="margin:0"><div class="label">When the key is pressed</div><div class="seg" id="play">${[["repeat", "Play"], ["hold", "Loop while held"], ["toggle", "Toggle on and off"]].map(([v, t]) => `<button aria-pressed="${d.play === v}" data-v="${v}">${t}</button>`).join("")}</div></div>
      <div class="field" style="margin:0"><label for="rep">Times to play</label><input id="rep" type="number" min="1" max="999" value="${d.repeat}" ${d.play === "repeat" ? "" : "disabled"}></div>
      <div class="field" style="margin:0"><div class="label">On key</div>
        <div class="keyrow"><div class="keyslot ${listen ? "on" : target ? "got" : ""}" aria-live="polite">${listen ? "Press the key now, or hold Fn and press it" : target ? `${d.layer === "fn" ? "<kbd>Fn</kbd><span>+</span>" : ""}<kbd>${esc(name(BY_IDX[d.key]))}</kbd>` : "No key yet"}</div>
          <button class="btn" id="listen">${listen ? "Cancel" : target ? "Change" : "Assign a key"}</button>${target && !listen ? `<button class="btn" id="off">Take off</button>` : ""}</div>
        <p class="hint">Works with one key or Fn plus one key. On the normal layer that key stops typing its own letter.</p></div>
      <div class="field" style="margin:0"><div class="label">Works in</div><div class="seg" id="where"><button aria-pressed="${!d.games}" data-v="all">Every setup</button><button aria-pressed="${!!d.games}" data-v="some">Only in chosen games</button></div>
        ${d.games ? `<div class="picks">${S.games.map(g => `<button class="btn small" aria-pressed="${d.games.includes(g.name)}" data-g="${esc(g.name)}">${esc(g.name)}</button>`).join("")}</div>` : ""}
        <p class="hint">${where}</p></div>
    </div>
    <div class="panel-foot foot-end"><button class="btn" id="revertm" ${d.dirty ? "" : "disabled"}>Revert</button><button class="btn primary" id="save" ${d.dirty ? "" : "disabled"}>Save to keyboard</button></div>`;
  const dirty = () => { d.dirty = true; editor(); };
  $("#m-name").oninput = e => { d.name = e.target.value; d.dirty = true; $("#save").disabled = $("#revertm").disabled = false; };
  $("#m-name").onkeydown = e => { e.stopPropagation(); if (e.key === "Enter") e.target.blur(); };
  $("#m-name").onkeyup = e => e.stopPropagation();
  $("#rec").onclick = () => { if (recording) stopRec(); else { listen = null; recording = { t: 0 }; d.events = []; } dirty(); };
  $("#clear").onclick = () => { d.events = []; dirty(); };
  $("#m-text").onclick = async () => {
    stopRec(); listen = null;
    const info = t => { if (!t) return "About 60 lowercase letters fit in one macro."; const r = textEvents(t); return `${r.ev.length} of 120 steps` + (r.bad.length ? ` · cannot be typed: ${r.bad.join(" ")}` : ""); };
    const t = await askText("Type text as a macro", "The key will type this text. It replaces the steps this macro has now.", "Use this text", "For example: gg wp", info);
    if (!t) return;
    const r = textEvents(t);
    if (!r.ev.length) return toast("Nothing in that text can be typed", true);
    if (r.ev.length > 120) return toast(`Too long: ${r.ev.length} steps, and a macro holds 120`, true);
    d.events = r.ev; d.play = "repeat"; d.repeat = 1; dirty();
    toast(r.bad.length ? `Steps made. Left out: ${r.bad.join(" ")}` : "Steps made. Save to keyboard to keep them");
  };
  $("#m-del").onclick = async e => {
    if (!await ask("Delete this macro?", `"${d.name}" will be erased from the keyboard and its key goes back to normal.`)) return;
    e.target.disabled = true; e.target.textContent = "Deleting"; stopRec(); listen = null;
    const r = await api("/api/macro", { slot, delete: true });
    if (!r.error && r.connected) macroDraft = null;
    took(r, `${d.name} deleted`); if (r.error) editor();
  };
  const pad = $("#pad");
  if (pad) {
    pad.oncontextmenu = e => e.preventDefault();
    pad.onpointerdown = e => { e.preventDefault(); recStep(BTN[e.button], true); };
    pad.onpointerup = e => { e.preventDefault(); recStep(BTN[e.button], false); };
    pad.onauxclick = e => e.preventDefault();
  }
  el.querySelectorAll(".step input").forEach(i => i.onchange = () => { d.events[+i.dataset.i].delay = Math.max(1, Math.min(60000, +i.value || 1)); d.dirty = true; $("#save").disabled = $("#revertm").disabled = false; });
  el.querySelectorAll("#play button").forEach(b => b.onclick = () => { d.play = b.dataset.v; dirty(); });
  el.querySelectorAll("#where button").forEach(b => b.onclick = () => { d.games = b.dataset.v === "all" ? null : (d.games || (S.activeGame ? [S.activeGame] : [])); dirty(); });
  el.querySelectorAll(".picks button").forEach(b => b.onclick = () => { const g = b.dataset.g; d.games = d.games.includes(g) ? d.games.filter(x => x !== g) : [...d.games, g]; dirty(); });
  $("#rep").onchange = e => { d.repeat = Math.max(1, Math.min(999, +e.target.value || 1)); dirty(); };
  $("#listen").onclick = () => { stopRec(); listen = listen ? null : { keys: new Set() }; editor(); };
  if ($("#off")) $("#off").onclick = () => { d.key = null; listen = null; dirty(); };
  $("#revertm").onclick = () => { stopRec(); listen = null; startMacro(); editor(); };
  $("#save").onclick = async e => {
    if (d.key != null && d.games && !d.games.length) return toast("Pick at least one game, or choose Every setup", true);
    e.target.disabled = true; e.target.textContent = "Writing"; stopRec(); listen = null;
    let r; try { r = await api("/api/macro", { slot, name: d.name, repeat: d.play === "repeat" ? d.repeat : 1, events: d.events, key: d.key != null ? { layer: d.layer, index: d.key, play: d.play, games: d.games } : null }); } catch { r = { error: "The keyboard is not answering. Try again." }; }
    if (r.error || !r.connected) { toast(r.error || "The keyboard is not answering. Try again.", true); return editor(); }
    macroDraft = null; took(r, `${d.name.trim() || "Macro"} saved`);
  };
}
function heard() {                       // called with every sensor frame while waiting for the key press
  const down = KEYS.filter(k => T.was[k.idx]).map(k => k.idx);
  down.forEach(i => listen.keys.add(i));
  if (!listen.keys.size || down.length) return;
  const keys = [...listen.keys], others = keys.filter(i => i !== FN);
  listen = null;
  if (others.length !== 1) { toast("Press one key, or hold Fn and press one key", true); return editor(); }
  macroDraft.key = others[0]; macroDraft.layer = keys.includes(FN) ? "fn" : "base"; macroDraft.dirty = true; editor();
}
function stopRec() { if (recording && macroDraft && macroDraft.events.length) macroDraft.events[macroDraft.events.length - 1].delay = 10; recording = null; }
function recStep(hid, down) {
  if (!hid) return;
  const now = performance.now(), ev = macroDraft.events;
  if (ev.length) ev[ev.length - 1].delay = Math.max(1, Math.min(60000, Math.round(now - recording.t)));
  if (ev.length >= 120) { stopRec(); toast("Macro is full at 120 steps", true); return editor(); }
  ev.push({ hid, down, delay: 10 }); recording.t = now; macroDraft.dirty = true; editor();
}
function recKey(e, down) { const k = BY_CODE[e.code]; if (k && !e.repeat) recStep(k.hid, down); }

/* ---------- Keys (remap) ---------- */
const EXTRA = [["F1", 58], ["F2", 59], ["F3", 60], ["F4", 61], ["F5", 62], ["F6", 63], ["F7", 64], ["F8", 65], ["F9", 66], ["F10", 67], ["F11", 68], ["F12", 69], ["Print Screen", 70], ["Insert", 73], ["Home", 74], ["End", 77], ["`", 53]];
const MEDIA = [["Volume up", 233], ["Volume down", 234], ["Mute", 226], ["Play or pause", 205], ["Next track", 181], ["Previous track", 182]];
let mapLayer = "base", mapSel = null, mapPick = "";
const rowsOf = layer => layer === "fn" ? S.fn : S.keymap;
function does(row) {
  if (row[0] === 9) return "Macro " + (row[2] + 1);
  if (row[0] === 3) return (MEDIA.find(e => e[1] === row[2]) || ["Media key"])[0];
  if (row[0] === 0 && !row[1] && !row[3]) { if (!row[2]) return ""; const k = BY_HID[row[2]]; return k ? name(k) : (EXTRA.find(e => e[1] === row[2]) || ["Key " + row[2]])[0]; }
  return "Keyboard function";
}
const isDefault = (k, row) => k.idx === FN ? true : mapLayer === "base" ? row[0] === 0 && row[2] === k.hid && !row[1] && !row[3] : false;
function keys(main) {
  const rows = rowsOf(mapLayer), changed = KEYS.filter(k => k.hid && !(S.keymap[k.idx][0] === 0 && S.keymap[k.idx][2] === k.hid)).length;
  $("#finding").textContent = `${changed} key${changed === 1 ? "" : "s"} changed on the normal layer · ${KEYS.filter(k => does(S.fn[k.idx])).length} Fn shortcuts`;
  $("#actions").innerHTML = `<div class="seg" id="layer"><button aria-pressed="${mapLayer === "base"}" data-l="base">Normal layer</button><button aria-pressed="${mapLayer === "fn"}" data-l="fn">Held with Fn</button></div>`;
  document.querySelectorAll("#layer button").forEach(b => b.onclick = () => { mapLayer = b.dataset.l; mapPick = ""; render(); });
  const cols = h(`<div class="cols"><section class="card"><div class="card-head"><h2>${mapLayer === "fn" ? "What each key does while Fn is held" : "What each key does"}</h2></div></section><aside class="card" id="mappanel"></aside></div>`);
  const b = board(k => { const row = rows[k.idx], d = does(row); return `<span class="lab">${esc(k.label)}</span><span class="val ${isDefault(k, row) || !d ? "" : "chg"}">${isDefault(k, row) ? "" : esc(d)}</span>`; }, k => mapSel === k.idx);
  cols.firstElementChild.append(b, h(`<div class="legend"><span>The lower line shows what a key does when it is not its own letter. Click a key to change it.</span></div>`));
  b.addEventListener("click", e => { const btn = e.target.closest("button[data-idx]"); if (!btn) return; mapSel = +btn.dataset.idx === mapSel ? null : +btn.dataset.idx; mapPick = ""; render(); });
  main.append(cols);
  const pn = $("#mappanel"), k = mapSel != null && BY_IDX[mapSel];
  if (!k || k.idx === FN) { pn.innerHTML = `<h2>${k ? "Fn cannot be changed" : "No key selected"}</h2><p class="sub" style="margin-top:8px">Pick a key to give it another job: a different key, a media control, or nothing. Macros are assigned on the Macros screen.</p>`; return; }
  const row = rows[k.idx], opt = (t, v) => `<option value="${v}" ${mapPick === v ? "selected" : ""}>${esc(t)}</option>`;
  pn.innerHTML = `<div class="card-head"><h2>${mapLayer === "fn" ? "Fn + " : ""}${esc(name(k))}</h2></div>
    <dl class="kv"><dt>Does now</dt><dd>${esc(does(row) || "Nothing")}</dd></dl>
    <div class="field"><label for="mp">Change to</label><select id="mp"><option value="">Choose</option>
      <optgroup label="Keys">${KEYS.filter(x => x.hid).map(x => opt(name(x), "0," + x.hid)).join("")}</optgroup>
      <optgroup label="Function and navigation">${EXTRA.map(x => opt(x[0], "0," + x[1])).join("")}</optgroup>
      <optgroup label="Media">${MEDIA.map(x => opt(x[0], "3," + x[1])).join("")}</optgroup>
      <optgroup label="Other">${opt("Nothing (key off)", "0,0")}</optgroup></select></div>
    <div class="panel-foot"><button class="btn" id="mdef">Back to default</button><button class="btn primary" id="mapply" ${mapPick ? "" : "disabled"}>Apply to keyboard</button></div>`;
  $("#mp").onchange = e => { mapPick = e.target.value; $("#mapply").disabled = !mapPick; };
  $("#mapply").onclick = async () => { const [t, v] = mapPick.split(",").map(Number); mapPick = ""; took(await api("/api/remap", { index: k.idx, layer: mapLayer, four: [t, 0, v, 0] }), "Key changed"); };
  $("#mdef").onclick = async () => { mapPick = ""; took(await api("/api/remap", { index: k.idx, layer: mapLayer, four: null, hid: k.hid }), "Key back to default"); };
}

/* ---------- Lighting ---------- */
const EFFECTS = [[13, "Your own colours"], [0, "Off"], [1, "Always on"], [2, "Breathing"], [3, "Neon"], [4, "Wave"], [5, "Ripple"], [6, "Raindrop"], [7, "Snake"], [8, "Light on press"], [9, "Converge"], [10, "Sine wave"], [11, "Kaleidoscope"], [12, "Line wave"], [14, "Laser"], [15, "Circle wave"], [16, "Dazzling"], [17, "Rain down"], [18, "Meteor"], [19, "Fade on press"], [23, "Train"], [24, "Fireworks"]];
let paint = null;
const hex = rgb => "#" + rgb.map(c => c.toString(16).padStart(2, "0")).join("");
function lighting(main) {
  const L = S.light, eff = (EFFECTS.find(e => e[0] === L.effect) || [0, "Effect " + L.effect])[1];
  $("#finding").textContent = `${eff} · brightness ${L.bright} of 4 · ${L.rainbow ? "rainbow" : "one colour"}`;
  const cols = h(`<div class="cols"><section class="card"><div class="card-head"><h2>Effect</h2><span class="faint">changes show on the keyboard straight away</span></div>
    <div class="effects">${EFFECTS.map(([v, t]) => `<button class="btn" aria-pressed="${v === L.effect}" data-e="${v}">${t}</button>`).join("")}</div></section>
    <aside class="card"><div class="card-head"><h2>Look</h2></div>
    <div class="field" style="margin:0"><label for="l-b">Brightness<output>${L.bright} <small>of 4</small></output></label><input id="l-b" type="range" min="0" max="4" step="1" value="${L.bright}"></div>
    <div class="field"><label for="l-s">Speed<output>${L.speed} <small>of 4</small></output></label><input id="l-s" type="range" min="0" max="4" step="1" value="${L.speed}"></div>
    <div class="field"><div class="label">Colour</div><div class="seg" id="l-m"><button aria-pressed="${L.rainbow}" data-r="1">Rainbow</button><button aria-pressed="${!L.rainbow}" data-r="0">One colour</button></div></div>
    <div class="field"><label for="l-c">Colour to use<output>${hex(L.rgb)}</output></label><input id="l-c" type="color" value="${hex(L.rgb)}" ${L.rainbow ? "disabled" : ""}></div>
    <p class="faint" style="margin-top:16px">Not every effect uses speed or colour. Fn with the arrow keys also changes lighting on the keyboard itself.</p></aside></div>`);
  const send = async patch => took(await api("/api/light", { ...S.light, ...patch }), "Lighting saved");
  cols.querySelectorAll("[data-e]").forEach(b => b.onclick = () => send({ effect: +b.dataset.e }));
  $("#l-b", cols).onchange = e => send({ bright: +e.target.value });
  $("#l-s", cols).onchange = e => send({ speed: +e.target.value });
  cols.querySelectorAll("#l-m button").forEach(b => b.onclick = () => send({ rainbow: b.dataset.r === "1" }));
  $("#l-c", cols).onchange = e => send({ rgb: [1, 3, 5].map(i => parseInt(e.target.value.slice(i, i + 2), 16)) });
  if (!paint) paint = { colors: S.colors.map(c => [...c]), dirty: false, color: "#ff8a3d" };
  const custom = L.effect === 13;
  const pc = h(`<section class="card"><div class="card-head"><h2>Your own colours</h2><div class="chips"><input type="color" id="p-c" value="${paint.color}" aria-label="Paint colour" style="width:56px"><button class="btn small" id="p-all">Fill every key</button><button class="btn small" id="p-off">All off</button><button class="btn small primary" id="p-save" ${paint.dirty || !custom ? "" : "disabled"}>${custom ? "Save colours" : "Save and show"}</button></div></div></section>`);
  const lum = c => c[0] * .3 + c[1] * .6 + c[2] * .1;
  const pb = board(k => `<span class="lab">${esc(k.label)}</span>`);
  const tint = () => pb.querySelectorAll("button[data-idx]").forEach(b => { const c = paint.colors[+b.dataset.idx]; const on = c[0] + c[1] + c[2] > 0; b.style.background = on ? `rgb(${c})` : ""; b.style.color = on ? (lum(c) > 140 ? "#000" : "#fff") : ""; });
  tint();
  const rgbOf = v => [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16));
  const touched = () => { paint.dirty = true; $("#p-save", pc).disabled = false; tint(); };
  pb.addEventListener("click", e => { const btn = e.target.closest("button[data-idx]"); if (!btn) return; paint.colors[+btn.dataset.idx] = rgbOf(paint.color); touched(); });
  $("#p-c", pc).onchange = e => { paint.color = e.target.value; };
  $("#p-all", pc).onclick = () => { KEYS.forEach(k => paint.colors[k.idx] = rgbOf(paint.color)); touched(); };
  $("#p-off", pc).onclick = () => { KEYS.forEach(k => paint.colors[k.idx] = [0, 0, 0]); touched(); };
  $("#p-save", pc).onclick = async e => { e.target.disabled = true; const c = paint.colors; paint = null; took(await api("/api/colors", { colors: c }), "Colours saved"); };
  pc.append(pb, h(`<div class="legend"><span>Pick a colour, then click keys to paint them. Saving switches the keyboard to these colours.</span></div>`));
  const left = h(`<div></div>`); cols.prepend(left); left.append(cols.children[1], pc);
  main.append(cols);
}

/* ---------- Settings ---------- */
function settings(main) {
  $("#finding").textContent = `Profile ${S.profile + 1} of 4 · ${S.backups.length} backup${S.backups.length === 1 ? "" : "s"} saved`;
  const H = S.health || {};
  const label = n => n === "first-run" ? "First start of this app" : n.replace(/^before-reset-/, "Before factory reset, ").replace(/^before-import-/, "Before import, ").replace(/^backup-/, "").replace(/(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/, "$1-$2-$3 $4:$5");
  const cols = h(`<div class="cols"><div><section class="card"><div class="card-head"><h2>Backups</h2><button class="btn small" id="bk">Back up now</button></div>
    <table><tbody>${S.backups.map(n => `<tr><td>${esc(label(n))}</td><td class="num"><button class="btn small" data-restore="${esc(n)}">Restore</button></td></tr>`).join("")}</tbody></table>
    <p class="faint" style="margin-top:12px">A backup holds press points, Rapid Trigger, both key layers, macros, lighting, key colours and polling rate. Files are in the app's backups folder.</p></section>
    <section class="card"><div class="card-head"><h2>Keyboard health</h2><button class="btn small" id="hc">Check now</button></div>
    <p class="sub">${H.error ? esc(H.error) : !H.time ? "Not checked yet." : H.fixed ? `${H.fixed} key${H.fixed > 1 ? "s" : ""} had an unsafe release point and ${H.fixed > 1 ? "were" : "was"} repaired at ${esc(H.time)}: ${esc(H.keys.map(i => BY_IDX[i] ? name(BY_IDX[i]) : i).join(", "))}.` : `All ${H.checked} keys had safe press and release points at ${esc(H.time)}.`}</p>
    <p class="faint" style="margin-top:12px">Runs when the app starts and every time a setup goes on the keyboard. It repairs release points that would make keys repeat.</p></section>
    <section class="card"><div class="card-head"><h2>Everything in one file</h2></div><p class="sub">Keyboard settings, your setups and their earlier versions, macro names and keys, per-game choices and lighting, in one file. Use it to move to another PC or after reinstalling.</p>
    <div class="panel-foot" style="justify-content:flex-start"><button class="btn" id="exp" style="flex:none">Export to a file</button><button class="btn" id="imp" style="flex:none">Import from a file</button><input type="file" id="impf" accept=".json,application/json" hidden></div></section>
    <section class="card"><div class="card-head"><h2>Factory reset</h2></div><p class="sub">Puts every keyboard setting back to how it left the factory and erases macros. A backup is saved first, and the release points are corrected afterwards so keys do not double-type.</p><div class="panel-foot" style="justify-content:flex-start"><button class="btn danger" id="reset" style="flex:none">Reset the keyboard</button></div></section></div>
    <aside class="card"><div class="card-head"><h2>Keyboard profile</h2></div><div class="seg" id="prof">${[0, 1, 2, 3].map(n => `<button aria-pressed="${n === S.profile}" data-p="${n}">${n + 1}</button>`).join("")}</div>
    <p class="faint" style="margin-top:10px">The keyboard's own four memory slots. Each keeps its own key layout. For per-game settings, use the game setups on the Gaming screen.</p></aside></div>`);
  $("#bk", cols).onclick = async () => took(await api("/api/backup", {}), "Backup saved");
  $("#hc", cols).onclick = async e => { e.target.disabled = true; e.target.textContent = "Checking"; const r = await api("/api/health", {}); took(r, r.health && r.health.fixed ? `Repaired ${r.health.fixed} key${r.health.fixed > 1 ? "s" : ""}` : "All keys are fine"); if (r.error) render(); };
  $("#exp", cols).onclick = async e => {
    e.target.disabled = true;
    try {
      const d = await fetch("/api/export").then(r => r.json()); if (d.error) throw new Error(d.error);
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(d)], { type: "application/json" }));
      a.download = `x68-control-${d.time.slice(0, 10)}.json`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast("Export saved to your Downloads folder");
    } catch (x) { toast(x.message || "Could not export", true); }
    e.target.disabled = false;
  };
  $("#imp", cols).onclick = () => $("#impf", cols).click();
  $("#impf", cols).onchange = async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    let data; try { data = JSON.parse(await f.text()); } catch { return toast("That file is not an X68 Control export", true); }
    if (!data || data.app !== "X68 Control") return toast("That file is not an X68 Control export", true);
    if (!await ask("Import this file?", `Everything is replaced by the export from ${data.time}: keyboard settings, setups, macros and per-game choices. A backup of the keyboard is saved first.`, "Import", false)) return;
    toast("Importing. This takes a few seconds"); macroDraft = null; paint = null;
    took(await api("/api/import", { data }), "Import finished");
  };
  cols.querySelectorAll("[data-restore]").forEach(b => b.onclick = async () => { if (!await ask("Restore this backup?", `The keyboard's current settings will be replaced by "${label(b.dataset.restore)}".`, "Restore", false)) return; b.disabled = true; b.textContent = "Restoring"; took(await api("/api/restore", { name: b.dataset.restore }), "Backup restored"); });
  cols.querySelectorAll("#prof button").forEach(b => b.onclick = async () => { paint = null; macroDraft = null; took(await api("/api/profile", { profile: +b.dataset.p }), "Profile " + (+b.dataset.p + 1) + " active"); });
  $("#reset", cols).onclick = async e => { if (!await ask("Reset the keyboard?", "The X68HE goes back to factory settings. Macros and key assignments will be erased. A backup is saved first.", "Reset")) return; e.target.disabled = true; e.target.textContent = "Resetting"; took(await api("/api/reset", {}), "Keyboard reset"); };
  main.append(cols);
}

/* ---------- shell ---------- */
const TITLES = { rapid: "Gaming", test: "Key test", keys: "Keys", macros: "Macros", lighting: "Lighting", settings: "Settings" };
function render() {
  screen = TITLES[location.hash.slice(1)] ? location.hash.slice(1) : "rapid";
  document.title = TITLES[screen] + " · X68 Control"; $("#h1").textContent = TITLES[screen];
  document.querySelectorAll("[data-nav]").forEach(a => a.dataset.nav === screen ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  const main = $("#main"); main.innerHTML = ""; $("#actions").innerHTML = "";
  if (!S) {
    $("#finding").textContent = "";
    main.append(h(`<section class="card" style="max-width:640px"><h2>Keyboard not connected</h2><p class="sub" style="margin-top:8px">Plug the X68HE in with its cable, set to wired mode. This page finds it by itself within a few seconds.</p><p class="faint" style="margin-top:14px">If the Attack Shark app is open, close it first so both do not write settings at once.</p></section>`));
    return;
  }
  if (S.health && S.health.fixed && S.health.time !== render.health) { render.health = S.health.time; setTimeout(() => toast(`Health check repaired ${S.health.fixed} key${S.health.fixed > 1 ? "s" : ""}. See Settings`), 400); }
  ({ rapid, test, keys, macros, lighting, settings })[screen](main);
  markIssues();
}
addEventListener("hashchange", () => { stopRec(); listen = null; $("#side").classList.remove("open"); render(); });
$("#menu").onclick = e => { const o = $("#side").classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", o); };
addEventListener("keydown", e => {
  if (listen && screen === "macros") return e.preventDefault();
  if (recording && screen === "macros") { e.preventDefault(); return recKey(e, true); }
  if (screen !== "test" || e.repeat || e.code === "F5" || e.code === "F12") return;
  const k = BY_CODE[e.code]; if (!k) return;
  e.preventDefault(); const i = k.idx;
  if (check && check.done) return;               // results stay as they were until the next check
  T.press[i] = (T.press[i] || 0) + 1; T.seen.add(i);
  if (T.up[i] && e.timeStamp - T.up[i] < CHATTER && !pairMoved(i, T.up[i], e.timeStamp)) T.dbl[i] = (T.dbl[i] || 0) + 1;
  T.evt[i] = e.timeStamp;
  T.order = [i, ...T.order.filter(x => x !== i)].slice(0, 20);
  testPanels(); markIssues();
});
addEventListener("keyup", e => {
  if (recording && screen === "macros") { e.preventDefault(); return recKey(e, false); }
  const k = BY_CODE[e.code]; if (screen === "test" && k) T.up[k.idx] = T.evt[k.idx] = e.timeStamp;
});
const tipEl = h(`<div class="tip" role="tooltip"></div>`); document.body.append(tipEl);
addEventListener("pointerover", e => {
  const t = e.target.closest ? e.target.closest("[data-tip]") : null;
  if (!t) { tipEl.className = "tip"; return; }
  const r = t.getBoundingClientRect();
  tipEl.textContent = t.dataset.tip; tipEl.style.left = Math.max(150, Math.min(innerWidth - 150, r.left + r.width / 2)) + "px"; tipEl.style.top = r.top - 8 + "px"; tipEl.className = "tip show";
});
addEventListener("pointerdown", () => { tipEl.className = "tip"; });
$("#fixit").onclick = async e => {
  if (!S) return toast("The keyboard is not connected", true);
  if (!await ask("Fix typing problems?", "Take your hands off the keyboard. The app watches every key for 3 seconds, then moves any press, release or Rapid Trigger setting that could make a key repeat, in every setup. After that, a 40-second typing check finds keys that still type twice.", "Start", false)) return;
  const b = e.target; b.disabled = true; b.textContent = "Checking keys"; b.classList.add("busy");
  let r; try { r = await api("/api/fixall", {}); } catch { r = { error: "The keyboard is not answering. Try again." }; }
  b.disabled = false; b.textContent = "Fix it"; b.classList.remove("busy");
  if (r.error) return toast(r.error, true);
  const f = r.fixall || {}, n = f.fixed || 0, sets = f.setups || [];
  took(r, (n ? `Fixed ${n} key${n > 1 ? "s" : ""}` : "Keys at rest are safe") + (sets.length ? `. Repaired ${sets.join(", ")}` : "") + `. Drift up to ${mm(f.worst)} mm`);
  if (f.touched && f.touched.length) return setTimeout(() => toast(`${f.touched.length} key${f.touched.length > 1 ? "s were" : " was"} pressed during the check and kept old settings. Run Fix it again`, true), 3000);
  // keys that type twice only show while they move: offer the typing check right away
  if (await ask("Check your typing now?", `Keys at rest can look fine and still type twice while you type. Type and press your game keys for ${CHECK_SECONDS} seconds; the app lists every key that typed twice and fixes it with one click.`, "Start the check", false)) {
    if (screen === "test") startCheck(); else { checkNext = true; location.hash = "#test"; }
  }
};
load(); setInterval(() => { if (!S) load(); }, 3000); liveLoop();
