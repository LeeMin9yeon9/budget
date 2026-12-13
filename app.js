import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc, setDoc,
  query, where, orderBy, onSnapshot, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

/* ---------- 분류 (원하는 대로 수정하세요) ---------- */
const CATEGORIES = {
  expense: [
    ["식비", "🍚"], ["외식·배달", "🍔"], ["생활용품", "🧻"], ["주거·관리비", "🏠"],
    ["교통·차량", "🚗"], ["통신", "📱"], ["의료·건강", "💊"], ["교육", "📚"],
    ["문화·여가", "🎬"], ["의류·미용", "👕"], ["경조사·선물", "🎁"], ["기타", "📦"],
  ],
  income: [
    ["월급", "💼"], ["부수입", "💰"], ["용돈", "🧧"], ["이자·투자", "📈"], ["기타 수입", "➕"],
  ],
};
const ICON = Object.fromEntries([...CATEGORIES.expense, ...CATEGORIES.income]);

/* ---------- 도우미 ---------- */
const $ = (s) => document.querySelector(s);
const won = (n) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const pad = (n) => String(n).padStart(2, "0");
const ym = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const digits = (s) => String(s).replace(/\D/g, "").slice(0, 10);
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const fmtDay = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return `${m}월 ${d}일 (${WEEK[new Date(y, m - 1, d).getDay()]})`;
};
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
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
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}
function formatAmountInput(input) {
  input.addEventListener("input", () => {
    const v = digits(input.value);
    input.value = v ? Number(v).toLocaleString("ko-KR") : "";
  });
}

/* ---------- 상태 ---------- */
let auth, db, user;
let month = new Date(); month.setDate(1);
let txs = [];
let budget = 0;
let unsubTx = null, unsubBudget = null;
let editingId = null;
let activeTab = "list";

/* ---------- 시작 ---------- */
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

/* ---------- 로그인 ---------- */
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
  const msg = e.code === "auth/unauthorized-domain"
    ? "이 주소가 Firebase 승인된 도메인에 없습니다. README의 6단계를 확인하세요."
    : `로그인 실패: ${e.message || e.code}`;
  $("#login-error").textContent = msg;
}
async function handleDbError(e) {
  console.error(e);
  if (!auth.currentUser) return; // 로그아웃 도중 발생한 오류는 무시
  if (e.code === "permission-denied") {
    const email = user?.email || "";
    await signOut(auth);
    $("#login-error").textContent =
      `${email} 계정은 가계부 사용 권한이 없습니다. 관리자에게 이메일 등록을 요청하세요.`;
  } else {
    toast(`오류: ${e.message || e.code}`);
  }
}

function startApp() {
  show("#app");
  $("#user-info").textContent = `로그인: ${user.displayName || ""} (${user.email})`;
  subscribeMonth();
  unsubBudget?.();
  unsubBudget = onSnapshot(doc(db, "settings", "budget"), (snap) => {
    budget = snap.exists() ? Number(snap.data().amount) || 0 : 0;
    renderSummary();
  }, handleDbError);
}
function stopApp() {
  unsubTx?.(); unsubBudget?.();
  unsubTx = unsubBudget = null;
  txs = [];
  show("#login-screen");
}

/* ---------- 데이터 구독 ---------- */
function subscribeMonth() {
  unsubTx?.();
  const key = ym(month);
  $("#month-label").textContent = `${month.getFullYear()}년 ${month.getMonth() + 1}월`;
  txs = [];
  render();
  const q = query(
    collection(db, "transactions"),
    where("date", ">=", `${key}-01`),
    where("date", "<=", `${key}-31`),
    orderBy("date", "desc"),
  );
  unsubTx = onSnapshot(q, (snap) => {
    txs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    txs.sort((a, b) => b.date.localeCompare(a.date)
      || (b.createdAt?.toMillis?.() ?? Date.now()) - (a.createdAt?.toMillis?.() ?? Date.now()));
    render();
  }, handleDbError);
}

/* ---------- 화면 그리기 ---------- */
function totals(list) {
  let income = 0, expense = 0;
  for (const t of list) t.type === "income" ? (income += t.amount) : (expense += t.amount);
  return { income, expense };
}
function render() {
  renderSummary();
  renderList();
  renderStats();
}
function renderSummary() {
  const { income, expense } = totals(txs);
  $("#sum-income").textContent = won(income);
  $("#sum-expense").textContent = won(expense);
  const bal = $("#sum-balance");
  bal.textContent = won(income - expense);
  bal.className = income - expense < 0 ? "expense" : "";

  const box = $("#budget-box");
  box.classList.toggle("hidden", !budget);
  if (budget) {
    const ratio = expense / budget;
    const left = budget - expense;
    $("#budget-text").textContent = left >= 0
      ? `${won(left)} 남음 (${Math.round(ratio * 100)}%)`
      : `${won(-left)} 초과!`;
    $("#budget-bar").style.width = `${Math.min(ratio, 1) * 100}%`;
    box.querySelector(".bar").classList.toggle("over", ratio > 1);
  }
}

function renderList() {
  const c = $("#tab-list");
  c.replaceChildren();
  if (!txs.length) {
    c.append(el("div", "empty", "이번 달 내역이 없어요.\n아래 + 버튼으로 추가해 보세요."));
    c.firstChild.style.whiteSpace = "pre-line";
    return;
  }
  const groups = new Map();
  for (const t of txs) {
    if (!groups.has(t.date)) groups.set(t.date, []);
    groups.get(t.date).push(t);
  }
  for (const [date, items] of groups) {
    const day = el("div", "day");
    const { income, expense } = totals(items);
    const head = el("div", "day-head");
    const sums = [];
    if (income) sums.push(`+${won(income)}`);
    if (expense) sums.push(`-${won(expense)}`);
    head.append(el("span", "", fmtDay(date)), el("span", "", sums.join("  ")));
    day.append(head);
    for (const t of items) {
      const b = el("button", "item");
      b.type = "button";
      const info = el("span", "info");
      info.append(
        el("span", "memo", t.memo || t.category),
        el("span", "meta", [t.memo ? t.category : null, t.userName].filter(Boolean).join(" · ")),
      );
      b.append(
        el("span", "emoji", ICON[t.category] || "•"),
        info,
        el("span", `amt ${t.type}`, `${t.type === "income" ? "+" : "-"}${won(t.amount)}`),
      );
      b.addEventListener("click", () => openEntry(t));
      day.append(b);
    }
    c.append(day);
  }
}

function barRows(box, map, total, color) {
  const rows = [...map.entries()].sort((a, b) => b[1] - a[1]);
  for (const [name, amt] of rows) {
    const row = el("div", "stat-row");
    const label = el("div", "stat-label");
    const left = el("span", "", `${ICON[name] || ""} ${name}`);
    left.append(el("span", "pct", `${Math.round((amt / total) * 100)}%`));
    label.append(left, el("span", "", won(amt)));
    const bar = el("div", "bar");
    const fill = el("div");
    fill.style.width = `${(amt / rows[0][1]) * 100}%`;
    fill.style.background = color;
    bar.append(fill);
    row.append(label, bar);
    box.append(row);
  }
}
function renderStats() {
  const c = $("#tab-stats");
  c.replaceChildren();
  if (!txs.length) {
    c.append(el("div", "empty", "통계를 낼 내역이 없어요."));
    return;
  }
  const { income, expense } = totals(txs);
  const byCat = { income: new Map(), expense: new Map() };
  const byPerson = new Map();
  for (const t of txs) {
    const m = byCat[t.type];
    m.set(t.category, (m.get(t.category) || 0) + t.amount);
    const name = t.userName || "알 수 없음";
    const p = byPerson.get(name) || { income: 0, expense: 0 };
    p[t.type] += t.amount;
    byPerson.set(name, p);
  }
  if (expense) {
    const box = el("div", "stat-box");
    box.append(el("h3", "", `분류별 지출 · ${won(expense)}`));
    barRows(box, byCat.expense, expense, "var(--expense)");
    c.append(box);
  }
  if (income) {
    const box = el("div", "stat-box");
    box.append(el("h3", "", `분류별 수입 · ${won(income)}`));
    barRows(box, byCat.income, income, "var(--income)");
    c.append(box);
  }
  const box = el("div", "stat-box");
  box.append(el("h3", "", "가족별 기록"));
  for (const [name, p] of byPerson) {
    const row = el("div", "person");
    const vals = el("span", "vals");
    if (p.income) vals.append(el("span", "income", `+${won(p.income)}`));
    if (p.expense) vals.append(el("span", "expense", `-${won(p.expense)}`));
    row.append(el("span", "", name), vals);
    box.append(row);
  }
  c.append(box);
}

/* ---------- 입력 / 수정 ---------- */
function fillCategories(type, selected) {
  const sel = $("#entry-form").category;
  sel.replaceChildren();
  for (const [name, icon] of CATEGORIES[type]) {
    const o = el("option", "", `${icon} ${name}`);
    o.value = name;
    sel.append(o);
  }
  if (selected) {
    if (![...sel.options].some((o) => o.value === selected)) {
      const o = el("option", "", selected);
      o.value = selected;
      sel.append(o);
    }
    sel.value = selected;
  }
}
function openEntry(t) {
  const f = $("#entry-form");
  editingId = t?.id || null;
  $("#entry-title").textContent = t ? "내역 수정" : "내역 추가";
  $("#delete-btn").classList.toggle("hidden", !t);
  const type = t?.type || "expense";
  f.type.value = type;
  fillCategories(type, t?.category);
  f.amount.value = t ? t.amount.toLocaleString("ko-KR") : "";
  f.date.value = t?.date || (ym(month) === ym(new Date()) ? todayStr() : `${ym(month)}-01`);
  f.memo.value = t?.memo || "";
  $("#entry-dialog").showModal();
  if (!t) f.amount.focus();
}
async function saveEntry(e) {
  e.preventDefault();
  const f = e.target;
  const amount = Number(digits(f.amount.value));
  if (!amount) { alert("금액을 입력하세요"); f.amount.focus(); return; }
  const data = {
    type: f.type.value,
    amount,
    category: f.category.value,
    date: f.date.value,
    memo: f.memo.value.trim(),
  };
  $("#entry-dialog").close();
  try {
    if (editingId) {
      await updateDoc(doc(db, "transactions", editingId), { ...data, updatedAt: serverTimestamp() });
      toast("수정했어요");
    } else {
      await addDoc(collection(db, "transactions"), {
        ...data,
        uid: user.uid,
        userName: user.displayName || user.email,
        createdAt: serverTimestamp(),
      });
      const [y, m] = data.date.split("-").map(Number);
      toast(data.date.startsWith(ym(month)) ? "저장했어요" : `${y}년 ${m}월에 저장했어요`);
    }
  } catch (err) { handleDbError(err); }
}
async function deleteEntry() {
  if (!editingId || !confirm("이 내역을 삭제할까요?")) return;
  $("#entry-dialog").close();
  try {
    await deleteDoc(doc(db, "transactions", editingId));
    toast("삭제했어요");
  } catch (err) { handleDbError(err); }
}

/* ---------- 설정 ---------- */
function openSettings() {
  const f = $("#settings-form");
  f.budget.value = budget ? budget.toLocaleString("ko-KR") : "";
  $("#settings-dialog").showModal();
}
async function saveSettings(e) {
  e.preventDefault();
  const amount = Number(digits(e.target.budget.value)) || 0;
  $("#settings-dialog").close();
  try {
    await setDoc(doc(db, "settings", "budget"), { amount, updatedAt: serverTimestamp() });
    toast("설정을 저장했어요");
  } catch (err) { handleDbError(err); }
}

/* ---------- 이벤트 ---------- */
function bindEvents() {
  $("#login-btn").addEventListener("click", login);
  $("#prev-month").addEventListener("click", () => { month.setMonth(month.getMonth() - 1); subscribeMonth(); });
  $("#next-month").addEventListener("click", () => { month.setMonth(month.getMonth() + 1); subscribeMonth(); });
  $("#add-btn").addEventListener("click", () => openEntry(null));
  $("#settings-btn").addEventListener("click", openSettings);

  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => {
      activeTab = tab.dataset.tab;
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      $("#tab-list").classList.toggle("hidden", activeTab !== "list");
      $("#tab-stats").classList.toggle("hidden", activeTab !== "stats");
    });
  }

  const f = $("#entry-form");
  formatAmountInput(f.amount);
  formatAmountInput($("#settings-form").budget);
  for (const r of f.querySelectorAll('input[name="type"]')) {
    r.addEventListener("change", () => fillCategories(f.type.value));
  }
  f.addEventListener("submit", saveEntry);
  $("#cancel-btn").addEventListener("click", () => $("#entry-dialog").close());
  $("#delete-btn").addEventListener("click", deleteEntry);

  $("#settings-form").addEventListener("submit", saveSettings);
  $("#settings-cancel").addEventListener("click", () => $("#settings-dialog").close());
  $("#logout-btn").addEventListener("click", async () => {
    $("#settings-dialog").close();
    stopApp();
    await signOut(auth);
  });

  // 시트 바깥(배경) 누르면 닫기
  for (const d of document.querySelectorAll("dialog")) {
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  }
}
