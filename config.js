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
export const REFRESH_MS = 45 * 1000;        // 자동 새로고침 간격 (45초)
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

export const CATEGORIES = { food: "먹거리", experience: "체험", game: "게임" };

// 축제 날 부스 운영 시간 → 그날 시작 전·끝난 뒤에 손님 화면 맨 위에 안내가 떠요
export const FESTIVAL = { date: "2026-12-29", open: "10:00", close: "12:20" };

// 글자 수 제한 (firestore.rules와 같게)
export const NOTICE_MAX = 60;
export const SOLDOUT_MAX = 30;
