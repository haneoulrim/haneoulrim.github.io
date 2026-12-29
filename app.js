// 고객용 화면 (index.html)
import {
  firebaseConfig, TEST_MODE, REFRESH_MS, COOLDOWN_MS, IDLE_STOP_MS, STALE_MS, STATES, CATEGORIES, FESTIVAL,
  isEvent, shownState, stateLabel
} from "./config.js?v=13";

const CACHE_KEY = "festival-status-v1";
const CACHE_MAX_MS = 3 * 60 * 60 * 1000; // 3시간 넘은 저장 데이터는 버려요 (전날 테스트 데이터가 축제 날 보이지 않게)
const $ = (id) => document.getElementById(id);
const ENDED = !!FESTIVAL.ended; // 축제가 끝남 → 기록용 화면 (Firestore를 읽지 않아요)

let booths = [];          // booths.json (안 바뀌는 정보)
let status = {};          // { booth01: { state, updatedAt(ms) }, ... }
let filter = "all";
const openIds = new Set(); // 펼쳐 둔 부스 카드
let view = "list";        // "list"(부스 목록) 또는 "map"(층별 배치도)
let mapData = null;       // map.json (건물 · 층 · 교실)
let roomInfo = {};        // { "1-3": { building: "1학년동", floor: "3층" }, ... }
let selectedRoom = null;  // 배치도에서 고른 교실
let query = "";           // 검색어
let sortFree = false;     // "여유 먼저" 정렬 켜짐?
let online = true;        // 마지막 읽기가 성공했는지
let savedAt = 0;          // 화면에 보이는 데이터를 받아온 시각
let lastFetchAt = 0;      // 마지막으로 읽기를 시도한 시각
let lastTouch = Date.now();
let paused = false;
let loading = false;
let lastListHTML = "";    // 마지막으로 그린 목록 (같으면 다시 안 그림 → 깜빡임·터치 놓침 방지)
let lastMapHTML = "";
// ⭐ 관심 부스 (이 폰에만 저장, 서버에는 안 보내요)
const FAV_KEY = "festival-fav";
const VISIT_KEY = "festival-visited"; // ✅ 다녀온 부스 도장 (이 폰에만 저장)
function loadSet(key) { try { return new Set(JSON.parse(localStorage.getItem(key)) || []); } catch { return new Set(); } }
function saveSet(key, set) { try { localStorage.setItem(key, JSON.stringify([...set])); } catch {} }
const favs = loadSet(FAV_KEY);
const visited = loadSet(VISIT_KEY);
let flashIds = new Set();  // ✨ 방금 상태가 바뀐 부스 (2초 반짝)
let flashTimer = null;
let hadLive = false;       // 이번에 연 뒤로 한 번이라도 서버에서 받아 왔는지 (처음 열 때는 반짝·알림 안 함)
let lastPicksHTML = "";
const localWrites = {};   // 이 폰에서 방금 저장한 칸 { 칸이름: {value, at} } (읽는 도중에 저장하면 옛 값으로 되돌아가지 않게)
let crowded = false;      // 서버가 "요청이 너무 많다"고 답함 (무료 한도) → 천천히 다시 시도
const CROWDED_MS = 3 * 60 * 1000;
const TOUCH_REFRESH_MS = 60 * 1000;     // 화면을 만졌을 때 마지막 읽기에서 1분 지났으면 바로 확인
const BOOTH_IDLE_MS = 2 * 60 * 1000;    // 부스 운영자 폰은 10분 안 만져도 멈추지 않고 2분마다 확인
let started = false;                    // 첫 화면 준비가 끝났는지 (그 전에는 터치로 읽지 않음)

// ---------- 데이터 읽기 ----------
async function loadJSON(path) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(path + " 읽기 실패");
  return res.json();
}

async function fetchStatus() {
  if (TEST_MODE) {
    // index.html?test=fail → 연결 실패 상황 연습용
    if (new URLSearchParams(location.search).get("test") === "fail") throw new Error("테스트: 연결 실패");
    return fakeStatus();
  }
  return fetchFirestore();
}

// Firestore의 festival/status 문서 1개를 읽어요 (= 읽기 1회).
// 고객 화면은 읽기만 하니까 무거운 SDK 대신 Firestore REST 주소를 바로 불러요.
// → 폰마다 SDK 파일 수백 KB를 받지 않아도 돼서 학교 와이파이 부담이 줄어요.
async function fetchFirestore() {
  const { projectId, apiKey } = firebaseConfig;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/(default)/documents/festival/status?key=${encodeURIComponent(apiKey)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000); // 8초 안에 응답 없으면 실패 처리
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (res.status === 404) return {}; // 아직 아무 부스도 입력 안 함
    if (res.status === 429) throw Object.assign(new Error("Firestore 한도 초과"), { crowded: true });
    if (!res.ok) throw new Error("Firestore 응답 오류 " + res.status);
    const doc = await res.json();
    const out = {};
    for (const [id, v] of Object.entries(doc.fields || {})) {
      const f = (v.mapValue && v.mapValue.fields) || {};
      out[id] = {
        state: f.state && f.state.stringValue,
        soldout: f.soldout && f.soldout.stringValue,              // 부스: 일부 품절 메뉴
        text: f.text && f.text.stringValue,                       // _notice: 행사부 공지
        urgent: !!(f.urgent && f.urgent.booleanValue),            // _notice: 긴급 공지
        delay: Number(f.delay && f.delay.integerValue) || 0,      // _perf: 공연 지연(분)
        updatedAt: Date.parse(f.updatedAt && f.updatedAt.timestampValue) || 0
      };
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// 테스트 모드용 가짜 데이터: 부를 때마다 부스 1~2개 상태가 바뀜
let fake = null;
function fakeStatus() {
  const keys = Object.keys(STATES);
  const now = Date.now();
  if (!fake) {
    fake = {};
    booths.forEach((b, i) => {
      // 마지막 부스는 40분 전으로 → "정보 오래됨" 확인용
      const ago = i === booths.length - 1 ? 40 : Math.floor(Math.random() * 15);
      fake[b.id] = { state: keys[i % keys.length], updatedAt: now - ago * 60000 };
    });
  } else {
    const n = 1 + Math.floor(Math.random() * 2);
    for (let k = 0; k < n; k++) {
      const b = booths[Math.floor(Math.random() * (booths.length - 1))];
      fake[b.id] = { state: keys[Math.floor(Math.random() * keys.length)], updatedAt: now };
    }
  }
  // 같은 브라우저의 staff.html(테스트 모드)에서 누른 상태가 있으면 그걸 우선 보여줘요
  let mine = {};
  try { mine = JSON.parse(localStorage.getItem("festival-test-writes")) || {}; } catch {}
  return { ...structuredClone(fake), ...mine };
}

async function refresh() {
  if (loading || ENDED) return;
  loading = true;
  const startedAt = lastFetchAt = Date.now();
  try {
    const prev = status;
    const next = await fetchStatus();
    // 읽는 도중에 이 폰에서 저장한 칸은 방금 저장한 값을 그대로 둬요 (서버 답이 저장보다 먼저 출발했을 수 있어요)
    for (const [key, w] of Object.entries(localWrites)) {
      if (w.at >= startedAt) next[key] = { ...next[key], ...w.value };
      else delete localWrites[key];
    }
    status = next;
    if (hadLive) findChanges(prev, status);
    hadLive = true;
    savedAt = Date.now();
    online = true;
    crowded = false;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ status, savedAt })); } catch {}
  } catch (e) {
    console.warn(e);
    online = false;
    crowded = !!(e && e.crowded);
    if (!savedAt) loadCache(); // 처음부터 실패하면 지난번 데이터라도 보여주기
  } finally {
    loading = false;
    render();
    dispatchEvent(new CustomEvent("status-updated", { detail: status })); // 행사부 화면도 같이 갱신
  }
}

// 지난번과 비교해서 상태가 바뀐 부스 → 반짝
// 관심 부스가 "여유"가 되거나 대회가 시작되면, 새 공지가 올라오면 → 화면 위 알림
function findChanges(prev, next) {
  const changed = booths.filter((b) => {
    const a = prev[b.id], n = next[b.id];
    return n && STATES[n.state] && (!a || shownState(b, a.state) !== shownState(b, n.state));
  });
  if (changed.length) {
    changed.forEach((b) => flashIds.add(b.id));
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashIds.clear(); renderList(); }, 2500);
  }
  const rows = [];
  const nowFree = changed.filter((b) => favs.has(b.id) && shownState(b, next[b.id].state) === "free");
  const more = (list) => (list.length > 1 ? ` 외 ${list.length - 1}곳` : "");
  const shops = nowFree.filter((b) => !isEvent(b)), events = nowFree.filter(isEvent);
  if (shops.length) rows.push({ key: "fav", id: shops[0].id, html: `⭐ <b>${esc(shops[0].name)}</b>${more(shops)} → 여유로 바뀌었어요!` });
  if (events.length) rows.push({ key: "event", id: events[0].id, html: `⭐ <b>${esc(events[0].name)}</b>${more(events)} → 대회가 시작됐어요!` });
  // 새 공지 (처음 열 때와 공지를 내릴 때는 안 띄워요)
  const pn = prev._notice, nn = next._notice;
  if (nn && nn.text && (!pn || pn.text !== nn.text || !!pn.urgent !== !!nn.urgent)) {
    rows.push({ key: "notice", html: `${nn.urgent ? "⚠ <b>긴급 공지</b>" : "📢 <b>새 공지</b>"} · ${esc(nn.text)}` });
  }
  if (rows.length) showToast(rows);
}

// 🔔 화면 위에 잠깐 뜨는 알림 (8초 뒤 사라짐). 알림이 겹치면 줄을 나눠서 같이 보여요
let toastTimer = null;
let toastRows = [];
function showToast(rows) {
  const keys = new Set(rows.map((r) => r.key));
  toastRows = [...toastRows.filter((r) => !keys.has(r.key)), ...rows].slice(-3);
  $("toast").innerHTML = toastRows.map((r) => `<div class="toast-row"><span>${r.html}</span>` +
    (r.id ? `<button type="button" class="toast-go" data-id="${esc(r.id)}">보기</button>` : "") + `</div>`).join("");
  $("toast").hidden = false;
  try { navigator.vibrate && navigator.vibrate(200); } catch {}
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 8000);
}
function hideToast() { $("toast").hidden = true; toastRows = []; }

// 부스 카드로 이동해서 펼치기 (배치도·추천·알림에서 같이 씀)
function goToBooth(id) {
  openIds.add(id);
  if (filter !== "all") document.querySelector('.filters [data-cat="all"]').click();
  if (query) { $("search").value = ""; query = ""; }
  setView("list");
  scrollToEl(`.card-head[data-id="${CSS.escape(id)}"]`);
}

function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (c && c.status && Date.now() - (c.savedAt || 0) < CACHE_MAX_MS) { status = c.status; savedAt = c.savedAt; }
  } catch {}
}

// ---------- 화면 그리기 ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function ago(ms) {
  const min = Math.floor((Date.now() - ms) / 60000);
  if (min < 1) return "방금";
  if (min < 60) return min + "분 전";
  return Math.floor(min / 60) + "시간 전";
}

// 오늘이면 "14:05", 다른 날이면 "11/12 14:05"
function hhmm(ms) {
  const d = new Date(ms);
  const t = d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
}

// 부스가 있는 교실 목록 (booths.json의 "room": "1-3" 또는 ["1-5", "1-6"])
const roomsOf = (b) => (Array.isArray(b.room) ? b.room : b.room ? [b.room] : []);
const isClassroom = (r) => /^\d+-\d+$/.test(r);

// 위치 글자: booths.json에 location이 있으면 그대로, 없으면 배치도에서 만들기
// 예) room "1-3" → "1학년동 3층 · 1-3 교실"
function locText(b) {
  if (b.location) return b.location;
  const rooms = roomsOf(b);
  const info = roomInfo[rooms[0]];
  if (!info) return rooms.join(", ");
  return `${info.building} ${info.floor} · ${rooms.join(", ")}${rooms.every(isClassroom) ? " 교실" : ""}`;
}

// 지금 고른 분류 + 검색어에 맞는 부스인지
const norm = (t) => String(t || "").toLowerCase().replace(/\s+/g, "");
function matches(b) {
  if (filter !== "all" && b.category !== filter) return false;
  if (!query) return true;
  const hay = norm([b.name, b.intro, b.price, locText(b), roomsOf(b).join(" ")].join(" "));
  return hay.includes(norm(query));
}

// 30분 넘게 업데이트가 없으면 "정보 오래됨"
// 단, "마감·품절"은 다시 누를 일이 없으니 오래돼도 마감으로 보여줘요
// 대회 부스(e스포츠 대회)는 한참 그대로일 수 있어서 "오래됨"으로 안 봐요
const isStale = (s, b) => !!s && !isEvent(b) && s.state !== "closed" && Date.now() - s.updatedAt > STALE_MS;

// "여유 먼저" 정렬 순서: 여유 → 대기 조금 → 대기 많음 → 마감 → 정보 없음·오래됨
const ORDER = { free: 0, some: 1, busy: 2, closed: 3 };
const EVENT_ORDER = { free: 1, some: 2, closed: 3 }; // 대회: 진행 중 = 대기 조금, 시작 전 = 대기 많음, 종료 = 마감
function rank(b) {
  const s = stateOf(b);
  if (!s || isStale(s, b)) return 4;
  return isEvent(b) ? EVENT_ORDER[shownState(b, s.state)] : ORDER[s.state];
}

// 부스 하나의 현재 상태 (모르는 값이면 null)
function stateOf(b) {
  const s = status[b.id];
  return s && STATES[s.state] ? s : null;
}

function renderList() {
  let shown = booths.filter(matches);
  if (sortFree) shown = shown.map((b, i) => [b, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map((x) => x[0]);
  if (favs.size) shown = [...shown.filter((b) => favs.has(b.id)), ...shown.filter((b) => !favs.has(b.id))]; // 관심 부스는 맨 위
  $("empty").hidden = view !== "list" || shown.length > 0;
  $("empty").textContent = query ? `“${query}” 검색 결과가 없어요.` : "해당 분류의 부스가 없어요.";
  const html = shown.map((b) => {
    const s = stateOf(b);
    const stale = isStale(s, b);
    const cls = s ? "st-" + shownState(b, s.state) : "st-none";
    const label = s ? stateLabel(b, s.state) : "정보 없음";
    const time = !s ? "아직 입력 전"
      : stale ? "정보 오래됨 · " + ago(s.updatedAt)
      : ago(s.updatedAt) + " 업데이트";
    const open = openIds.has(b.id);
    const fav = favs.has(b.id);
    const been = visited.has(b.id);
    return `<li class="card ${cls}${stale ? " stale" : ""}${open ? " open" : ""}${fav ? " fav-on" : ""}${flashIds.has(b.id) ? " flash" : ""}">
      <div class="card-top">
      <button type="button" class="card-head" data-id="${esc(b.id)}" aria-expanded="${open}">
        <span class="card-main">
          <span class="name">${esc(b.name)}</span>
          <span class="loc"><span aria-hidden="true">📍</span> ${esc(locText(b))}</span>
          ${s && s.soldout && s.state !== "closed" && !isEvent(b) ? `<span class="soldout">🚫 일부 품절: ${esc(s.soldout)}</span>` : ""}
        </span>
        <span class="pill"><i class="dot" aria-hidden="true"></i>${label}</span>
        <span class="meta">
          <span class="cat">${esc(CATEGORIES[b.category] || "")}</span>
          <span class="time">${stale ? "⚠ " : ""}${time}</span>
          ${been ? '<span class="been" title="다녀온 부스">✅</span>' : ""}
          <span class="more">${open ? "접기" : "자세히"}<i aria-hidden="true">⌄</i></span>
        </span>
      </button>
      <button type="button" class="fav" data-fav="${esc(b.id)}" aria-pressed="${fav}" aria-label="${esc(b.name)} 관심 부스${fav ? " 해제" : "로 표시"}">${fav ? "★" : "☆"}</button>
      </div>
      ${open ? detailHTML(b) : ""}
    </li>`;
  }).join("");
  if (html !== lastListHTML) {
    // 이미 받은 사진은 그대로 옮겨 붙여서 다시 받지 않게
    const imgs = {};
    $("boothList").querySelectorAll("img.photo").forEach((img) => (imgs[img.dataset.id] = img));
    $("boothList").innerHTML = html;
    $("boothList").querySelectorAll("img.photo").forEach((img) => {
      const old = imgs[img.dataset.id];
      if (old && old.getAttribute("src") === img.getAttribute("src")) img.replaceWith(old);
    });
    lastListHTML = html;
  }
  renderCounts();
  renderNotice();
  renderPicks();
  renderStamps();
}

// 👍 지금 가기 좋은 곳: "여유"인 부스를 3곳씩, 1분마다 다음 3곳으로 돌려 보여 줘요 (이미 받은 데이터만 써요)
// - 순서는 폰마다 다르게 섞어요(손님이 한 부스로 몰리지 않게). 관심 부스는 맨 앞, 다녀온 부스는 맨 뒤
// - 보이던 부스가 여유가 아니게 되면 새로 읽은 순간 빼고 다음 부스로 채워요
const PICK_N = 3;
const PICK_ROTATE_MS = 60 * 1000;   // 1분마다 다음 3곳
const PICK_HOLD_MS = 5 * 1000;      // 화면을 만진 지 5초 안에는 안 돌려요 (누르려는 순간 바뀌지 않게)
const pickRand = {};                 // 페이지를 열 때 정해지는 폰마다 다른 순서
const rnd = (id) => (id in pickRand ? pickRand[id] : (pickRand[id] = Math.random())); // 오래된 폰에서도 되는 문법으로
let pickShown = [];                  // 지금 보이는 추천 부스 id
let pickRotatedAt = Date.now();

function pickPool() {
  return booths
    .filter((b) => (filter === "all" || b.category === filter) && !isEvent(b))
    .filter((b) => { const s = stateOf(b); return s && s.state === "free" && !isStale(s, b); })
    .sort((x, y) => (favs.has(y.id) - favs.has(x.id)) || (visited.has(x.id) - visited.has(y.id)) || (rnd(x.id) - rnd(y.id)));
}

function renderPicks(rotate = false) {
  const pool = query || view !== "list" ? [] : pickPool();
  const ids = pool.map((b) => b.id);
  if (ids.length <= PICK_N) {
    pickShown = ids;                                   // 3곳 이하면 다 보여 주고 안 돌려요
  } else {
    const keep = pickShown.filter((id) => ids.includes(id));
    const last = keep.length ? Math.max(...keep.map((id) => ids.indexOf(id))) : -1;
    if (rotate) {
      const start = last + 1 >= ids.length ? 0 : last + 1; // 끝까지 가면 처음으로
      pickShown = ids.slice(start, start + PICK_N);
    } else if (keep.length < PICK_N) {
      // 빠진 자리는 지금 보이는 것 다음 부스로 채우기 (끝까지 가면 처음부터)
      const fill = [];
      for (let k = 1; k < ids.length && keep.length + fill.length < PICK_N; k++) {
        const id = ids[(last + k + ids.length) % ids.length];
        if (!keep.includes(id) && !fill.includes(id)) fill.push(id);
      }
      pickShown = [...keep, ...fill];
    } else {
      pickShown = keep;
    }
    pickShown.sort((a, b) => ids.indexOf(a) - ids.indexOf(b));
  }
  const html = ids.length ? `<div class="picks-head"><p class="picks-title">👍 지금 바로 갈 수 있어요 · 여유 ${ids.length}곳</p>` +
    `<button type="button" class="picks-all">전체 보기</button></div><div class="picks-list">${pickShown.map((id) => {
      const b = booths.find((x) => x.id === id);
      return `<button type="button" class="pick" data-id="${esc(id)}">${favs.has(id) ? "⭐ " : ""}${esc(b.name)}</button>`;
    }).join("")}</div>` : "";
  $("picks").hidden = !html;
  if (html !== lastPicksHTML) { $("picks").innerHTML = html; lastPicksHTML = html; }
}

// 1초마다 불러서, 1분이 지났고 5초 동안 화면을 안 만졌으면 다음 3곳으로
function rotatePicks() {
  if (document.visibilityState !== "visible" || Date.now() - pickRotatedAt < PICK_ROTATE_MS) return;
  if (Date.now() - lastTouch < PICK_HOLD_MS) return;
  pickRotatedAt = Date.now();
  renderPicks(true);
}

// ✅ 도장 개수
function renderStamps() {
  const n = booths.filter((b) => visited.has(b.id)).length;
  $("stampBar").hidden = view !== "list" || !n;
  $("stampBar").innerHTML = n >= booths.length && booths.length
    ? `🎉 <b>모든 부스</b>를 다녀왔어요! (${n}곳)`
    : `✅ 다녀온 부스 <b>${n}</b> / ${booths.length}곳`;
}

// 행사부 공지 (상태 문서 안의 _notice 칸 → 추가 읽기 없음)
function renderNotice() {
  const n = status._notice;
  const text = n && n.text ? n.text : "";
  $("notice").hidden = !text;
  $("notice").classList.toggle("urgent", !!(text && n.urgent));
  if (text) $("notice").innerHTML = `<b>${n.urgent ? "⚠ 긴급 · " : "📢 "}${esc(text)}</b><small>${n.updatedAt ? ago(n.updatedAt) : ""}</small>`;
}

// 축제 날 운영 시간 안내 (데이터를 읽지 않고 시계만 봐요)
// 테스트 모드에서는 주소 끝에 &now=12:30 을 붙이면 축제 날 그 시각인 척해요
function festNow() {
  const d = new Date();
  let nowMin = d.getHours() * 60 + d.getMinutes();
  const pad = (n) => String(n).padStart(2, "0");
  let isDay = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` === FESTIVAL.date;
  const fakeNow = TEST_MODE && new URLSearchParams(location.search).get("now");
  if (fakeNow) { nowMin = toMin(fakeNow); isDay = true; }
  if (ENDED) isDay = false; // 끝난 뒤에는 운영 시간 안내·"지금 공연 중"을 안 띄워요
  return { isDay, nowMin };
}

function renderHours() {
  const { isDay, nowMin } = festNow();
  let text = "";
  if (isDay && nowMin < toMin(FESTIVAL.open)) text = `🕙 부스는 <b>${FESTIVAL.open}</b>에 열어요. 지금은 준비 중이에요.`;
  else if (isDay && nowMin >= toMin(FESTIVAL.close)) text = "🎤 부스 운영이 끝났어요. <b>오후 공연</b>은 체육관에서 해요!";
  $("hoursNote").hidden = !text;
  if (text) $("hoursNote").innerHTML = text;
}

// 펼친 카드 안쪽: 사진 · 소개글 · 가격 · 찾아가는 길 (모두 있을 때만 보여줘요)
// 사진은 카드를 펼쳤을 때만 받아요 → 학교 와이파이 부담 줄이기
function detailHTML(b) {
  return `<div class="detail">
    ${b.photo ? `<img class="photo" data-id="${esc(b.id)}" src="${esc(b.photo)}" alt="${esc(b.name)} 사진" loading="lazy" decoding="async">` : ""}
    ${b.intro ? `<p class="intro">${esc(b.intro)}</p>` : ""}
    <dl class="facts">
      ${b.price ? `<div><dt>💰 가격</dt><dd>${esc(b.price)}</dd></div>` : ""}
      <div><dt>📍 위치</dt><dd>${esc(locText(b))}${b.hint ? `<small>${esc(b.hint)}</small>` : ""}</dd></div>
    </dl>
    ${roomInfo[roomsOf(b)[0]] ? `<button type="button" class="go-map" data-room="${esc(roomsOf(b)[0])}">🗺 배치도에서 위치 보기</button>` : ""}
    <button type="button" class="stamp${visited.has(b.id) ? " on" : ""}" data-stamp="${esc(b.id)}" aria-pressed="${visited.has(b.id)}">${visited.has(b.id) ? "✅ 도장 찍음 · 다시 누르면 취소" : "🎫 다녀왔어요 · 도장 찍기"}</button>
  </div>`;
}

// ---------- 층별 배치도 ----------
function renderMap() {
  if (view !== "map") return;
  if (!mapData) {
    $("mapView").innerHTML = '<p class="empty">배치도를 불러오지 못했어요.</p>';
    lastMapHTML = "";
    return;
  }
  const match = matches;
  const inRoom = (r) => booths.filter((b) => roomsOf(b).includes(r));

  const buildingsHTML = mapData.buildings.map((bd) => `
    <section class="bld">
      <h2 class="bld-name">${esc(bd.name)}</h2>
      ${bd.floors.map((f) => `
        <div class="floor">
          <span class="floor-no">${esc(f.floor)}</span>
          <div class="rooms">
            ${f.rooms.map((r) => {
              const list = inRoom(r);
              const shown = list.filter(match);
              const cls = ["room"];
              if (list.length) cls.push("has");
              if (list.length && !shown.length) cls.push("dim");
              if (r === selectedRoom) cls.push("sel");
              const dots = list.map((b) => {
                const s = stateOf(b);
                return `<i class="dot ${s ? "st-" + shownState(b, s.state) : "st-none"}"></i>`;
              }).join("");
              return `<button type="button" class="${cls.join(" ")}" data-room="${esc(r)}"${list.length ? "" : " disabled"}>
                <span class="room-no">${esc(r)}</span>
                ${list.length ? `<span class="room-booth">${esc(list[0].name)}${list.length > 1 ? ` 외 ${list.length - 1}` : ""}</span><span class="dots">${dots}</span>` : ""}
              </button>`;
            }).join("")}
          </div>
        </div>`).join("")}
    </section>`).join("");

  // 고른 교실의 부스 안내
  const picked = selectedRoom ? inRoom(selectedRoom) : [];
  const info = roomInfo[selectedRoom];
  const panel = picked.length ? `
    <div class="room-panel">
      <p class="sub">${esc(info ? info.building + " " + info.floor : "")}</p>
      <h3>${esc(selectedRoom)}${isClassroom(selectedRoom) ? " 교실" : ""}</h3>
      <p class="sub panel-tip">부스를 누르면 소개를 볼 수 있어요</p>
      <ul>${picked.map((b) => {
        const s = stateOf(b);
        return `<li class="${s ? "st-" + shownState(b, s.state) : "st-none"}">
          <button type="button" class="go-booth" data-id="${esc(b.id)}">
            <span class="name">${esc(b.name)}</span>
            <span class="pill"><i class="dot"></i>${s ? stateLabel(b, s.state) : "정보 없음"}</span>
          </button>
        </li>`;
      }).join("")}</ul>
    </div>` : `<p class="map-hint">${ENDED ? "부스가 있는 교실" : "색 점이 있는 교실"}을 누르면 부스가 보여요</p>`;

  // 배치도에 없는 장소의 부스
  const others = booths.filter((b) => match(b) && !roomsOf(b).some((r) => roomInfo[r]));
  const othersHTML = others.length ? `
    <section class="bld">
      <h2 class="bld-name">그 밖의 장소</h2>
      <ul class="others">${others.map((b) => `<li><button type="button" class="go-booth" data-id="${esc(b.id)}"><b>${esc(b.name)}</b> · ${esc(locText(b))}</button></li>`).join("")}</ul>
    </section>` : "";

  const html = panel + buildingsHTML + othersHTML + `
    <p class="legend">
      <span><i class="dot st-free"></i>여유</span><span><i class="dot st-some"></i>대기 조금</span>
      <span><i class="dot st-busy"></i>대기 많음</span><span><i class="dot st-closed"></i>마감</span>
    </p>`;
  if (html !== lastMapHTML) { $("mapView").innerHTML = html; lastMapHTML = html; }
}

function setView(v) {
  view = v;
  document.querySelectorAll(".views button").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  $("boothList").hidden = v !== "list";
  $("mapView").hidden = v !== "map";
  $("listTools").hidden = v !== "list";
  renderViews();
}

function renderViews() { renderList(); renderMap(); }

// 목록 ↔ 배치도 오갈 때 해당 위치로 스크롤
function scrollToEl(sel) {
  const el = document.querySelector(sel);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
}

// 맨 위 상태별 개수 + 필터 버튼 옆 개수
function renderCounts() {
  const n = { free: 0, some: 0, busy: 0, closed: 0 };
  booths.forEach((b) => {
    const s = stateOf(b);
    if (s && !isEvent(b) && !isStale(s, b)) n[s.state]++; // 대회 부스는 여유·대기 숫자에서 빼요
  });
  document.querySelectorAll("#summary li").forEach((li) => {
    const key = li.className.replace("st-", "");
    li.querySelector("b").textContent = savedAt ? n[key] : "-";
  });
  document.querySelectorAll(".filters button").forEach((btn) => {
    const c = btn.dataset.cat;
    btn.querySelector(".n").textContent = booths.filter((b) => c === "all" || b.category === c).length;
  });
}

function renderBar() {
  const net = $("netStatus");
  if (!savedAt && online) net.textContent = "불러오는 중…";
  else if (crowded) net.textContent = "지금 접속이 너무 많아요 · " + (savedAt ? `${hhmm(savedAt)} 정보예요 · ` : "") + "잠시 뒤 자동으로 다시 시도해요";
  else if (!online) net.textContent = (savedAt ? `연결 확인 중 · ${hhmm(savedAt)} 정보예요` : "연결 확인 중") + " · 와이파이가 느리면 데이터로 접속해 보세요";
  else {
    // 자동 새로고침이 잘 되고 있는지 눈으로 보이게 (5초 단위로만 바꿔서 글자가 덜 깜빡이게)
    const sec = Math.floor((Date.now() - savedAt) / 5000) * 5;
    const when = sec < 5 ? "방금 확인" : sec < 180 ? `${sec}초 전 확인` : `${hhmm(savedAt)} 기준`;
    const gap = refreshGap();
    const every = gap >= 60000 ? `${Math.round(gap / 60000)}분` : `${Math.round(gap / 1000)}초`;
    net.textContent = paused ? `${hhmm(savedAt)} 기준 · 자동 새로고침 멈춤` : `${when} · ${every}마다 자동 확인`;
  }
  net.classList.toggle("warn", !online);

  const left = COOLDOWN_MS - (Date.now() - lastFetchAt);
  const btn = $("refreshBtn");
  btn.disabled = loading || left > 0;
  btn.classList.toggle("spin", loading);
  btn.classList.toggle("cooling", !loading && left > 0);
  $("cool").textContent = !loading && left > 0 ? Math.ceil(left / 1000) : "";

  $("pauseNote").hidden = !paused;
}

function render() { renderViews(); renderBar(); renderHours(); renderPerformances(); }

// 시간표는 처음 1번만 읽어 두고, 1분마다 "지금/다음" 강조만 다시 그려요
// (와이파이가 잠깐 끊겨도 시간표가 사라지지 않게)
let perfList = null;
let perfLoading = null;
const progOpen = new Set(); // "공연 순서 보기"를 펼친 칸 번호 (1분마다 다시 그려도 펼친 채로 둬요)
async function renderPerformances() {
  if (!perfList) {
    perfLoading = perfLoading || loadJSON("performances.json"); // 여러 번 불러도 파일은 1번만 받기
    try { perfList = await perfLoading; } catch (e) { console.warn(e); perfLoading = null; }
  }
  const list = perfList || [];
  // performances.json이 빈 목록([])이면 "오후 공연" 칸을 통째로 숨겨요
  document.querySelector(".perf").hidden = Array.isArray(perfList) && !perfList.length;
  const { isDay, nowMin } = festNow(); // 축제 날에만 "지금 공연 중 / 다음 순서"를 표시해요
  // 행사부가 "N분 지연"을 넣으면 모든 시간을 N분씩 뒤로 미뤄서 보여줘요
  const delay = (status._perf && status._perf.delay) || 0;
  $("perfDelay").hidden = !delay;
  if (delay) $("perfDelay").textContent = `⏱ 공연이 ${delay}분 늦어지고 있어요. 아래는 바뀐 시간이에요.`;
  const startOf = (p) => toMin(p.start) + delay;
  const endOf = (p) => toMin(p.end) + delay;
  const cur = isDay ? list.findIndex((p) => startOf(p) <= nowMin && nowMin < endOf(p)) : -1;
  const next = isDay ? list.findIndex((p) => startOf(p) > nowMin) : -1;
  const html = list.map((p, i) => {
    const cls = i === cur ? "now" : i === next ? "next" : isDay && endOf(p) <= nowMin ? "past" : "";
    const tag = i === cur ? '<span class="tag">지금 공연 중</span>'
      : i === next ? '<span class="tag">다음 순서</span>' : "";
    return `<li class="${cls}">
      <span class="t">${hm(startOf(p))}</span>
      <div class="what">${tag}<b>${esc(p.title)}</b><small>${esc(p.team)}</small>${progHTML(p, i)}</div>
    </li>`;
  }).join("") || '<li class="past"><div class="what">시간표를 불러오지 못했어요.</div></li>';
  if (html !== lastPerfHTML) { $("perfList").innerHTML = html; lastPerfHTML = html; }
}
let lastPerfHTML = "";
// 공연 순서(program)가 있으면 "공연 순서 보기" 버튼과 1부·2부… 순서를 만들어요 (없으면 빈 글자 → 지금과 똑같이 보여요)
function progHTML(p, i) {
  if (!Array.isArray(p.program) || !p.program.length) return "";
  const open = progOpen.has(i);
  const parts = p.program.map((part) => `<div class="prog-part">
        <p class="prog-name">${esc(part.part)}</p>
        ${(part.items || []).map((it) => `<div class="prog-item"><span class="prog-team">${esc(it.team)}</span>${(it.songs || []).map((s) => `<span class="prog-song">${esc(s)}</span>`).join("")}</div>`).join("")}
      </div>`).join("");
  return `<button type="button" class="prog-btn" data-i="${i}" aria-expanded="${open}">${open ? "공연 순서 접기 ▴" : "공연 순서 보기 ▾"}</button>
      <div class="prog"${open ? "" : " hidden"}>${parts}<p class="prog-note">순서와 곡은 바뀔 수 있어요.</p></div>`;
}
// "13:30" ↔ 810(분)
function toMin(t) { const [h, m] = String(t).split(":").map(Number); return h * 60 + (m || 0); }
function hm(min) { return `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`; }

// ---------- 자동 새로고침 ----------
// 화면이 보이는 동안에만 1분(REFRESH_MS)마다 읽기. 10분간 안 건드리면 멈춤 (무료 한도 절약)
// 지금 몇 ms마다 읽을지 (0 = 멈춤)
// - 행사부 폰: 안 만져도 1분마다 (부스 상태 목록을 켜 두고 지켜봐야 하니까요)
// - 부스 운영자 폰: 10분 안 만지면 2분마다 (다른 폰에서 바꾼 상태가 "지금 상태"에 맞게 보이게)
// - 손님 폰: 10분 안 만지면 멈춤 (무료 한도 절약)
function refreshGap() {
  if (crowded) return CROWDED_MS;
  if (Date.now() - lastTouch <= IDLE_STOP_MS) return REFRESH_MS;
  const cl = document.body.classList;
  if (cl.contains("is-admin")) return REFRESH_MS;
  if (cl.contains("has-fab")) return BOOTH_IDLE_MS;
  return 0;
}

function tick() {
  renderBar(); // 쿨다운 숫자 갱신
  rotatePicks();
  if (document.visibilityState !== "visible" || paused || loading) return;
  const gap = refreshGap();
  if (!gap) { paused = true; renderBar(); return; }
  if (Date.now() - lastFetchAt >= gap) refresh();
}

function touched() {
  lastTouch = Date.now();
  if (paused) { paused = false; tick(); }
  // 화면을 만지거나 스크롤하면, 마지막 읽기에서 1분이 지났을 때 바로 확인 (한도 초과 중이면 3분 간격 그대로)
  if (started && !crowded && !loading && document.visibilityState === "visible" &&
      Date.now() - lastFetchAt >= TOUCH_REFRESH_MS) refresh();
}

// ---------- 시작 ----------
async function start() {
  $("testBadge").hidden = !TEST_MODE;
  // 끝난 축제: 상태·숫자·운영자 버튼은 style.css의 body.ended 에서 숨겨요
  document.body.classList.toggle("ended", ENDED);
  $("endNote").hidden = !ENDED;
  if (!ENDED) setupStaff(); // 데이터를 받기 전에도 🔑 운영자 버튼이 바로 눌리게 (끝난 뒤에는 #staff로 와도 안 열려요)

  document.querySelectorAll(".filters button").forEach((btn) => {
    btn.addEventListener("click", () => {
      filter = btn.dataset.cat;
      document.querySelectorAll(".filters button").forEach((b) => b.classList.toggle("on", b === btn));
      renderViews();
    });
  });
  // 검색 (글자 칠 때마다 바로 거르기)
  $("search").addEventListener("input", () => {
    query = $("search").value.trim();
    renderViews();
  });
  // 여유 먼저 정렬 켜기/끄기
  $("sortBtn").addEventListener("click", () => {
    sortFree = !sortFree;
    $("sortBtn").setAttribute("aria-pressed", sortFree);
    renderList();
  });
  document.querySelectorAll(".views button").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });
  // 배치도: 교실 누르기 / 부스 이름 누르면 목록에서 펼쳐 보여주기
  $("mapView").addEventListener("click", (ev) => {
    const room = ev.target.closest(".room");
    if (room && !room.disabled) {
      selectedRoom = selectedRoom === room.dataset.room ? null : room.dataset.room;
      renderMap();
      if (selectedRoom) scrollToEl(".room-panel");
      return;
    }
    const go = ev.target.closest(".go-booth");
    if (go) goToBooth(go.dataset.id);
  });
  // 추천 · 알림에서 부스 누르기
  $("picks").addEventListener("click", (ev) => {
    if (ev.target.closest(".picks-all")) {
      // 전체 보기: "여유 먼저" 정렬을 켜고 부스 목록으로 내려가기
      sortFree = true;
      $("sortBtn").setAttribute("aria-pressed", true);
      renderList();
      // 위에 붙어 있는 분류 줄 높이만큼 덜 내려가서 첫 카드가 가려지지 않게
      const top = $("boothList").getBoundingClientRect().top + scrollY - document.querySelector(".toolbar").offsetHeight - 8;
      scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      return;
    }
    const go = ev.target.closest(".pick");
    if (go) goToBooth(go.dataset.id);
  });
  $("toast").addEventListener("click", (ev) => {
    const go = ev.target.closest(".toast-go");
    hideToast();
    if (go) goToBooth(go.dataset.id);
  });
  $("refreshBtn").addEventListener("click", () => { touched(); refresh(); });
  // 🔗 친구에게 보내기 (폰 공유 창 → 안 되면 주소 복사)
  $("shareBtn").addEventListener("click", async () => {
    const url = document.querySelector('meta[property="og:url"]').content;
    const msg = $("shareMsg");
    try {
      if (navigator.share) { await navigator.share({ title: "한어울림제 부스 현황", text: "어느 부스가 한산한지 바로 확인해 봐!", url }); return; }
      await navigator.clipboard.writeText(url);
      msg.textContent = "주소를 복사했어요. 카톡 채팅창에 붙여넣기 하세요.";
    } catch (e) {
      if (e && e.name === "AbortError") return; // 공유 창을 그냥 닫음
      msg.textContent = "이 주소를 보내 주세요: " + url;
    }
  });
  // 카드를 누르면 펼치기/접기 (새로고침돼도 펼친 상태 유지)
  $("boothList").addEventListener("click", (ev) => {
    const favBtn = ev.target.closest(".fav");
    if (favBtn) {
      const id = favBtn.dataset.fav;
      favs.has(id) ? favs.delete(id) : favs.add(id);
      saveSet(FAV_KEY, favs);
      renderList();
      return;
    }
    const stamp = ev.target.closest(".stamp");
    if (stamp) {
      const id = stamp.dataset.stamp;
      visited.has(id) ? visited.delete(id) : visited.add(id);
      saveSet(VISIT_KEY, visited);
      renderList();
      return;
    }
    const goMap = ev.target.closest(".go-map");
    if (goMap) {
      selectedRoom = goMap.dataset.room;
      setView("map");
      scrollToEl(".room.sel");
      return;
    }
    const head = ev.target.closest(".card-head");
    if (!head) return;
    const id = head.dataset.id;
    openIds.has(id) ? openIds.delete(id) : openIds.add(id);
    renderList();
  });
  // 공연 순서 펼치기/접기
  $("perfList").addEventListener("click", (ev) => {
    const btn = ev.target.closest(".prog-btn");
    if (!btn) return;
    const i = Number(btn.dataset.i);
    progOpen.has(i) ? progOpen.delete(i) : progOpen.add(i);
    renderPerformances();
  });
  // 사진 파일이 없거나 깨지면 사진 칸만 숨기기
  $("boothList").addEventListener("error", (ev) => {
    if (ev.target.tagName === "IMG") ev.target.hidden = true;
  }, true);
  ["pointerdown", "keydown", "scroll"].forEach((ev) => addEventListener(ev, touched, { passive: true }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    touched();
    // 다른 앱·탭에서 돌아오면, 마지막 읽기에서 10초가 지났을 때 바로 확인 (한도 초과 중이면 3분 간격 그대로)
    if (!crowded && !loading && Date.now() - lastFetchAt >= COOLDOWN_MS) refresh();
    else tick();
  });

  try {
    mapData = await loadJSON("map.json");
    mapData.buildings.forEach((bd) => bd.floors.forEach((f) => f.rooms.forEach((r) => {
      roomInfo[r] = { building: bd.name, floor: f.floor };
    })));
  } catch (e) { console.warn("배치도 없음", e); }

  try {
    booths = await loadJSON("booths.json");
  } catch (e) {
    $("boothList").innerHTML = '<li class="card">부스 목록을 불러오지 못했어요. 새로고침해 주세요.</li>';
    return;
  }
  if (ENDED) { render(); return; } // 끝난 축제: Firestore를 읽지 않고, 1분 자동 확인도 켜지 않아요
  loadCache(); // 받아오기 전까지 지난 데이터 먼저 보여주기
  render();
  renderPerformances();
  if (savedAt && Date.now() - savedAt < COOLDOWN_MS) {
    lastFetchAt = savedAt; // 방금(10초 안) 받은 데이터 → 다시 읽지 않음 (F5 연타로 무료 한도 낭비 방지)
    render();
  } else {
    await refresh();
  }

  started = true;
  setInterval(tick, 1000);
  setInterval(renderViews, 30000);         // "N분 전" 글자만 갱신 (읽기 없음)
  setInterval(() => { renderPerformances(); renderHours(); }, 60000); // 현재/다음 공연 강조 · 운영 시간 안내 갱신
}

// ---------- 운영자 창 ----------
// 손님은 이 창을 안 열면 로그인 프로그램(Firebase SDK)을 내려받지 않아요 → 손님 화면은 가볍게
let staffLoading = null;
const loadStaff = () => (staffLoading = staffLoading || import("./staff.js?v=13"));

function setupStaff() {
  const sheet = $("staffSheet");
  const open = async () => {
    touched();
    sheet.hidden = false;
    document.body.classList.add("sheet-open");
    try { await loadStaff(); } catch (e) {
      console.warn(e);
      staffLoading = null; // 다음에 누르면 다시 시도
      $("staffLoading").textContent = "운영자 화면을 불러오지 못했어요. 와이파이를 확인하고(안 되면 데이터로) 닫았다가 다시 눌러 주세요.";
    }
  };
  const close = () => { sheet.hidden = true; document.body.classList.remove("sheet-open"); };

  $("staffOpen").addEventListener("click", open);
  $("staffFab").addEventListener("click", open);
  $("staffClose").addEventListener("click", close);
  sheet.addEventListener("click", (ev) => { if (ev.target === sheet) close(); });
  addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !sheet.hidden) close(); });

  // 운영자가 저장하면 내 화면에도 바로 반영
  addEventListener("staff-saved", (ev) => {
    const { key, value, close: shouldClose } = ev.detail;
    localWrites[key] = { value: { ...(localWrites[key] && localWrites[key].value), ...value }, at: Date.now() };
    status = { ...status, [key]: { ...status[key], ...value } };
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ status, savedAt })); } catch {}
    render();
    dispatchEvent(new CustomEvent("status-updated", { detail: status }));
    if (shouldClose) setTimeout(close, 1000);
  });

  // 예전 운영자 주소(staff.html)나 #staff 로 오면 바로 열기
  if (location.hash === "#staff") { history.replaceState(null, "", location.pathname + location.search); open(); }
  // 이 기기에서 로그인해 둔 적이 있으면 미리 불러와서 "내 부스" 버튼 보이기
  else if (localStorage.getItem("festival-staff")) loadStaff().catch((e) => console.warn(e));
}

start();
