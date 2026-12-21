// 운영자 창 (index.html 안의 "🔑 운영자" 창)
// - 손님 화면(app.js)이 "운영자" 버튼을 눌렀을 때만 이 파일을 불러와요
// - 부스 계정(artlab)    → 내 부스 상태 버튼 4개
// - 행사부 계정(admin)   → 손님 화면 맨 위에 뜨는 공지 한 줄 쓰기
import { firebaseConfig, TEST_MODE, STATES, STALE_MS } from "./config.js";

const EMAIL_DOMAIN = "@festival.local";      // 계정 이메일: artlab@festival.local
const ADMIN_ID = "admin";                    // 행사부 계정: admin@festival.local
const NOTICE_KEY = "_notice";                // 상태 문서 안의 공지 칸 이름
const NOTICE_MAX = 60;                       // 공지 최대 글자 수 (firestore.rules와 같게)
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
const SAVE_TIMEOUT_MS = 10000; // 10초 안에 저장이 안 끝나면 "연결이 느려요" 안내

// ---------- 화면 전환 ----------
function showLogin(msg = "") {
  boothId = null;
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
  try { localStorage.setItem(STAFF_FLAG, "1"); } catch {}
  $("loginView").hidden = true;
  if (id === ADMIN_ID) {
    $("adminView").hidden = false;
    $("boothView").hidden = true;
    showNotice(data[NOTICE_KEY]);
    renderReminder();
    return;
  }
  const b = booths.find((x) => x.id === id);
  $("boothName").textContent = b ? b.name : id + " (booths.json에 없음)";
  $("adminView").hidden = true;
  $("boothView").hidden = false;
  $("result").textContent = "";
  markCurrent(data[id]?.state);
  lastSavedAt = data[id]?.updatedAt || 0;
  renderReminder();
}

function markCurrent(state) {
  currentState = state;
  document.querySelectorAll(".big-buttons button").forEach((btn) =>
    btn.classList.toggle("on", btn.dataset.state === state));
  $("current").textContent = STATES[state] ? "지금 상태: " + STATES[state].label : "아직 입력한 상태가 없어요";
}

// 마지막 업데이트 후 25분이 지나면 노란 알림 (+ 손님 화면 오른쪽 아래 버튼에도 표시)
function renderReminder() {
  const box = $("reminder");
  const fab = $("staffFab");
  document.body.classList.toggle("has-fab", !!boothId);
  if (fab) fab.hidden = !boothId;
  if (!boothId || boothId === ADMIN_ID) {
    box.hidden = true;
    document.title = BASE_TITLE;
    if (fab) { fab.className = "staff-fab"; fab.textContent = "📢 공지 쓰기"; }
    return;
  }
  const min = Math.floor((Date.now() - lastSavedAt) / 60000);
  const closed = currentState === "closed"; // 마감은 다시 누르지 않아도 돼요
  const late = !closed && (!lastSavedAt || Date.now() - lastSavedAt > WARN_MS);
  box.hidden = false;
  box.classList.toggle("late", late);
  box.innerHTML = closed
    ? "마감 상태예요. 손님 화면에도 계속 마감으로 보여요.<br>다시 열면 버튼을 눌러 주세요."
    : !lastSavedAt
    ? "⏰ <b>아직 한 번도 누르지 않았어요.</b><br>지금 상황 버튼을 눌러 주세요."
    : late
      ? `⏰ <b>마지막 업데이트 ${min}분 전</b><br>곧 손님 화면에 “정보 오래됨”으로 보여요. 상황이 그대로여도 한 번 눌러 주세요.`
      : `마지막 업데이트 <b>${min < 1 ? "방금" : min + "분 전"}</b>`;
  document.title = (late ? "⏰ " : "") + BASE_TITLE; // 탭 제목으로도 알림
  if (fab) {
    fab.className = "staff-fab" + (late ? " late" : "");
    fab.textContent = (late ? "⏰ 상태 눌러 주세요" : "✏️ 내 부스") + " · " + (STATES[currentState]?.label || "입력 전");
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
  $("noticeNow").textContent = text ? "지금 공지: " + text : "지금 올라간 공지가 없어요";
  $("noticeResult").textContent = "";
  $("noticeCount").textContent = `${text.length}/${NOTICE_MAX}`;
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
    all[key] = { ...value, updatedAt: Date.now() };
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
  if (code.includes("permission-denied")) return "권한이 없어요. 계정 이메일이 부스 ID와 맞는지 확인해 주세요.";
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
    catch (e) { console.warn(e); return showLogin("Firebase를 불러오지 못했어요. 인터넷 연결을 확인해 주세요."); }
  }

  $("loginView").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    let email = $("email").value.trim().toLowerCase();
    if (!email.includes("@")) email += EMAIL_DOMAIN; // "artlab"만 써도 되게
    $("loginBtn").disabled = true;
    $("loginMsg").textContent = "로그인 중…";
    try { await api.login(email, $("password").value); }
    catch (e) { console.warn(e); showLogin(errorText(e)); }
  });

  // 부스 상태 버튼
  document.querySelectorAll(".big-buttons button").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      const state = btn.dataset.state;
      const all = document.querySelectorAll(".big-buttons button");
      all.forEach((b) => (b.disabled = true));
      $("result").className = "result";
      $("result").textContent = "저장 중…";
      try {
        await withTimeout(api.save(boothId, { state }));
        markCurrent(state);
        lastSavedAt = Date.now();
        renderReminder();
        $("result").className = "result ok";
        $("result").textContent = "반영됨 ✓ " + STATES[state].label;
        tellPage(boothId, { state }, true); // 1초 뒤 창 닫고 손님 화면 보여 주기
      } catch (e) {
        console.warn(e);
        $("result").className = "result err";
        $("result").textContent = "⚠ " + errorText(e);
      } finally {
        // 3초 동안 연타 막기 (무료 쓰기 한도 보호)
        setTimeout(() => { all.forEach((b) => (b.disabled = false)); busy = false; }, 3000);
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
      await withTimeout(api.save(NOTICE_KEY, { text }));
      showNotice({ text });
      tellPage(NOTICE_KEY, { text }, false);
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
    const text = $("noticeInput").value.trim().replace(/\s+/g, " ");
    if (text) saveNotice(text);
  });
  $("noticeClear").addEventListener("click", () => saveNotice(""));

  document.querySelectorAll(".logout").forEach((b) => b.addEventListener("click", () => api.logout()));

  setInterval(renderReminder, 30000); // "N분 전" 갱신 (읽기 없음)
  api.restore();
}

start();
