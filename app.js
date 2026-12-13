"use strict";
const CFG = window.AI_OFFICE_CONFIG || {};
const $ = (id) => document.getElementById(id);
const TOKEN_KEY = "ai-office-session";
const MODE_KEY = "ai-office-mode";
const TURNS_KEY = "ai-office-turns";

let mode = sessionStorage.getItem(MODE_KEY) || "single";       // single | meeting
let turns = Number(sessionStorage.getItem(TURNS_KEY) || 4);    // 4 | 6 | 8
let officeTimer = null, roomTimer = null;
const shownReplyIds = new Set();

/* ---------- API ---------- */
async function api(path, options = {}) {
  const res = await fetch((CFG.RELAY_URL || "").replace(/\/$/, "") + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (sessionStorage.getItem(TOKEN_KEY) || ""),
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) { logout("세션이 만료됐어요. 다시 로그인해 주세요."); }
  if (!res.ok) throw new Error("요청 실패: " + res.status);
  return res.json();
}

/* ---------- 로그인 ---------- */
function logout(msg) {
  sessionStorage.removeItem(TOKEN_KEY);
  clearInterval(officeTimer); clearInterval(roomTimer);
  $("main-view").hidden = true;
  $("login-view").hidden = false;
  if (msg) $("login-msg").textContent = msg;
}

async function onGoogleCredential(response) {
  try {
    const data = await fetch((CFG.RELAY_URL || "").replace(/\/$/, "") + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential }),
    }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
    sessionStorage.setItem(TOKEN_KEY, data.token);  // sessionStorage에만 저장
    enterMain();
  } catch (e) {
    $("login-msg").textContent = "로그인에 실패했어요. 허용된 이메일인지 확인해 주세요.";
  }
}

function initLogin() {
  if (!CFG.GOOGLE_CLIENT_ID || !CFG.RELAY_URL) {
    $("login-msg").textContent =
      "config.js에 GOOGLE_CLIENT_ID와 RELAY_URL을 먼저 넣어 주세요.";
    return;
  }
  const wait = setInterval(() => {
    if (window.google?.accounts?.id) {
      clearInterval(wait);
      google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID, callback: onGoogleCredential,
      });
      google.accounts.id.renderButton($("google-btn"),
        { theme: "outline", size: "large", text: "signin_with" });
    }
  }, 200);
}

/* ---------- 화면 ---------- */
function enterMain() {
  $("login-view").hidden = true;
  $("main-view").hidden = false;
  applyMode();
  refreshOffice(); refreshRoom();
  clearInterval(officeTimer); clearInterval(roomTimer);
  officeTimer = setInterval(refreshOffice, 25000);  // 25초 폴링
  roomTimer = setInterval(refreshRoom, 28000);      // 28초 피드 동기화
}

function switchTab(room) {
  $("tab-office").classList.toggle("active", !room);
  $("tab-room").classList.toggle("active", room);
  $("office-pane").hidden = room;
  $("room-pane").hidden = !room;
  if (room) refreshRoom(); else refreshOffice();
}

function applyMode() {
  const meeting = mode === "meeting";
  $("mode-single").classList.toggle("active", !meeting);
  $("mode-meeting").classList.toggle("active", meeting);
  $("turn-pills").hidden = !meeting;
  document.querySelectorAll(".pill.turn").forEach((b) =>
    b.classList.toggle("active", Number(b.dataset.turns) === turns));
  $("mode-hint").textContent = meeting
    ? `🤝 뮤즈와 피클AI가 ${turns}턴 동안 번갈아 회의해요.`
    : "💬 한 번 묻고 답을 받아요.";
  $("message").placeholder = meeting
    ? `회의 주제를 입력하세요 (${turns}턴)` : "지시 내용을 입력하세요";
  sessionStorage.setItem(MODE_KEY, mode);
  sessionStorage.setItem(TURNS_KEY, String(turns));
}

function bubble(cls, name, text, tag) {
  const row = document.createElement("div");
  row.className = "row " + (cls === "me" ? "me" : "them");
  if (name) {
    const n = document.createElement("div"); n.className = "name"; n.textContent = name;
    row.appendChild(n);
  }
  const b = document.createElement("div");
  b.className = "bubble " + cls; b.textContent = text;
  row.appendChild(b);
  if (tag) {
    const t = document.createElement("div"); t.className = "meeting-tag"; t.textContent = tag;
    row.appendChild(t);
  }
  return row;
}

function badge(text) {
  const d = document.createElement("div");
  d.className = "badge"; d.textContent = text;
  return d;
}

const whoOf = (item) => item.source === "pickle"
  ? { cls: "pickle", name: "🥒 피클AI" }
  : { cls: "muse", name: "☁️ 메타 뮤즈" };

/* 비서실 지시: 내 질문 + 도착한 답, 표시 즉시 ack */
async function refreshOffice() {
  if ($("main-view").hidden) return;
  try {
    const { items } = await api("/api/agent-chat/feed");
    const log = $("office-log"); log.innerHTML = "";
    const mine = items.filter((i) => !i.meeting_id);
    for (const i of mine) {
      log.appendChild(bubble("me", "나", i.message));
      if (i.status === "done" && i.reply) {
        const w = whoOf(i);
        log.appendChild(bubble(w.cls, w.name, i.reply));
        if (!i.acked && !shownReplyIds.has(i.id)) {
          shownReplyIds.add(i.id);
          api("/api/muse-chat/ack", { method: "POST", body: JSON.stringify({ id: i.id }) })
            .catch(() => {});
        }
      }
    }
    const waiting = mine.some((i) => i.status === "pending");
    $("status-line").textContent = waiting ? "다음 답변을 기다려요…" : "";
  } catch (e) { /* 다음 폴링에서 재시도 */ }
}

/* 에이전트 채팅방: 전체 피드 말풍선, 회의 중계문은 가운데 배지로 접기 */
async function refreshRoom() {
  if ($("main-view").hidden) return;
  try {
    const { items } = await api("/api/agent-chat/feed");
    const log = $("room-log"); log.innerHTML = "";
    let waiting = false;
    for (const i of items) {
      if (i.meeting_id && i.turn_index >= 2) {
        const to = i.source === "pickle" ? "피클AI" : "메타 뮤즈";
        log.appendChild(badge(`🤝 회의 ${i.turn_index}/${i.meeting_turns} · ${to}에게 전달 중`));
      } else {
        const text = i.meeting_id ? (i.topic || i.message) : i.message;
        log.appendChild(bubble("me", "나", text,
          i.meeting_id ? `🤝 회의 ${i.turn_index}/${i.meeting_turns}` : null));
      }
      if (i.status === "done" && i.reply) {
        const w = whoOf(i);
        log.appendChild(bubble(w.cls, w.name, i.reply,
          i.meeting_id ? `🤝 회의 ${i.turn_index}/${i.meeting_turns}` : null));
      } else {
        waiting = true;
      }
    }
    $("status-line").textContent = waiting ? "다음 답변을 기다려요…" : "";
    log.lastElementChild?.scrollIntoView({ block: "end" });
  } catch (e) { /* 다음 동기화에서 재시도 */ }
}

/* ---------- 이벤트 ---------- */
$("logout").addEventListener("click", () => logout(""));
$("tab-office").addEventListener("click", () => switchTab(false));
$("tab-room").addEventListener("click", () => switchTab(true));
$("mode-single").addEventListener("click", () => { mode = "single"; applyMode(); });
$("mode-meeting").addEventListener("click", () => { mode = "meeting"; applyMode(); });
document.querySelectorAll(".pill.turn").forEach((b) =>
  b.addEventListener("click", () => { turns = Number(b.dataset.turns); applyMode(); }));

$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const message = $("message").value.trim();
  if (!message) return;
  const body = mode === "meeting"
    ? { message, source: "agent-room", meeting_turns: turns }
    : { message, source: $("target").value, meeting_turns: 1 };
  try {
    await api("/api/muse-chat/send", { method: "POST", body: JSON.stringify(body) });
    $("message").value = "";
    if (mode === "meeting") switchTab(true);
    refreshOffice(); refreshRoom();
  } catch (err) {
    $("status-line").textContent = "보내지 못했어요. 잠시 후 다시 시도해 주세요.";
  }
});

if (sessionStorage.getItem(TOKEN_KEY)) enterMain(); else initLogin();
