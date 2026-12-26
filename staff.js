// 운영자 창 (index.html 안의 "🔑 운영자" 창)
// - 손님 화면(app.js)이 "운영자" 버튼을 눌렀을 때만 이 파일을 불러와요
// - 부스 계정(artlab)    → 내 부스 상태 버튼 4개
// - 행사부 계정(admin)   → 손님 화면 맨 위에 뜨는 공지 한 줄 쓰기
import {
  firebaseConfig, TEST_MODE, STATES, STALE_MS, NOTICE_MAX, SOLDOUT_MAX, EVENT_STATES, isEvent, shownState, stateLabel, ro
} from "./config.js?v=10";

const EMAIL_DOMAIN = "@festival.local";      // 계정 이메일: artlab@festival.local
const ADMIN_ID = "admin";                    // 행사부 계정: admin@festival.local
const NOTICE_KEY = "_notice";                // 상태 문서 안의 공지 칸 이름
const PERF_KEY = "_perf";                    // 상태 문서 안의 공연 지연 칸 이름
const WARN_MS = STALE_MS - 5 * 60 * 1000;    // 25분 지나면 "눌러 주세요" 알림
const TEST_KEY = "festival-test-writes";     // 테스트 모드에서 고객 화면과 공유하는 저장소
const SDK = "https://www.gstatic.com/firebasejs/10.14.1/";
const $ = (id) => document.getElementById(id);
const BASE_TITLE = document.title;
const STAFF_FLAG = "festival-staff";         // 로그인해 둔 기기 표시 (다음에 열 때 운영자 버튼 바로 보이게)

let fb = null;         // Firebase 함수 모음 (테스트 모드에서는 안 불러옴)
let boothId = null;    // 로그인한 계정 ID (booth07 또는 admin)
let booths = [];
let busy = false;
let lastSavedAt = 0;   // 내 부스를 마지막으로 업데이트한 시각 (ms)
let currentState = null;
let all = {};          // 상태 문서 전체 (행사부 화면용, 손님 화면이 30초마다 읽은 값을 같이 써요 → 추가 읽기 없음)
let adminOpen = null;  // 행사부 화면에서 펼친 부스
const SAVE_TIMEOUT_MS = 10000; // 10초 안에 저장이 안 끝나면 "연결이 느려요" 안내
const boothOf = (id) => booths.find((x) => x.id === id);

// 대회 부스(e스포츠 대회)면 버튼을 "시작 전 · 진행 중 · 종료" 3개로, 아니면 원래 4개로
function setButtons(b) {
  const ev = isEvent(b);
  document.querySelectorAll(".big-buttons button").forEach((btn) => {
    const k = btn.dataset.state;
    if (!btn.dataset.orig) btn.dataset.orig = btn.innerHTML;
    btn.hidden = ev && !EVENT_STATES[k];
    btn.innerHTML = ev && EVENT_STATES[k] ? `<b>${EVENT_STATES[k].label}</b><small>${EVENT_STATES[k].hint}</small>` : btn.dataset.orig;
    btn.style.order = ev && k === "some" ? "-1" : "";          // 시작 전 → 진행 중 → 종료 순서
    btn.style.gridColumn = ev && k === "closed" ? "1 / -1" : ""; // 종료는 한 줄 전체
  });
  document.querySelector(".soldout-box").hidden = ev; // 대회는 품절 칸이 필요 없어요
}

// ---------- 화면 전환 ----------
function showLogin(msg = "") {
  boothId = null;
  $("staffLoading").hidden = true;
  $("boothView").hidden = true;
  $("adminView").hidden = true;
  $("loginView").hidden = false;
  $("loginMsg").textContent = msg;
  $("loginBtn").disabled = false;
  try { localStorage.removeItem(STAFF_FLAG); } catch {}
  renderReminder();
}

// data = 상태 문서 전체 { booth01: {state, updatedAt(ms)}, _notice: {text, updatedAt}, ... }
function showMain(id, data = {}) {
  boothId = id;
  all = data;
  $("staffLoading").hidden = true;
  try { localStorage.setItem(STAFF_FLAG, "1"); } catch {}
  $("loginView").hidden = true;
  if (id === ADMIN_ID) {
    $("adminView").hidden = false;
    $("boothView").hidden = true;
    showNotice(data[NOTICE_KEY]);
    showDelay(data[PERF_KEY]);
    renderAdmin();
    renderReminder();
    return;
  }
  const b = boothOf(id);
  $("boothName").textContent = b ? b.name : id + " (booths.json에 없음)";
  setButtons(b);
  $("adminView").hidden = true;
  $("boothView").hidden = false;
  $("result").textContent = "";
  markCurrent(data[id]?.state);
  $("soldoutInput").value = data[id]?.soldout || "";
  $("soldoutResult").textContent = "";
  lastSavedAt = data[id]?.updatedAt || 0;
  renderReminder();
}

function markCurrent(state) {
  currentState = state;
  const b = boothOf(boothId);
  document.querySelectorAll(".big-buttons button").forEach((btn) =>
    btn.classList.toggle("on", btn.dataset.state === shownState(b, state)));
  $("current").textContent = STATES[state] ? "지금 상태: " + stateLabel(b, state) : "아직 입력한 상태가 없어요";
}

// 마지막 업데이트 후 25분이 지나면 노란 알림 (+ 손님 화면 오른쪽 아래 버튼에도 표시)
function renderReminder() {
  const box = $("reminder");
  const fab = $("staffFab");
  document.body.classList.toggle("has-fab", !!boothId);
  document.body.classList.toggle("is-admin", boothId === ADMIN_ID); // 행사부 폰은 손님 화면이 쉬지 않고 새로고침해요
  if (fab) fab.hidden = !boothId;
  if (!boothId || boothId === ADMIN_ID) {
    box.hidden = true;
    document.title = BASE_TITLE;
    if (fab) { fab.className = "staff-fab"; fab.textContent = "📢 공지 쓰기"; }
    return;
  }
  const min = Math.floor((Date.now() - lastSavedAt) / 60000);
  const b = boothOf(boothId);
  const ev = isEvent(b);
  const closed = currentState === "closed"; // 마감은 다시 누르지 않아도 돼요
  // 대회 부스는 한참 그대로일 수 있어서 "눌러 주세요" 알림은 한 번도 안 눌렀을 때만
  const late = !closed && (!lastSavedAt || (!ev && Date.now() - lastSavedAt > WARN_MS));
  box.hidden = false;
  box.classList.toggle("late", late);
  box.innerHTML = closed
    ? (ev ? "종료 상태예요. 손님 화면에도 계속 종료로 보여요.<br>다시 시작하면 버튼을 눌러 주세요."
          : "마감 상태예요. 손님 화면에도 계속 마감으로 보여요.<br>다시 열면 버튼을 눌러 주세요.")
    : !lastSavedAt
    ? "⏰ <b>아직 한 번도 누르지 않았어요.</b><br>지금 상황 버튼을 눌러 주세요."
    : late
      ? `⏰ <b>마지막 업데이트 ${min}분 전</b><br>곧 손님 화면에 “정보 오래됨”으로 보여요. 상황이 그대로여도 한 번 눌러 주세요.`
      : `마지막 업데이트 <b>${min < 1 ? "방금" : min + "분 전"}</b>`;
  document.title = (late ? "⏰ " : "") + BASE_TITLE; // 탭 제목으로도 알림
  if (fab) {
    fab.className = "staff-fab" + (late ? " late" : "");
    fab.textContent = (late ? "⏰ 상태 눌러 주세요" : "✏️ 내 부스") + " · " + (stateLabel(b, currentState) || "입력 전");
  }
}

// 저장하면 손님 화면에도 바로 반영 (다시 읽지 않아요 = 읽기 0회)
function tellPage(key, value, close) {
  dispatchEvent(new CustomEvent("staff-saved", { detail: { key, value: { ...value, updatedAt: Date.now() }, close } }));
}

// 행사부 공지 칸
function showNotice(n) {
  const text = (n && n.text) || "";
  $("noticeInput").value = text;
  $("noticeUrgent").checked = !!(n && n.urgent);
  $("noticeNow").textContent = text ? `지금 공지${n.urgent ? " (긴급)" : ""}: ${text}` : "지금 올라간 공지가 없어요";
  $("noticeResult").textContent = "";
  $("noticeCount").textContent = `${text.length}/${NOTICE_MAX}`;
}

// 공연 지연
function showDelay(p) {
  const delay = (p && p.delay) || 0;
  $("delayNow").textContent = delay ? `지금: ${delay}분 지연으로 보이는 중` : "지금: 시간표대로 (지연 없음)";
  document.querySelectorAll("#delayBtns button").forEach((b) => b.classList.toggle("on", Number(b.dataset.delay) === delay));
}

// 글자를 HTML로 넣기 전에 안전하게 바꾸기 (부스가 적은 품절 글자에 코드가 들어 있어도 실행되지 않게)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const agoText = (ms) => {
  const min = Math.floor((Date.now() - ms) / 60000);
  return min < 1 ? "방금" : min < 60 ? min + "분 전" : Math.floor(min / 60) + "시간 " + (min % 60) + "분 전";
};

// 행사부: 부스 19개 상태 한눈에 (오래된 부스가 위로)
function renderAdmin() {
  if (boothId !== ADMIN_ID) return;
  const now = Date.now();
  const rows = booths.map((b, i) => {
    const s = all[b.id];
    const known = s && STATES[s.state];
    // 대회 부스는 한 번도 안 눌렀을 때만 "확인 필요"
    const old = !known || (!isEvent(b) && s.state !== "closed" && now - s.updatedAt > STALE_MS);
    return { b, s: known ? s : null, old, i };
  }).sort((x, y) => (y.old - x.old) || (x.i - y.i));
  const oldCount = rows.filter((r) => r.old).length;
  $("adminBooths").innerHTML =
    `<li class="ab-sum">${oldCount ? `⚠ 확인이 필요한 부스 <b>${oldCount}곳</b>` : "✅ 모든 부스가 30분 안에 업데이트했어요"}</li>` +
    rows.map(({ b, s, old }) => `<li class="${old ? "old" : ""}${adminOpen === b.id ? " open" : ""}">
      <button type="button" class="ab-head" data-id="${esc(b.id)}">
        <span class="ab-name">${old ? "⚠ " : ""}${esc(b.name)}</span>
        <span class="ab-st ${s ? "st-" + shownState(b, s.state) : ""}">${s ? stateLabel(b, s.state) : "입력 전"}</span>
        <small>${s ? agoText(s.updatedAt) : "한 번도 안 누름"}${s && s.soldout ? " · 품절: " + esc(s.soldout) : ""}</small>
      </button>
      ${adminOpen === b.id ? `<div class="ab-btns">${(isEvent(b) ? ["some", "free", "closed"] : Object.keys(STATES)).map((k) =>
        `<button type="button" class="st-${k}${s && shownState(b, s.state) === k ? " on" : ""}" data-admin-state="${k}" data-id="${esc(b.id)}">${stateLabel(b, k)}</button>`).join("")}</div>` : ""}
    </li>`).join("");
}

// 저장 결과를 화면 아래 글자로
function say(id, text, kind = "") {
  $(id).className = "result small" + (kind ? " " + kind : "");
  $(id).textContent = text;
}

const idFromEmail = (email) => String(email || "").split("@")[0];

// ---------- 테스트 모드 (Firebase 없이) ----------
const testApi = {
  async login(email) {
    const id = idFromEmail(email);
    localStorage.setItem("festival-test-login", id);
    showMain(id, readTest());
  },
  async logout() { localStorage.removeItem("festival-test-login"); showLogin(); },
  async save(key, value) {
    const all = readTest();
    all[key] = { ...all[key], ...value, updatedAt: Date.now() }; // 실제 Firestore(merge)처럼 칸 안의 다른 값은 그대로
    localStorage.setItem(TEST_KEY, JSON.stringify(all));
    await new Promise((r) => setTimeout(r, 400)); // 저장하는 척
  },
  restore() {
    const id = localStorage.getItem("festival-test-login");
    id ? showMain(id, readTest()) : showLogin();
  }
};
function readTest() {
  try { return JSON.parse(localStorage.getItem(TEST_KEY)) || {}; } catch { return {}; }
}

// ---------- 실제 모드 (Firebase) ----------
const realApi = {
  async login(email, password) {
    await fb.signInWithEmailAndPassword(fb.auth, email, password);
    // 화면 전환은 onAuthStateChanged가 해요
  },
  async logout() { await fb.signOut(fb.auth); },
  async save(key, value) {
    // 문서 1개(festival/status) 안에서 내 칸만 바꿔요 (= 쓰기 1회)
    await fb.setDoc(fb.statusRef, {
      [key]: { ...value, updatedAt: fb.serverTimestamp() }
    }, { merge: true });
  },
  async restore() {
    fb.onAuthStateChanged(fb.auth, async (user) => {
      if (!user) return showLogin();
      const data = {};
      try { // 로그인할 때 1번만 읽기
        const snap = await fb.getDoc(fb.statusRef);
        if (snap.exists()) {
          for (const [k, v] of Object.entries(snap.data())) {
            data[k] = { ...v, updatedAt: v.updatedAt?.toMillis?.() || 0 };
          }
        }
      } catch (e) { console.warn(e); }
      showMain(idFromEmail(user.email), data);
    });
  }
};

async function loadFirebase() {
  const [{ initializeApp }, authMod, fsMod] = await Promise.all([
    import(SDK + "firebase-app.js"),
    import(SDK + "firebase-auth.js"),
    import(SDK + "firebase-firestore.js")
  ]);
  const app = initializeApp(firebaseConfig);
  const db = fsMod.getFirestore(app);
  return {
    auth: authMod.getAuth(app),
    signInWithEmailAndPassword: authMod.signInWithEmailAndPassword,
    signOut: authMod.signOut,
    onAuthStateChanged: authMod.onAuthStateChanged,
    statusRef: fsMod.doc(db, "festival", "status"),
    setDoc: fsMod.setDoc,
    getDoc: fsMod.getDoc,
    serverTimestamp: fsMod.serverTimestamp
  };
}

// 저장이 너무 오래 걸리면 기다리지 않고 안내 (와이파이가 끊겼을 때 "저장 중…"에서 멈추지 않게)
function withTimeout(promise) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject({ code: "timeout" }), SAVE_TIMEOUT_MS))
  ]);
}

// 오류를 한국어로
function errorText(e) {
  const code = (e && e.code) || "";
  if (code === "timeout") return "연결이 느려서 저장이 안 됐을 수 있어요. 와이파이를 확인하고(안 되면 데이터로) 다시 눌러 주세요.";
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found") || code.includes("invalid-email"))
    return "아이디 또는 비밀번호가 틀렸어요.";
  if (code.includes("too-many-requests")) return "너무 많이 시도했어요. 잠시 후 다시 해 주세요.";
  if (code.includes("network")) return "인터넷 연결을 확인해 주세요.";
  if (code.includes("permission-denied")) return "저장이 거절됐어요. 2~3초 뒤 다시 눌러 보고, 계속 안 되면 학생회(행사부)에 알려 주세요.";
  return "문제가 생겼어요. 다시 시도해 주세요. (" + (code || e.message) + ")";
}

// ---------- 시작 ----------
async function start() {
  $("testBadge").hidden = !TEST_MODE;
  try {
    booths = await (await fetch("booths.json", { cache: "no-cache" })).json();
  } catch (e) { console.warn(e); }

  let api = testApi;
  if (!TEST_MODE) {
    try { fb = await loadFirebase(); api = realApi; }
    catch (e) {
      console.warn(e);
      // 로그인 버튼을 누르면 페이지를 다시 열어서 한 번 더 시도해요 (#staff → 운영자 창이 바로 열림)
      $("loginView").addEventListener("submit", (ev) => { ev.preventDefault(); location.hash = "#staff"; location.reload(); });
      $("loginBtn").textContent = "다시 시도";
      $("email").required = $("password").required = false;
      return showLogin("로그인 프로그램을 불러오지 못했어요. 와이파이를 확인하고(안 되면 데이터로) 아래 버튼을 눌러 주세요.");
    }
  }

  $("loginView").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    let email = $("email").value.trim().toLowerCase();
    if (!email.includes("@")) email += EMAIL_DOMAIN; // "artlab"만 써도 되게
    $("loginBtn").disabled = true;
    $("loginMsg").textContent = "로그인 중…";
    try { await api.login(email, $("password").value); $("password").value = ""; }
    catch (e) { console.warn(e); showLogin(errorText(e)); }
  });

  // 부스 상태 버튼
  document.querySelectorAll(".big-buttons button").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      const state = btn.dataset.state;
      const btns = document.querySelectorAll(".big-buttons button");
      btns.forEach((b) => (b.disabled = true));
      $("result").className = "result";
      $("result").textContent = "저장 중…";
      try {
        // 마감을 누르면 일부 품절 글자도 지워요 (다시 열었을 때 옛 품절이 다시 뜨지 않게)
        const value = state === "closed" ? { state, soldout: "" } : { state };
        await withTimeout(api.save(boothId, value));
        markCurrent(state);
        if (state === "closed") $("soldoutInput").value = "";
        lastSavedAt = Date.now();
        renderReminder();
        $("result").className = "result ok";
        $("result").textContent = "반영됨 ✓ " + stateLabel(boothOf(boothId), state);
        tellPage(boothId, value, true); // 1초 뒤 창 닫고 손님 화면 보여 주기
      } catch (e) {
        console.warn(e);
        $("result").className = "result err";
        $("result").textContent = "⚠ " + errorText(e);
      } finally {
        // 3초 동안 연타 막기 (무료 쓰기 한도 보호)
        setTimeout(() => { btns.forEach((b) => (b.disabled = false)); busy = false; }, 3000);
      }
    });
  });

  // 행사부 공지 올리기 / 내리기
  $("noticeInput").maxLength = NOTICE_MAX;
  $("noticeInput").addEventListener("input", () => {
    $("noticeCount").textContent = `${$("noticeInput").value.length}/${NOTICE_MAX}`;
  });
  let noticeBusy = false;
  const saveNotice = async (text) => {
    if (noticeBusy) return;
    noticeBusy = true;
    $("noticePost").disabled = $("noticeClear").disabled = true;
    $("noticeResult").className = "result";
    $("noticeResult").textContent = "저장 중…";
    try {
      const urgent = !!text && $("noticeUrgent").checked;
      await withTimeout(api.save(NOTICE_KEY, { text, urgent }));
      showNotice({ text, urgent });
      tellPage(NOTICE_KEY, { text, urgent }, false);
      $("noticeResult").className = "result ok";
      $("noticeResult").textContent = text ? "공지 올림 ✓" : "공지 내림 ✓";
    } catch (e) {
      console.warn(e);
      $("noticeResult").className = "result err";
      $("noticeResult").textContent = "⚠ " + errorText(e);
    } finally {
      setTimeout(() => { noticeBusy = false; $("noticePost").disabled = $("noticeClear").disabled = false; }, 3000);
    }
  };
  $("noticePost").addEventListener("click", () => {
    const text = $("noticeInput").value.trim().replace(/\s+/g, " ").slice(0, NOTICE_MAX);
    if (text) saveNotice(text);
  });
  $("noticeClear").addEventListener("click", () => saveNotice(""));

  // 부스: 일부 품절 메뉴 (상태 버튼과 같은 연타 막기를 같이 써요)
  const saveSoldout = async (text) => {
    if (busy) return say("soldoutResult", "잠깐만요, 2~3초 뒤에 다시 눌러 주세요.");
    if (!currentState) return say("soldoutResult", "먼저 위의 상태 버튼을 한 번 눌러 주세요.", "err");
    busy = true;
    say("soldoutResult", "저장 중…");
    try {
      await withTimeout(api.save(boothId, { soldout: text }));
      $("soldoutInput").value = text;
      lastSavedAt = Date.now();
      renderReminder();
      say("soldoutResult", text ? "품절 표시 ✓ " + text : "품절 지움 ✓", "ok");
      tellPage(boothId, { soldout: text }, false);
    } catch (e) {
      console.warn(e);
      say("soldoutResult", "⚠ " + errorText(e), "err");
    } finally {
      setTimeout(() => { busy = false; }, 3000);
    }
  };
  $("soldoutInput").maxLength = SOLDOUT_MAX;
  $("soldoutSave").addEventListener("click", () => {
    const text = $("soldoutInput").value.trim().replace(/\s+/g, " ").slice(0, SOLDOUT_MAX);
    if (text) saveSoldout(text);
  });
  $("soldoutClear").addEventListener("click", () => saveSoldout(""));

  // 행사부: 공연 지연
  document.querySelectorAll("#delayBtns button").forEach((btn) => btn.addEventListener("click", async () => {
    if (noticeBusy) return say("delayResult", "잠깐만요, 2~3초 뒤에 다시 눌러 주세요.");
    noticeBusy = true;
    const delay = Number(btn.dataset.delay);
    say("delayResult", "저장 중…");
    try {
      await withTimeout(api.save(PERF_KEY, { delay }));
      all = { ...all, [PERF_KEY]: { delay, updatedAt: Date.now() } };
      showDelay(all[PERF_KEY]);
      say("delayResult", delay ? `${delay}분 지연으로 바꿨어요 ✓` : "정시로 바꿨어요 ✓", "ok");
      tellPage(PERF_KEY, { delay }, false);
    } catch (e) {
      console.warn(e);
      say("delayResult", "⚠ " + errorText(e), "err");
    } finally {
      setTimeout(() => { noticeBusy = false; }, 3000);
    }
  }));

  // 행사부: 부스 상태 대신 바꾸기
  $("adminBooths").addEventListener("click", async (ev) => {
    const set = ev.target.closest("[data-admin-state]");
    if (set) {
      if (busy) return say("adminResult", "잠깐만요, 2~3초 뒤에 다시 눌러 주세요.");
      busy = true;
      const id = set.dataset.id, state = set.dataset.adminState;
      const name = (boothOf(id) || {}).name || id;
      say("adminResult", "저장 중…");
      try {
        const value = state === "closed" ? { state, soldout: "" } : { state };
        await withTimeout(api.save(id, value));
        all = { ...all, [id]: { ...all[id], ...value, updatedAt: Date.now() } };
        adminOpen = null;
        renderAdmin();
        say("adminResult", `${name} → ${stateLabel(boothOf(id), state)} ✓`, "ok");
        tellPage(id, value, false);
      } catch (e) {
        console.warn(e);
        say("adminResult", "⚠ " + errorText(e), "err");
      } finally {
        setTimeout(() => { busy = false; }, 3000);
      }
      return;
    }
    const head = ev.target.closest(".ab-head");
    if (head) { adminOpen = adminOpen === head.dataset.id ? null : head.dataset.id; renderAdmin(); }
  });

  // 손님 화면이 새로 읽으면(30초마다, 부스 폰은 안 만지면 2분마다) 행사부 목록도 같이 갱신 (추가 읽기 없음)
  // 부스 폰이 2대 이상이거나 행사부가 대신 바꿨을 때도 내 화면의 "지금 상태"·알림이 맞게
  addEventListener("status-updated", (ev) => {
    all = { ...ev.detail };
    if (boothId === ADMIN_ID) {
      renderAdmin();
      showDelay(all[PERF_KEY]);
      const n = all[NOTICE_KEY];
      $("noticeNow").textContent = n && n.text ? `지금 공지${n.urgent ? " (긴급)" : ""}: ${n.text}` : "지금 올라간 공지가 없어요";
    } else if (boothId) {
      const s = all[boothId];
      if (s && STATES[s.state] && s.updatedAt > lastSavedAt) {
        lastSavedAt = s.updatedAt;
        const b = boothOf(boothId);
        // 같은 계정으로 로그인한 다른 폰(또는 행사부)이 상태를 바꿨을 때
        if (shownState(b, s.state) !== shownState(b, currentState)) {
          $("result").className = "result";
          $("result").textContent = `📱 다른 기기에서 ‘${ro(stateLabel(b, s.state)).replace(/(으로|로)$/, "’$1")} 바꿨어요`;
        }
        markCurrent(s.state);
        if (document.activeElement !== $("soldoutInput")) $("soldoutInput").value = s.soldout || "";
        renderReminder();
      }
    }
  });

  document.querySelectorAll(".logout").forEach((b) => b.addEventListener("click", () => api.logout()));

  setInterval(() => { renderReminder(); renderAdmin(); }, 30000); // "N분 전" 갱신 (읽기 없음)
  api.restore();
}

start();
