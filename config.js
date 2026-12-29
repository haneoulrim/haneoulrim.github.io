// ===== 여기만 고치면 돼요 =====
// Firebase 콘솔 > 프로젝트 설정 > 내 앱 에서 복사한 값을 붙여넣으세요. (README 참고)
// apiKey가 비어 있으면 자동으로 "테스트 모드"(가짜 데이터)로 동작해요.
export const firebaseConfig = {
  apiKey: "AIzaSyD2zk66QbNmZIdc7YZWD3t2C9c2ay6BjdY",
  authDomain: "haneoulrim.firebaseapp.com",
  projectId: "haneoulrim",
  storageBucket: "haneoulrim.firebasestorage.app",
  messagingSenderId: "1096751272366",
  appId: "1:1096751272366:web:f9a21ff424b8e82a24783f"
};

// 내 컴퓨터·같은 와이파이(localhost, 192.168.x.x 등)에서는 주소 끝에 ?test=1 을 붙여도 테스트 모드가 켜져요.
// 실제 사이트(github.io)에서는 ?test=1 이 무시돼요 → 그 주소가 퍼져도 가짜 데이터가 안 보여요.
const IS_LOCAL = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
export const TEST_MODE =
  !firebaseConfig.apiKey || (IS_LOCAL && new URLSearchParams(location.search).has("test"));

// ===== 동작 설정 (보통은 그대로 두세요) =====
export const REFRESH_MS = 60 * 1000;        // 자동 새로고침 간격 (1분, 무료 한도 절약)
export const COOLDOWN_MS = 10 * 1000;       // 새로고침 버튼 쿨다운 (10초)
export const IDLE_STOP_MS = 10 * 60 * 1000; // 10분간 화면을 안 건드리면 자동 새로고침 멈춤 (무료 한도 절약)
export const STALE_MS = 30 * 60 * 1000;     // 30분 넘게 업데이트 없으면 "정보 오래됨"

// 부스 상태 4가지 (firestore.rules의 값과 똑같아야 해요)
export const STATES = {
  free:   { label: "여유" },
  some:   { label: "대기 조금" },
  busy:   { label: "대기 많음" },
  closed: { label: "마감·품절" }
};

// 대회처럼 "시작 전 → 진행 중 → 종료"로 가는 부스 (booths.json에 "type": "event")
// 저장되는 값은 그대로(free/some/busy/closed)고, 보이는 글자만 달라요 → firestore.rules는 안 바꿔도 돼요
export const EVENT_STATES = {
  some:   { label: "시작 전", hint: "아직 시작 안 했어요" },
  free:   { label: "진행 중", hint: "지금 대회 중이에요" },
  closed: { label: "종료",    hint: "대회가 끝났어요" }
};
export const isEvent = (b) => !!b && b.type === "event";
// 대회 부스에 busy가 저장돼 있으면 "진행 중"(free)으로 보여요
export const shownState = (b, st) => (isEvent(b) && st === "busy" ? "free" : st);
export const stateLabel = (b, st) => {
  const k = shownState(b, st);
  return ((isEvent(b) ? EVENT_STATES : STATES)[k] || {}).label || "";
};
// "종료로", "대기 많음으로": 앞 글자 받침에 맞는 조사
export const ro = (word) => {
  const c = String(word).charCodeAt(String(word).length - 1) - 0xac00;
  return word + (c >= 0 && c < 11172 && c % 28 !== 0 && c % 28 !== 8 ? "으로" : "로");
};

export const CATEGORIES = { food: "먹거리", experience: "체험", game: "게임" };

// 축제 날 부스 운영 시간 → 그날 시작 전·끝난 뒤에 손님 화면 맨 위에 안내가 떠요
// ended: true → "끝난 축제" 기록 화면 (상태·숫자·운영자 버튼을 숨기고, Firestore를 읽지 않아요)
//        false로 바꾸면 축제 날 화면으로 돌아와요
export const FESTIVAL = { date: "2026-12-29", open: "10:00", close: "12:00", ended: true };

// 글자 수 제한 (firestore.rules와 같게)
export const NOTICE_MAX = 60;
export const SOLDOUT_MAX = 30;
