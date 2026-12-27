import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, getDoc, setDoc, onSnapshot, deleteField, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

window.__appStarted = true;

// 일부 앱 내부 브라우저는 저장소 사용을 막아서 오류가 나므로 안전하게 감쌈
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 불가 */ } },
};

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
  for (const s of ["#setup-screen", "#key-screen", "#app"]) $(s).classList.toggle("hidden", s !== id);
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
function openDialog({ title, fields, onSave, extra = [], saveLabel = "저장", savedMsg = "저장했어요" }) {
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
  const saveBtn = el("button", "btn primary", saveLabel);
  saveBtn.type = "submit";
  actions.append(cancel, saveBtn);
  form.append(actions);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = vals();
    dlg.close();
    try {
      await onSave(v);
      toast(savedMsg);
    } catch (err) { handleDbError(err); }
  };
  dlg.showModal();
  form.querySelector("input, textarea")?.focus();
}

/* ================= 가족 링크 (로그인 대신) ================= */
// 데이터는 families/{가족키}/... 아래에 저장됩니다. 가족키는 링크(#k=...)로만 전달되고 코드에는 없습니다.
const KEY_RE = /^[A-Za-z0-9]{30,}$/;
function extractKey(text) {
  const m = String(text || "").match(/k=([A-Za-z0-9]+)/);
  const k = m ? m[1] : String(text || "").trim();
  return KEY_RE.test(k) ? k : null;
}
// 링크가 잘리거나 잘못 복사되면 '빈 새 장부'가 열리는 것을 막기 위해,
// 실제 데이터가 있는 장부인지 확인한 뒤에만 엽니다.
async function familyExists(k) {
  try {
    const [a, b] = await Promise.all([
      getDoc(doc(db, "families", k, "settings", "sales")),
      getDoc(doc(db, "families", k, "travel", "main")),
    ]);
    return a.exists() || b.exists();
  } catch (e) {
    console.error(e);
    return true; // 인터넷 문제 등으로 확인 못 하면 일단 열기
  }
}
async function openFamily() {
  const candidates = [extractKey(location.hash), extractKey(store.get("familyKey"))]
    .filter((k, i, arr) => k && arr.indexOf(k) === i);
  for (const k of candidates) {
    if (await familyExists(k)) {
      store.set("familyKey", k);
      FKEY = k;
      startApp();
      return;
    }
  }
  show("#key-screen");
  if (candidates.length) {
    $("#key-error").textContent = "이 링크로는 장부를 찾을 수 없어요. 받은 링크 전체를 다시 눌러 주거나 붙여 넣어 주세요.";
  }
}
const familyLink = () => `${location.origin}${location.pathname}#k=${FKEY}`;
let FKEY = null;

/* ---------- 공휴일 (대체공휴일 포함) ---------- */
// 2026~2029년은 미리 넣어 두고, 그 뒤 연도는 공개 공휴일 데이터에서 받아 와 기기에 저장
const HOLIDAYS = new Set([
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-02", "2026-05-01", "2026-05-05", "2026-05-25",
  "2026-06-03", "2026-06-06", "2026-07-17", "2026-08-17", "2026-09-24", "2026-09-25", "2026-09-26", "2026-10-05",
  "2026-10-09", "2026-12-25",
  "2027-01-01", "2027-02-06", "2027-02-08", "2027-02-09", "2027-03-01", "2027-05-03", "2027-05-05", "2027-05-13",
  "2027-06-06", "2027-07-19", "2027-08-16", "2027-09-14", "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11",
  "2027-12-27",
  "2028-01-01", "2028-01-26", "2028-01-27", "2028-01-28", "2028-03-01", "2028-04-12", "2028-05-01", "2028-05-02",
  "2028-05-05", "2028-06-06", "2028-07-17", "2028-08-15", "2028-10-02", "2028-10-03", "2028-10-04", "2028-10-05",
  "2028-10-09", "2028-12-25",
  "2029-01-01", "2029-02-12", "2029-02-13", "2029-02-14", "2029-03-01", "2029-05-01", "2029-05-07", "2029-05-21",
  "2029-06-06", "2029-07-17", "2029-08-15", "2029-09-21", "2029-09-22", "2029-09-24", "2029-10-03", "2029-10-09",
  "2029-12-25",
]);
const holidayYears = new Set([2026, 2027, 2028, 2029]);
async function ensureHolidays(y) {
  if (holidayYears.has(y)) return;
  let list = null;
  try { list = JSON.parse(store.get(`holidays${y}`) || "null"); } catch { list = null; }
  if (!list) {
    try {
      const r = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${y}/KR`);
      list = (await r.json()).map((h) => h.date);
      store.set(`holidays${y}`, JSON.stringify(list));
    } catch (e) { console.error(e); return; }
  }
  list.forEach((d) => HOLIDAYS.add(d));
  holidayYears.add(y);
}
const isHoliday = (y, m, d) => HOLIDAYS.has(`${y}-${pad(m)}-${pad(d)}`);
// 일요일 또는 공휴일
const isOffDay = (y, m, d) => new Date(y, m - 1, d).getDay() === 0 || isHoliday(y, m, d);

// 근무시간 탭 두 개: 'hours'(근무시간 1), 'hours2'(근무시간 2). 데이터와 설정은 서로 따로 저장
const HTABS = ["hours", "hours2"];
const HT = () => (S.tab === "hours2" ? "hours2" : "hours");
const HNAME = () => (HT() === "hours2" ? "효숙" : "윤경");

/* ================= 상태 ================= */
let db, user;
const S = {
  tab: ["hours", "hours2", "sales", "travel"].includes(store.get("tab")) ? store.get("tab") : "hours",
  year: today.getFullYear(),
  hy: today.getFullYear(),
  hm: today.getMonth() + 1,
  sales: null, salesDef: null,
  hd: { hours: null, hours2: null }, hdef: { hours: null, hours2: null },
  travel: null,
};
const unsubs = {};
const fdoc = (coll, id) => doc(db, "families", FKEY, coll, id);
function listen(key, ref, cb) {
  unsubs[key]?.();
  unsubs[key] = onSnapshot(ref, (snap) => {
    cb(snap.exists() ? snap.data() : null);
    render();
  }, (err) => {
    handleDbError(err);
    // 일시적인 오류면 잠시 뒤 다시 연결
    setTimeout(() => { if (key in unsubs) listen(key, ref, cb); }, 5000);
  });
}
const save = ([coll, id], data) => setDoc(fdoc(coll, id), { ...data, updatedAt: serverTimestamp() }, { merge: true });

/* ================= 시작 ================= */
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("여기에")) {
  show("#setup-screen");
} else {
  db = getFirestore(initializeApp(firebaseConfig));
  bindEvents();
  openFamily();
}

function handleDbError(e) {
  console.error(e);
  toast(e.code === "permission-denied"
    ? "이 링크로는 열 수 없어요. 가족 링크를 다시 확인해 주세요."
    : "잠시 연결이 끊겼어요. 다시 연결하는 중…");
}

function startApp() {
  user = true;
  // 홈 화면에 추가할 때 링크가 함께 저장되도록 주소에 가족키를 유지
  if (!location.hash.includes(FKEY)) history.replaceState(null, "", `#k=${FKEY}`);
  show("#app");
  listen("salesDef", fdoc("settings", "sales"), (d) => (S.salesDef = d));
  for (const h of HTABS) listen(`def_${h}`, fdoc("settings", h), (d) => (S.hdef[h] = d));
  listen("travel", fdoc("travel", "main"), (d) => (S.travel = d));
  subSales();
  subHours();
  setTab(S.tab);
}
function subSales() {
  S.sales = null;
  listen("sales", fdoc("sales", String(S.year)), (d) => (S.sales = d));
}
function subHours() {
  const key = ymKey(S.hy, S.hm);
  for (const h of HTABS) {
    S.hd[h] = null;
    listen(h, fdoc(h, key), (d) => { S.hd[h] = d; maybeAutofill(h, key, d); });
  }
  ensureHolidays(S.hy).then(render);
}

// 기본값 자동 채우기: 각 달을 처음 열 때 '주간' 칸이 비어 있는 날을
// 월~토 8시간, 일요일·공휴일 12시간으로 채움. 한 번 채운 달은 다시 채우지 않음(수정·삭제한 값 유지)
const AUTOFILL_FROM = "2026-12";
const filling = new Set();
async function maybeAutofill(h, key, data) {
  if (key < AUTOFILL_FROM || data?.autofilled || filling.has(h + key)) return;
  filling.add(h + key);
  try {
    const [y, m] = key.split("-").map(Number);
    await ensureHolidays(y);
    const parts = data?.parts || S.hdef[h]?.parts || [];
    const pi = Math.max(0, parts.indexOf("주간"));
    const days = data?.days || {};
    const patch = {};
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
      const cur = days[d] || [];
      if (has(cur[pi])) continue;
      const arr = [0, 1, 2].map((i) => (has(cur[i]) ? cur[i] : null));
      arr[pi] = isOffDay(y, m, d) ? 12 : 8;
      patch[d] = arr;
    }
    await setDoc(fdoc(h, key), { days: patch, autofilled: true, updatedAt: serverTimestamp() }, { merge: true });
  } catch (e) {
    console.error(e);
  } finally {
    filling.delete(h + key);
  }
}
function showFamilyLink() {
  openDialog({
    title: "가족 링크",
    fields: [{ name: "link", label: "이 링크를 가족에게만 보내 주세요. 링크를 연 사람은 누구나 보고 쓸 수 있어요.", value: familyLink(), type: "textarea", rows: 4 }],
    onSave: async () => {
      try { await navigator.clipboard.writeText(familyLink()); } catch { /* 복사 실패 시 직접 복사 */ }
    },
    saveLabel: "복사하기",
    savedMsg: "링크를 복사했어요",
  });
}

function setTab(tab) {
  S.tab = tab;
  store.set("tab", tab);
  document.querySelectorAll(".bottom-nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  render();
  window.scrollTo(0, 0);
}
function render() {
  if (!user) return;
  try {
    ({ sales: renderSales, hours: renderHours, hours2: renderHours, travel: renderTravel })[S.tab]();
  } catch (e) {
    console.error(e);
    window.showAppError?.(`${S.tab} 화면 오류: ${e.message}`);
  }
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
    extra: [{ label: "🔗 가족 링크", onClick: showFamilyLink }],
  });
}

/* ================= ② 근무시간 1·2 (서로 따로 저장) ================= */
function hoursConf() {
  const d = S.hd[HT()] || {}, def = S.hdef[HT()] || {};
  const total = d.total ?? def.total ?? 0;
  // 파트별 총 시간: 따로 정하지 않으면 이번 달 총 시간을 그대로 씀
  const partTotals = d.partTotals || def.partTotals || [null, null, null];
  return {
    total,
    parts: d.parts || def.parts || ["파트1", "파트2", "파트3"],
    partTotals,
    partBase: [0, 1, 2].map((i) => (has(partTotals[i]) ? partTotals[i] : total)),
  };
}
function renderHours() {
  const { total, parts } = hoursConf();
  const days = S.hd[HT()]?.days || {};
  const last = new Date(S.hy, S.hm, 0).getDate();
  setHeader(`${S.hy}년 ${S.hm}월`, true);
  $("#period").title = HNAME();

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
    const off = wd === 0 || isHoliday(S.hy, S.hm, d);
    const cls = ["click", off ? "sun" : wd === 6 ? "sat" : "", isToday ? "today" : ""].join(" ");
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
  // 표 안에서만 스크롤 → 위쪽(달·카드·표 머리줄)은 고정. 다시 그려도 스크롤 위치 유지
  const k = `${HT()}-${S.hy}-${S.hm}`;
  const old = $("#content .table-wrap.scroll-y");
  const keep = old && old.dataset.k === k ? [old.scrollTop, old.scrollLeft] : null;
  const wrap = el("div", "table-wrap scroll-y");
  wrap.dataset.k = k;
  wrap.append(table);

  setCards([
    [HNAME(), total ? `${hrs(total)}시간` : "⚙에서 설정"],
    ["일한 시간", `${hrs(cum)}시간`],
    ["남은 시간", `${hrs(total - cum)}시간`, total - cum < 0],
  ]);
  $("#cards .card span")?.classList.add("name");
  $("#content").replaceChildren(wrap);
  fitScroll();
  if (keep) [wrap.scrollTop, wrap.scrollLeft] = keep;
}
// 표 높이를 화면에 맞춤 (아래 탭·안내문 자리만큼 뺌)
function fitScroll() {
  const wrap = $("#content .table-wrap.scroll-y");
  if (!wrap) return;
  const hint = $(".hint");
  const hintH = hint ? hint.offsetHeight + parseFloat(getComputedStyle(hint).marginTop || 0) : 0;
  const padB = parseFloat(getComputedStyle($("#app")).paddingBottom || 0);
  const top = wrap.getBoundingClientRect().top + window.scrollY;
  wrap.style.maxHeight = `${Math.max(220, window.innerHeight - top - hintH - padB - 4)}px`;
}
window.addEventListener("resize", fitScroll);
function editHoursDay(d, wd) {
  const { total, parts, partTotals } = hoursConf();
  const v = S.hd[HT()]?.days?.[d] || [];
  openDialog({
    title: `${HNAME()} · ${S.hm}월 ${d}일 (${WEEK[wd]})`,
    fields: [{ row: parts.map((p, i) => ({ name: `p${i}`, label: p, value: v[i], hours: true, placeholder: "0" })) }],
    onSave: (x) => {
      const arr = [0, 1, 2].map((i) => parseHours(x[`p${i}`]));
      const key = ymKey(S.hy, S.hm);
      return save([HT(), key], { total, parts, partTotals, days: { [d]: arr.some(has) ? arr : deleteField() } });
    },
    extra: v.some(has)
      ? [{ label: "지우기", cls: "danger", onClick: () => save([HT(), ymKey(S.hy, S.hm)], { days: { [d]: deleteField() } }) }]
      : [],
  });
}
function hoursSettings() {
  const { total, parts, partTotals } = hoursConf();
  openDialog({
    title: `${HNAME()} · ${S.hy}년 ${S.hm}월 설정`,
    fields: [
      { name: "total", label: "이번 달 총 시간 (여기서 빼 나감)", value: total, hours: true },
      { row: [0, 1, 2].map((i) => ({ name: `p${i}`, label: `파트 ${i + 1} 이름`, value: parts[i] })) },
    ],
    onSave: async (v) => {
      const c = {
        total: parseHours(v.total) || 0,
        parts: [v.p0.trim() || "파트1", v.p1.trim() || "파트2", v.p2.trim() || "파트3"],
        partTotals,
      };
      await save([HT(), ymKey(S.hy, S.hm)], c);
      await save(["settings", HT()], c); // 다음 달의 기본값
    },
    extra: [{ label: "🔗 가족 링크", onClick: showFamilyLink }],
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
    extra: [{ label: "🔗 가족 링크", onClick: showFamilyLink }],
  });
}

/* ================= 이벤트 ================= */
function bindEvents() {
  $("#key-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const k = extractKey($("#key-input").value);
    if (!k) { $("#key-error").textContent = "링크를 다시 확인해 주세요. 받은 링크 전체를 붙여 넣으면 됩니다."; return; }
    $("#key-error").textContent = "";
    history.replaceState(null, "", `#k=${k}`);
    openFamily();
  });
  document.querySelectorAll(".bottom-nav button").forEach((b) =>
    b.addEventListener("click", () => setTab(b.dataset.tab)));
  const step = (dir) => {
    if (S.tab === "sales") { S.year += dir; subSales(); }
    else if (HTABS.includes(S.tab)) {
      S.hm += dir;
      if (S.hm < 1) { S.hm = 12; S.hy--; }
      if (S.hm > 12) { S.hm = 1; S.hy++; }
      subHours();
    }
    render();
  };
  // 제목(연도/월)을 누르면 이번 달로 돌아오기
  $("#period").addEventListener("click", () => {
    S.year = today.getFullYear(); S.hy = today.getFullYear(); S.hm = today.getMonth() + 1;
    subSales(); subHours(); render();
  });
  $("#prev").addEventListener("click", () => step(-1));
  $("#next").addEventListener("click", () => step(1));
  $("#settings-btn").addEventListener("click", () =>
    ({ sales: salesSettings, hours: hoursSettings, hours2: hoursSettings, travel: travelSettings })[S.tab]());
  $("#dlg").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
}
