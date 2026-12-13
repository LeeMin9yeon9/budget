import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, setDoc, onSnapshot, deleteField, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

/* ================= 도우미 ================= */
const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, "0");
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const won = (n) => Math.round(n || 0).toLocaleString("ko-KR");
const hrs = (n) => (Math.round((n || 0) * 100) / 100).toLocaleString("ko-KR");
const digits = (s) => String(s ?? "").replace(/\D/g, "").slice(0, 12);
const parseMoney = (s) => (digits(s) ? Number(digits(s)) : null);
const parseHours = (s) => {
  if (s === "" || s == null) return null;
  const n = Number(String(s).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const has = (v) => v !== null && v !== undefined && v !== "";
const today = new Date();
const ymKey = (y, m) => `${y}-${pad(m)}`;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function tr(cells, cls) {
  const r = el("tr", cls);
  for (const c of cells) {
    if (c instanceof HTMLElement) r.append(c);
    else if (Array.isArray(c)) r.append(el("td", c[1], c[0]));
    else r.append(el("td", "", c));
  }
  return r;
}
function th(labels) {
  const r = el("tr");
  for (const l of labels) r.append(el("th", "", l));
  const h = el("thead"); h.append(r);
  return h;
}
function show(id) {
  for (const s of ["#setup-screen", "#login-screen", "#app"]) $(s).classList.toggle("hidden", s !== id);
}
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2000);
}
function moneyInput(input) {
  input.addEventListener("input", () => {
    const v = digits(input.value);
    input.value = v ? Number(v).toLocaleString("ko-KR") : "";
  });
}

/* ================= 입력 창 (공통) ================= */
// fields: [{name,label,value,type,money,hours,placeholder}] 또는 {row:[...]} (한 줄에 여러 칸)
function openDialog({ title, fields, onSave, extra = [] }) {
  const dlg = $("#dlg");
  const form = $("#dlg-form");
  form.replaceChildren(el("h2", "", title));
  const inputs = {};
  const makeField = (f) => {
    const label = el("label", "field", f.label);
    let input;
    if (f.type === "textarea") {
      input = el("textarea");
      input.rows = f.rows || 6;
    } else {
      input = el("input");
      input.type = f.type || "text";
    }
    input.name = f.name;
    input.autocomplete = "off";
    if (f.placeholder) input.placeholder = f.placeholder;
    if (f.money) {
      input.inputMode = "numeric";
      moneyInput(input);
      input.value = has(f.value) ? won(f.value) : "";
    } else if (f.hours) {
      input.inputMode = "decimal";
      input.value = has(f.value) ? String(f.value) : "";
    } else {
      input.value = f.value ?? "";
    }
    label.append(input);
    inputs[f.name] = input;
    return label;
  };
  for (const f of fields) {
    if (f.row) {
      const row = el("div", "row3");
      for (const g of f.row) row.append(makeField(g));
      form.append(row);
    } else {
      form.append(makeField(f));
    }
  }
  const vals = () => Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
  const actions = el("div", "actions");
  for (const x of extra) {
    const b = el("button", `btn ${x.cls || ""}`, x.label);
    b.type = "button";
    b.addEventListener("click", async () => {
      if (x.keepOpen) { x.onClick(inputs); return; }
      dlg.close();
      try { await x.onClick(vals()); } catch (err) { handleDbError(err); }
    });
    actions.append(b);
  }
  actions.append(el("span", "spacer"));
  const cancel = el("button", "btn", "취소");
  cancel.type = "button";
  cancel.addEventListener("click", () => dlg.close());
  const save = el("button", "btn primary", "저장");
  save.type = "submit";
  actions.append(cancel, save);
  form.append(actions);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = vals();
    dlg.close();
    try {
      await onSave(v);
      toast("저장했어요");
    } catch (err) { handleDbError(err); }
  };
  dlg.showModal();
  form.querySelector("input, textarea")?.focus();
}

/* ================= 상태 ================= */
let auth, db, user;
const S = {
  tab: localStorage.getItem("tab") || "sales",
  year: today.getFullYear(),
  hy: today.getFullYear(),
  hm: today.getMonth() + 1,
  sales: null, salesDef: null,
  hours: null, hoursDef: null,
  travel: null,
};
const unsubs = {};
let loadedOnce = false; // 한 번이라도 데이터를 읽었으면 '등록된 가족'으로 보고 오류가 나도 로그아웃시키지 않음
function listen(key, ref, cb) {
  unsubs[key]?.();
  unsubs[key] = onSnapshot(ref, (snap) => {
    loadedOnce = true;
    cb(snap.exists() ? snap.data() : null);
    render();
  }, (err) => {
    handleDbError(err);
    // 일시적인 오류면 잠시 뒤 다시 연결
    setTimeout(() => { if (auth.currentUser && key in unsubs) listen(key, ref, cb); }, 5000);
  });
}
const save = (path, data) => setDoc(doc(db, ...path), { ...data, updatedAt: serverTimestamp() }, { merge: true });

/* ================= 시작 / 로그인 ================= */
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("여기에")) {
  show("#setup-screen");
} else {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  getRedirectResult(auth).catch(showLoginError);
  onAuthStateChanged(auth, (u) => {
    user = u;
    if (u) startApp(); else stopApp();
  });
  bindEvents();
}

async function login() {
  $("#login-error").textContent = "";
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (["auth/popup-blocked", "auth/operation-not-supported-in-environment"].includes(e.code)) {
      await signInWithRedirect(auth, provider);
    } else if (!["auth/popup-closed-by-user", "auth/cancelled-popup-request"].includes(e.code)) {
      showLoginError(e);
    }
  }
}
function showLoginError(e) {
  if (!e) return;
  $("#login-error").textContent = e.code === "auth/unauthorized-domain"
    ? "이 주소가 Firebase 승인된 도메인에 없습니다."
    : `로그인 실패: ${e.message || e.code}`;
}
async function handleDbError(e) {
  console.error(e);
  if (!auth?.currentUser) return;
  if (e.code === "permission-denied" && !loadedOnce) {
    // 처음부터 읽기가 거부됨 = 등록되지 않은 계정
    const email = user?.email || "";
    stopApp();
    await signOut(auth);
    $("#login-error").textContent =
      `${email} 계정은 사용 권한이 없습니다. 관리자에게 이메일 등록을 요청하세요.`;
  } else {
    toast(e.code === "permission-denied"
      ? "잠시 연결이 끊겼어요. 다시 연결하는 중…"
      : `오류: ${e.message || e.code}`);
  }
}

function startApp() {
  show("#app");
  listen("salesDef", doc(db, "settings", "sales"), (d) => (S.salesDef = d));
  listen("hoursDef", doc(db, "settings", "hours"), (d) => (S.hoursDef = d));
  listen("travel", doc(db, "travel", "main"), (d) => (S.travel = d));
  subSales();
  subHours();
  setTab(S.tab);
}
function stopApp() {
  for (const k of Object.keys(unsubs)) { unsubs[k]?.(); delete unsubs[k]; }
  loadedOnce = false;
  show("#login-screen");
}
function subSales() {
  S.sales = null;
  listen("sales", doc(db, "sales", String(S.year)), (d) => (S.sales = d));
}
function subHours() {
  S.hours = null;
  listen("hours", doc(db, "hours", ymKey(S.hy, S.hm)), (d) => (S.hours = d));
}

function setTab(tab) {
  S.tab = tab;
  localStorage.setItem("tab", tab);
  document.querySelectorAll(".bottom-nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  render();
  window.scrollTo(0, 0);
}
function render() {
  if (!user) return;
  ({ sales: renderSales, hours: renderHours, travel: renderTravel })[S.tab]();
}
function setCards(items) {
  const c = $("#cards");
  c.replaceChildren();
  for (const [label, value, neg] of items) {
    const card = el("div", "card");
    card.append(el("span", "", label), el("strong", neg ? "neg" : "", value));
    c.append(card);
  }
}
function setHeader(title, nav) {
  $("#period").textContent = title;
  $("#prev").classList.toggle("hidden", !nav);
  $("#next").classList.toggle("hidden", !nav);
}

/* ================= ① 월별 금액 ================= */
function salesConf() {
  const d = S.sales || {}, def = S.salesDef || {};
  return {
    colA: d.colA || def.colA || "항목1",
    colB: d.colB || def.colB || "항목2",
    target: d.target ?? def.target ?? 0,
  };
}
function renderSales() {
  const conf = salesConf();
  const months = S.sales?.months || {};
  setHeader(`${S.year}년`, true);

  let cum = 0, totA = 0, totB = 0, totDep = 0;
  const table = el("table", "grid");
  table.append(th(["월", conf.colA, conf.colB, "합계", `${won(conf.target / 10000)}만-누적`, "입금액"]));
  const body = el("tbody");
  for (let m = 1; m <= 12; m++) {
    const r = months[m] || {};
    const filled = has(r.a) || has(r.b);
    const sum = (r.a || 0) + (r.b || 0);
    totA += r.a || 0; totB += r.b || 0; totDep += r.deposit || 0;
    cum += sum;
    const isNow = S.year === today.getFullYear() && m === today.getMonth() + 1;
    const row = tr([
      `${m}월`,
      has(r.a) ? won(r.a) : "",
      has(r.b) ? won(r.b) : "",
      [filled ? won(sum) : "", "sum"],
      [filled && conf.target ? won(conf.target - cum) : "", conf.target - cum < 0 ? "remain neg" : "remain"],
      has(r.deposit) ? `₩${won(r.deposit)}` : "",
    ], `click${isNow ? " today" : ""}${r.memo ? " has-memo" : ""}`);
    row.addEventListener("click", () => editSalesMonth(m));
    body.append(row);
    if (r.memo) {
      const mr = el("tr", "click");
      const td = el("td", "memo", `📝 ${r.memo}`);
      td.colSpan = 6;
      td.style.position = "static";
      mr.append(td);
      mr.addEventListener("click", () => editSalesMonth(m));
      body.append(mr);
    }
  }
  const total = totA + totB;
  const foot = el("tfoot");
  foot.append(tr(["합계", won(totA), won(totB), won(total),
    [conf.target ? won(conf.target - total) : "", conf.target - total < 0 ? "neg" : ""],
    totDep ? `₩${won(totDep)}` : ""]));
  table.append(body, foot);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  $("#content").replaceChildren(wrap);

  setCards([
    ["연 합계", `${won(total)}원`],
    [`기준 ${won(conf.target / 10000)}만원 중 남은`, `${won(conf.target - total)}원`, conf.target - total < 0],
    ["입금액 합계", `${won(totDep)}원`],
  ]);
}
function editSalesMonth(m) {
  const conf = salesConf();
  const r = S.sales?.months?.[m] || {};
  openDialog({
    title: `${S.year}년 ${m}월`,
    fields: [
      { name: "a", label: conf.colA, value: r.a, money: true, placeholder: "0" },
      { name: "b", label: conf.colB, value: r.b, money: true, placeholder: "0" },
      { name: "deposit", label: "입금액", value: r.deposit, money: true, placeholder: "0" },
      { name: "memo", label: "메모", value: r.memo || "", placeholder: "예: 합정가산금포함" },
    ],
    onSave: (v) => save(["sales", String(S.year)], {
      ...conf,
      months: { [m]: { a: parseMoney(v.a), b: parseMoney(v.b), deposit: parseMoney(v.deposit), memo: v.memo.trim() } },
    }),
    extra: has(r.a) || has(r.b) || has(r.deposit) || r.memo
      ? [{ label: "이 달 지우기", cls: "danger", onClick: () => save(["sales", String(S.year)], { months: { [m]: deleteField() } }) }]
      : [],
  });
}
function salesSettings() {
  const conf = salesConf();
  openDialog({
    title: `${S.year}년 설정`,
    fields: [
      { name: "colA", label: "첫째 칸 이름", value: conf.colA },
      { name: "colB", label: "둘째 칸 이름", value: conf.colB },
      { name: "target", label: "기준 금액 (여기서 누적 합계를 빼 나감)", value: conf.target, money: true },
    ],
    onSave: async (v) => {
      const c = { colA: v.colA.trim() || "항목1", colB: v.colB.trim() || "항목2", target: parseMoney(v.target) || 0 };
      await save(["sales", String(S.year)], c);
      await save(["settings", "sales"], c); // 새 연도의 기본값
    },
    extra: [{ label: "로그아웃", cls: "danger", onClick: logout }],
  });
}

/* ================= ② 근무시간 ================= */
function hoursConf() {
  const d = S.hours || {}, def = S.hoursDef || {};
  return {
    total: d.total ?? def.total ?? 0,
    parts: d.parts || def.parts || ["파트1", "파트2", "파트3"],
  };
}
function renderHours() {
  const { total, parts } = hoursConf();
  const days = S.hours?.days || {};
  const last = new Date(S.hy, S.hm, 0).getDate();
  setHeader(`${S.hy}년 ${S.hm}월`, true);

  let cum = 0;
  const pt = [0, 0, 0];
  const table = el("table", "grid");
  table.append(th(["일", ...parts, "하루 합", "남은 시간"]));
  const body = el("tbody");
  for (let d = 1; d <= last; d++) {
    const v = days[d] || [];
    const filled = v.some(has);
    const daySum = v.reduce((a, b) => a + (b || 0), 0);
    v.forEach((x, i) => (pt[i] += x || 0));
    cum += daySum;
    const wd = new Date(S.hy, S.hm - 1, d).getDay();
    const isToday = S.hy === today.getFullYear() && S.hm === today.getMonth() + 1 && d === today.getDate();
    const cls = ["click", wd === 0 ? "sun" : wd === 6 ? "sat" : "", isToday ? "today" : ""].join(" ");
    const row = tr([
      `${d} (${WEEK[wd]})`,
      ...[0, 1, 2].map((i) => (has(v[i]) ? hrs(v[i]) : "")),
      [filled ? hrs(daySum) : "", "sum"],
      [filled && total ? hrs(total - cum) : "", total - cum < 0 ? "remain neg" : "remain"],
    ], cls);
    row.addEventListener("click", () => editHoursDay(d, wd));
    body.append(row);
  }
  const foot = el("tfoot");
  foot.append(tr(["합계", ...pt.map(hrs), hrs(cum), [total ? hrs(total - cum) : "", total - cum < 0 ? "neg" : ""]]));
  table.append(body, foot);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  $("#content").replaceChildren(wrap);

  setCards([
    ["이번 달 총 시간", total ? `${hrs(total)}시간` : "⚙에서 설정"],
    ["일한 시간", `${hrs(cum)}시간`],
    ["남은 시간", `${hrs(total - cum)}시간`, total - cum < 0],
  ]);
}
function editHoursDay(d, wd) {
  const { total, parts } = hoursConf();
  const v = S.hours?.days?.[d] || [];
  openDialog({
    title: `${S.hm}월 ${d}일 (${WEEK[wd]}) 근무시간`,
    fields: [{ row: parts.map((p, i) => ({ name: `p${i}`, label: p, value: v[i], hours: true, placeholder: "0" })) }],
    onSave: (x) => {
      const arr = [0, 1, 2].map((i) => parseHours(x[`p${i}`]));
      const key = ymKey(S.hy, S.hm);
      return save(["hours", key], { total, parts, days: { [d]: arr.some(has) ? arr : deleteField() } });
    },
    extra: v.some(has)
      ? [{ label: "지우기", cls: "danger", onClick: () => save(["hours", ymKey(S.hy, S.hm)], { days: { [d]: deleteField() } }) }]
      : [],
  });
}
function hoursSettings() {
  const { total, parts } = hoursConf();
  openDialog({
    title: `${S.hy}년 ${S.hm}월 설정`,
    fields: [
      { name: "total", label: "이번 달 총 시간 (여기서 빼 나감)", value: total, hours: true },
      { name: "p0", label: "파트 1 이름", value: parts[0] },
      { name: "p1", label: "파트 2 이름", value: parts[1] },
      { name: "p2", label: "파트 3 이름", value: parts[2] },
    ],
    onSave: async (v) => {
      const c = {
        total: parseHours(v.total) || 0,
        parts: [v.p0.trim() || "파트1", v.p1.trim() || "파트2", v.p2.trim() || "파트3"],
      };
      await save(["hours", ymKey(S.hy, S.hm)], c);
      await save(["settings", "hours"], c); // 다음 달의 기본값
    },
    extra: [{ label: "로그아웃", cls: "danger", onClick: logout }],
  });
}

/* ================= ③ 여행비 ================= */
function travelConf() {
  const t = S.travel || {};
  return {
    title: t.title || "여행비",
    members: t.members || [],
    start: t.start || ymKey(today.getFullYear(), today.getMonth() + 1),
    end: t.end || ymKey(today.getFullYear() + 1, 12),
  };
}
function monthRange(start, end) {
  let [y, m] = start.split("-").map(Number);
  const [ey, em] = end.split("-").map(Number);
  const out = [];
  while ((y < ey || (y === ey && m <= em)) && out.length < 240) {
    out.push([y, m]);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}
function renderTravel() {
  const conf = travelConf();
  const paid = S.travel?.paid || {};
  setHeader(conf.title, false);
  setCards([]);

  if (!conf.members.length) {
    const e = el("div", "empty", "아직 회원이 없어요.\n오른쪽 위 ⚙에서 제목, 회원, 기간을 정해 주세요.");
    e.style.whiteSpace = "pre-line";
    $("#content").replaceChildren(e);
    return;
  }
  const table = el("table", "grid");
  table.append(th(["월", ...conf.members, "납부"]));
  const body = el("tbody");
  let first = true;
  let nowPaid = null;
  for (const [y, m] of monthRange(conf.start, conf.end)) {
    const key = ymKey(y, m);
    const rec = paid[key] || {};
    const label = first || m === 1 ? `${String(y).slice(2)}.${m}월` : `${m}월`;
    const isNow = y === today.getFullYear() && m === today.getMonth() + 1;
    const row = el("tr", `${isNow ? "today" : ""}${m === 1 && !first ? " year-start" : ""}`);
    row.append(el("td", "", label));
    let n = 0;
    for (const name of conf.members) {
      const val = rec[name];
      if (has(val)) n++;
      const td = el("td", `cell${has(val) ? " paid" : ""}`, has(val) ? val : "");
      td.addEventListener("click", () => editTravel(key, label, name, val));
      row.append(td);
    }
    row.append(el("td", "count", `${n}/${conf.members.length}`));
    if (isNow) nowPaid = n;
    body.append(row);
    first = false;
  }
  table.append(body);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  $("#content").replaceChildren(wrap);
  setCards([
    ["회원", `${conf.members.length}명`],
    ["이번 달 납부", nowPaid == null ? "-" : `${nowPaid}명`],
    ["기간", `${conf.start.slice(2).replace("-", ".")}~${conf.end.slice(2).replace("-", ".")}`],
  ]);
}
function editTravel(key, label, name, val) {
  const todayStr = `${today.getMonth() + 1}.${today.getDate()}`;
  openDialog({
    title: `${name} · ${label}`,
    fields: [{ name: "v", label: "납부한 날짜 (예: 7.21) 또는 메모", value: has(val) ? val : todayStr }],
    onSave: (x) => {
      const v = x.v.trim();
      return save(["travel", "main"], { paid: { [key]: { [name]: v ? v : deleteField() } } });
    },
    extra: has(val)
      ? [{ label: "지우기", cls: "danger", onClick: () => save(["travel", "main"], { paid: { [key]: { [name]: deleteField() } } }) }]
      : [],
  });
}
function travelSettings() {
  const conf = travelConf();
  openDialog({
    title: "여행비 설정",
    fields: [
      { name: "title", label: "제목", value: conf.title },
      { name: "members", label: "회원 (한 줄에 한 명)", value: conf.members.join("\n"), type: "textarea" },
      { name: "start", label: "시작 월", value: conf.start, type: "month" },
      { name: "end", label: "끝 월", value: conf.end, type: "month" },
    ],
    onSave: (v) => {
      const members = v.members.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
      const ok = (s) => /^\d{4}-\d{2}$/.test(s);
      return save(["travel", "main"], {
        title: v.title.trim() || "여행비",
        members: [...new Set(members)],
        start: ok(v.start) ? v.start : conf.start,
        end: ok(v.end) ? v.end : conf.end,
      });
    },
    extra: [{ label: "로그아웃", cls: "danger", onClick: logout }],
  });
}

/* ================= 이벤트 ================= */
async function logout() {
  stopApp();
  await signOut(auth);
}
function bindEvents() {
  $("#login-btn").addEventListener("click", login);
  document.querySelectorAll(".bottom-nav button").forEach((b) =>
    b.addEventListener("click", () => setTab(b.dataset.tab)));
  const step = (dir) => {
    if (S.tab === "sales") { S.year += dir; subSales(); }
    else if (S.tab === "hours") {
      S.hm += dir;
      if (S.hm < 1) { S.hm = 12; S.hy--; }
      if (S.hm > 12) { S.hm = 1; S.hy++; }
      subHours();
    }
    render();
  };
  $("#prev").addEventListener("click", () => step(-1));
  $("#next").addEventListener("click", () => step(1));
  $("#settings-btn").addEventListener("click", () =>
    ({ sales: salesSettings, hours: hoursSettings, travel: travelSettings })[S.tab]());
  $("#dlg").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
}
