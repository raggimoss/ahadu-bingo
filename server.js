require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const TelegramBot = require('node-telegram-bot-api');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const BOT_TOKEN = process.env.BOT_TOKEN || 'YOUR_BOT_TOKEN_HERE';
const WEB_APP_URL = process.env.WEB_APP_URL || 'https://your-domain.com';

let bot = null;
if (BOT_TOKEN && BOT_TOKEN !== 'YOUR_BOT_TOKEN_HERE') {
  bot = new TelegramBot(BOT_TOKEN, { polling: true });
}

function generateCartela(cardId) {
  let seed = Number(cardId) * 9301 + 49297;
  function rand() {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  }
  const ranges = [
    { min: 1, max: 15 },
    { min: 16, max: 30 },
    { min: 31, max: 45 },
    { min: 46, max: 60 },
    { min: 61, max: 75 }
  ];
  const cols = [];
  for (let c = 0; c < 5; c++) {
    const pool = [];
    for (let n = ranges[c].min; n <= ranges[c].max; n++) pool.push(n);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
    }
    cols.push(pool.slice(0, 5));
  }
  const board = [];
  for (let r = 0; r < 5; r++) {
    const row = [];
    for (let c = 0; c < 5; c++) row.push(r === 2 && c === 2 ? 'FREE' : cols[c][r]);
    board.push(row);
  }
  return board;
}
const WIN_LINES = [, [5, 6, 7, 8, 9], [10, 11, 12, 13, 14], [15, 16, 17, 18, 19], [20, 21, 22, 23, 24],
, [1, 6, 11, 16, 21], [2, 7, 12, 17, 22], [3, 8, 13, 18, 23], [4, 9, 14, 19, 24],
, [4, 8, 12, 16, 20], [0, 4, 20, 24], [6, 8, 16, 18]
];

function getWinDetails(cardId, calledList, roomKey) {
  if (!Array.isArray(calledList) || calledList.length === 0) return null;
  const lastNum = Number(calledList[calledList.length - 1]);
  const prevList = calledList.slice(0, -1);
  const board = generateCartela(cardId);
  const flat = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) flat.push(board[r][c]);
  }

  function isLineComplete(line, list) {
    return line.every((idx) => {
      const val = flat[idx];
      return val === 'FREE' || list.includes(Number(val));
    });
  }

  if (String(roomKey) === '50') {
    const allIdx = Array.from({ length: 25 }, (_, i) => i);
    if (isLineComplete(allIdx, calledList) && !isLineComplete(allIdx, prevList)) {
      return allIdx;
    }
    return null;
  }

  for (const line of WIN_LINES) {
    const hasLastNum = line.some((idx) => Number(flat[idx]) === lastNum);
    if (!hasLastNum) continue;
    if (isLineComplete(line, calledList) && !isLineComplete(line, prevList)) {
      return line;
    }
  }
  return null;
}
const DATA_FILE = path.join(__dirname, 'data.json');
let users = {};

function loadUsers() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      users = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch (e) {
    users = {};
  }
}

function saveUsers() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(users, null, 2));
  } catch (e) {}
}

function getUser(userId, firstName = 'ተጫዋች', username = '') {
  const uid = String(userId);
  if (!users[uid]) {
    users[uid] = {
      id: uid,
      name: firstName,
      username: username,
      balance: 10
    };
    saveUsers();
  } else {
    if (firstName) users[uid].name = firstName;
    if (username) users[uid].username = username;
  }
  return users[uid];
}

loadUsers();

const rooms = {
  '10': { active: false, closing: false, timer: 30, taken: [], players: {}, pot: 0, called: [], pendingWinners: [], winTimeout: null },
  '20': { active: false, closing: false, timer: 30, taken: [], players: {}, pot: 0, called: [], pendingWinners: [], winTimeout: null },
  '50': { active: false, closing: false, timer: 0, timerText: '🟢 እሁድ 10:00', taken: [], players: {}, pot: 0, called: [], pendingWinners: [], winTimeout: null }
};
setInterval(() => {
  ['10', '20'].forEach((r) => {
    const room = rooms[r];
    if (!room.active && !room.closing) {
      if (room.timer > 0) {
        room.timer--;
      } else {
        const totalCards = Object.values(room.players).reduce((sum, arr) => sum + arr.length, 0);
        if (totalCards >= 2) {
          startBingoGame(r);
        } else {
          room.timer = 30;
        }
      }
    }
  });

  const payload = {};
  Object.keys(rooms).forEach((k) => {
    const rm = rooms[k];
    payload[k] = {
      active: rm.active,
      timer: rm.timer,
      timerText: rm.timerText,
      taken: rm.taken,
      playersCount: Object.keys(rm.players).length,
      pot: rm.pot,
      called: rm.called
    };
  });
  io.emit('lobby_state', payload);
}, 1000);
function startBingoGame(r) {
  const room = rooms[r];
  room.active = true;
  room.closing = false;
  room.called = [];
  room.pendingWinners = [];
  if (room.winTimeout) { clearTimeout(room.winTimeout); room.winTimeout = null; }
  io.emit('game_started', { room: r, pot: room.pot, playersCount: Object.keys(room.players).length });
  const interval = setInterval(() => {
    if (!room.active) return clearInterval(interval);
    if (room.closing) return;
    let num;
    do { num = Math.floor(Math.random() * 75) + 1; } while (room.called.includes(num));
    room.called.push(num);
    io.emit('number_called', {
      room: r,
      current: num,
      called: room.called,
      last5: room.called.slice(-6, -1).reverse(),
      pot: room.pot,
      playersCount: Object.keys(room.players).length
    });
    if (room.called.length >= 75) {
      room.active = false;
      room.closing = false;
      room.timer = 30;
      room.taken = [];
      room.players = {};
      room.pot = 0;
      room.called = [];
      clearInterval(interval);
      io.emit('game_over', {
        room: r,
        noWinner: true,
        winners: [],
        closingNumber: num,
        callCount: 75,
        calledList: [],
        totalPrize: 0,
        sharePrize: 0
      });
    }
  }, 5000);
}

io.on('connection', (socket) => {
  socket.on('register_user', (d) => {
    const u = getUser(d.userId, d.firstName, d.username);
    socket.emit('balance_update', u.balance);
  });
  socket.on('pick_cartela', (d) => {
    const r = rooms[String(d.room)], u = getUser(d.userId), cost = Number(d.room);
    if (!r || r.active || r.taken.includes(d.cartela)) return;
    if (u.balance < cost) return socket.emit('insufficient_balance', { required: cost });
    u.balance -= cost; r.taken.push(d.cartela); r.pot += cost;
    if (!r.players[d.userId]) r.players[d.userId] = [];
    r.players[d.userId].push(d.cartela);
    saveUsers();
    socket.emit('balance_update', u.balance);
    socket.emit('cartela_picked', { cartela: d.cartela, mine: true });
    io.emit('cartela_taken_global', { room: String(d.room), cartela: d.cartela });
  });
  socket.on('unpick_cartela', (d) => {
    if (String(d.room) === '50') return;
    const r = rooms[String(d.room)], u = getUser(d.userId), cost = Number(d.room);
    if (!r || r.active || !r.players[d.userId] || !r.players[d.userId].includes(d.cartela)) return;
    r.players[d.userId] = r.players[d.userId].filter((c) => c !== d.cartela);
    if (r.players[d.userId].length === 0) delete r.players[d.userId];
    r.taken = r.taken.filter((c) => c !== d.cartela);
    r.pot -= cost;
    u.balance += cost;
    saveUsers();
    socket.emit('balance_update', u.balance);
    socket.emit('cartela_unpicked', { cartela: d.cartela });
    io.emit('cartela_freed_global', { room: String(d.room), cartela: d.cartela });
  });
  socket.on('claim_bingo', (d) => {
    const roomKey = String(d.room), r = rooms[roomKey], cardId = Number(d.cartela);
    if (!r || !r.active) return;
    const userCards = r.players[String(d.userId)] || [];
    if (!userCards.includes(cardId)) return;

    const winLine = getWinDetails(cardId, r.called, roomKey);
    if (!winLine) {
      return socket.emit('bingo_not_yet', { cartela: cardId, lastNum: r.called.at(-1) });
    }

    const markedNums = Array.isArray(d.marked) ? d.marked.map(Number) : [];
    const board = generateCartela(cardId);
    const flat = [];
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) flat.push(board[row][col]);
    }
    const allMarked = winLine.every((idx) => {
      const val = flat[idx];
      return val === 'FREE' || markedNums.includes(Number(val));
    });
    if (!allMarked) {
      return socket.emit('bingo_not_yet', { cartela: cardId, unMarked: true });
    }

    r.closing = true;
    const alreadyClaimed = r.pendingWinners.some((w) => w.userId === String(d.userId) && w.cartela === cardId);
    if (alreadyClaimed) return;

    const u = getUser(d.userId);
    const lastNum = r.called.at(-1);
    r.pendingWinners.push({
      userId: String(d.userId),
      name: u.name,
      username: u.username ? '@' + u.username : 'የለም',
      cartela: cardId,
      closingNumber: lastNum,
      winLine: winLine
    });

    if (!r.winTimeout) {
      r.winTimeout = setTimeout(() => {
        const winners = r.pendingWinners;
        const totalPrize = Math.floor(r.pot * 0.8);
        const share = Math.floor(totalPrize / winners.length);
        const closingNum = winners.at(0).closingNumber;
        const calledSnapshot = r.called.slice();

        winners.forEach((w) => {
          const wu = getUser(w.userId);
          wu.balance += share;
          io.emit('balance_update_user', { userId: w.userId, balance: wu.balance });
        });
        saveUsers();

        r.active = false;
        r.closing = false;
        r.timer = 30;
        r.taken = [];
        r.players = {};
        r.pot = 0;
        r.called = [];
        r.pendingWinners = [];
        r.winTimeout = null;

        io.emit('game_over', {
          room: roomKey,
          winners: winners,
          closingNumber: closingNum,
          callCount: calledSnapshot.length,
          calledList: calledSnapshot,
          totalPrize: totalPrize,
          sharePrize: share
        });
      }, 1500);
    }
  });
});
if (bot) {
  bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;
    const u = getUser(chatId, msg.from.first_name, msg.from.username);
    bot.sendMessage(chatId, `🎱 እንኳን ደህና መጡ ወደ AHADU BINGO!\n💰 ቀሪ ሂሳብ: ${u.balance} ብር`, {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🎮 ጨዋታ ክፈት (Play Bingo)', web_app: { url: `${WEB_APP_URL}?uid=${chatId}` } }]
        ]
      }
    });
  });

  bot.onText(/\/balance/, (msg) => {
    const chatId = msg.chat.id;
    const u = getUser(chatId, msg.from.first_name, msg.from.username);
    bot.sendMessage(chatId, `💰 የአሁኑ ቀሪ ሂሳብዎ: *${u.balance} ብር*`, { parse_mode: 'Markdown' });
  });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('AHADU BINGO Server running on port ' + PORT));
<!DOCTYPE html>
<html lang="am">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AHADU BINGO</title>
  <script src="https://telegram.org"></script>
  <script src="/socket.io/socket.io.js"></script>
  <style>
    * { box-sizing: border-box; font-family: system-ui, sans-serif; }
    body { margin: 0; background: #0f172a; color: #f8fafc; padding-bottom: 44px; }
    .header { background: #1e293b; padding: 8px 12px; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; border-bottom: 1px solid #334155; }
    .header-left { display: flex; justify-content: flex-start; }
    .brand { font-size: 16px; font-weight: bold; color: #facc15; text-align: center; }
    .header-right { display: flex; justify-content: flex-end; }
    .balance-badge { background: #16a34a; padding: 4px 10px; border-radius: 20px; font-weight: bold; font-size: 12px; }
    .back-btn { background: #475569; color: #fff; border: none; padding: 4px 9px; border-radius: 6px; font-size: 11px; font-weight: bold; cursor: pointer; }
    .container { padding: 8px; max-width: 780px; margin: auto; }
    .welcome-banner { background: linear-gradient(135deg, #1e293b, #0f172a); border: 1px solid #facc15; border-radius: 14px; padding: 14px 12px; text-align: center; margin-bottom: 12px; }
    .welcome-title { font-size: 19px; font-weight: 900; color: #facc15; margin: 0 0 4px 0; }
    .welcome-sub { font-size: 12px; color: #cbd5e1; margin: 0; }
    .room-card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px; margin-bottom: 14px; cursor: pointer; }
    .room-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
    .room-title { font-size: 18px; font-weight: bold; color: #38bdf8; }
    .room-timer { background: #334155; padding: 4px 10px; border-radius: 8px; font-size: 13px; color: #facc15; font-weight: bold; }
    .room-timer.live { background: #dc2626; color: #fff; }
    .room-info { font-size: 13px; color: #cbd5e1; display: flex; justify-content: space-between; }
    .select-live-bar { display: flex; justify-content: space-between; align-items: center; background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 6px 10px; margin-top: 6px; font-size: 12px; }
    .grid-400 { display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px; margin-top: 6px; max-height: 410px; overflow-y: auto; background: #1e293b; padding: 8px; border-radius: 10px; border: 1px solid #334155; }
    .c-btn { background: #334155; color: #fff; border: none; padding: 8px 0; border-radius: 5px; font-size: 11px; font-weight: bold; cursor: pointer; }
    .c-btn.taken { background: #ef4444; opacity: 0.7; }
    .c-btn.mine { background: #22c55e; color: #000; }
    .mb-head { text-align: center; font-weight: 900; font-size: 10px; padding: 2px 0; border-radius: 3px; color: #000; }
    .bottom-bar { position: fixed; bottom: 0; left: 0; right: 0; background: #1e293b; padding: 7px 12px; border-top: 1px solid #334155; z-index: 20; font-size: 12px; }
    .mini-badge { background: #facc15; color: #000; padding: 2px 8px; border-radius: 12px; font-weight: 900; font-size: 11px; margin-left: 6px; display: inline-block; }
    .top-game-stats { display: flex; justify-content: space-between; align-items: center; background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 5px 7px; margin-bottom: 6px; font-size: 10.5px; gap: 3px; }
    .top-stat-item { display: flex; align-items: center; gap: 2px; }
    .sound-btn { background: #334155; color: #facc15; border: 1px solid #475569; padding: 3px 7px; border-radius: 7px; font-size: 10.5px; font-weight: bold; cursor: pointer; }
    .sound-btn.muted { background: #7f1d1d; color: #fca5a5; border-color: #ef4444; }
    .play-top-calls { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
    .last3-box { flex: 1.05; min-width: 120px; background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 5px 3px; display: flex; flex-direction: column; align-items: center; justify-content: center; }
    .last3-title { font-size: 9px; color: #94a3b8; font-weight: bold; margin-bottom: 3px; }
    .last3-balls { display: flex; gap: 3px; align-items: center; justify-content: center; }
    .l3-ball { width: 32px; height: 32px; border-radius: 50%; background: #334155; border: 1.5px solid #475569; color: #38bdf8; font-size: 9.5px; font-weight: 900; display: flex; justify-content: center; align-items: center; }
    .l3-ball.newest { background: #facc15; color: #000; border-color: #fff; box-shadow: 0 0 6px rgba(250, 204, 21, 0.8); }
    .l3-ball.empty { opacity: 0.35; color: #94a3b8; }
    .call-circle-wrap { flex: 1.45; display: flex; justify-content: center; align-items: center; background: #1e293b; border: 1px solid #334155; padding: 4px; border-radius: 10px; }
    .call-circle { width: 56px; height: 56px; border-radius: 50%; background: radial-gradient(circle at 30% 30%, #fef08a, #facc15 55%, #ca8a04); border: 2.5px solid #fff; box-shadow: 0 0 12px rgba(250, 204, 21, 0.65); display: flex; flex-direction: column; justify-content: center; align-items: center; color: #000; }
    .call-circle-label { font-size: 8.5px; font-weight: 900; opacity: 0.85; line-height: 1; }
    .current-num { font-size: 16.5px; font-weight: 900; color: #000; line-height: 1.15; }
    .play-layout { display: flex; gap: 6px; align-items: flex-start; }
    .play-left { flex: 1.05; min-width: 120px; display: flex; flex-direction: column; gap: 6px; }
    .play-right { flex: 1.45; min-width: 0; }
    .master-board { background: #1e293b; border: 1px solid #334155; padding: 4px; border-radius: 9px; }
    .mb-grid-75 { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2px; }
    .m-head { text-align: center; font-weight: 900; font-size: 10.5px; padding: 2.5px 0; border-radius: 3px; color: #000; margin-bottom: 1.5px; }
    .m-cell { background: #0f172a; color: #475569; text-align: center; font-size: 10px; font-weight: bold; padding: 4px 0; border-radius: 2.5px; }
    .m-cell.lit { background: #22c55e; color: #000; font-weight: 900; }
    .m-cell.latest { background: #facc15 !important; color: #000 !important; font-weight: 900; }
    .auto-mark-btn { width: 100%; background: #334155; color: #cbd5e1; border: 1.5px solid #475569; padding: 7px 4px; border-radius: 8px; font-size: 11px; font-weight: 900; cursor: pointer; text-align: center; }
    .auto-mark-btn.on { background: #16a34a; color: #fff; border-color: #4ade80; }
    .boards-wrap { display: flex; flex-direction: column; gap: 6px; }
    .bingo-card { background: #1e293b; border: 1.5px solid #334155; border-radius: 8px; padding: 5px 4px; }
    .card-label { font-size: 10.5px; font-weight: bold; color: #facc15; margin-bottom: 3px; text-align: center; line-height: 1.1; }
    .b-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2px; }
    .b-head { text-align: center; font-weight: 900; font-size: 10.5px; padding: 2.5px 0; border-radius: 3px; color: #000; }
    .bh-B { background: #38bdf8; } .bh-I { background: #f472b6; } .bh-N { background: #facc15; } .bh-G { background: #4ade80; } .bh-O { background: #fb923c; }
    .b-cell { background: #0f172a; border: 1px solid #334155; color: #fff; padding: 5.5px 0; text-align: center; font-size: 11px; font-weight: bold; border-radius: 3px; cursor: pointer; user-select: none; line-height: 1.1; }
    .b-cell.marked { background: #22c55e; color: #000; border-color: #22c55e; }
    .b-cell.free { background: #facc15; color: #000; font-size: 7.5px; }
    .card-bingo-btn { width: 100%; background: #facc15; color: #000; border: none; padding: 6.5px 4px; font-size: 11.5px; font-weight: 900; border-radius: 6px; margin-top: 5px; cursor: pointer; }
    .card-bingo-btn.missed-alert { background: #ef4444 !important; color: #fff !important; }
    .spectate-note { background: #334155; color: #facc15; padding: 10px; border-radius: 8px; text-align: center; font-size: 12px; }
    .hidden { display: none !important; }
    .modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.88); display: flex; justify-content: center; align-items: center; z-index: 100; padding: 12px; }
    .winner-card { background: #1e293b; border: 2px solid #facc15; border-radius: 16px; padding: 14px; width: 100%; max-width: 360px; text-align: center; max-height: 92vh; overflow-y: auto; }
    .winner-row { background: #0f172a; padding: 7px 10px; border-radius: 8px; margin-bottom: 6px; display: flex; justify-content: space-between; font-size: 13px; }
    .winner-slider { display: flex; gap: 10px; overflow-x: auto; scroll-snap-type: x mandatory; padding-bottom: 4px; }
    .winner-box-item { flex: 0 0 100%; scroll-snap-align: center; background: #0f172a; border: 1px solid #334155; border-radius: 10px; padding: 10px; text-align: left; }
    .swipe-hint { font-size: 11px; color: #facc15; margin-bottom: 6px; font-weight: bold; }
    .win-board-wrap { max-width: 210px; margin: 8px auto 2px auto; }
    .win-b-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 3px; }
    .wb-cell { background: #1e293b; border: 1px solid #334155; color: #94a3b8; text-align: center; font-size: 11px; font-weight: bold; padding: 5px 0; border-radius: 4px; }
    .wb-cell.called { background: #14532d; color: #86efac; border-color: #166534; }
    .wb-cell.win-line { background: #facc15 !important; color: #000 !important; border: 2px solid #fff !important; font-weight: 900; }
    .close-modal-btn { width: 100%; background: #22c55e; color: #000; border: none; padding: 11px; font-size: 15px; font-weight: bold; border-radius: 10px; margin-top: 8px; cursor: pointer; }
  </style>
</head>
<body>
<div class="header">
  <div class="header-left">
    <button class="back-btn hidden" id="top-back-btn" onclick="goHome()">← ተመለስ</button>
  </div>
  <div class="brand">🎱 AHADU BINGO</div>
  <div class="header-right">
    <div class="balance-badge"><span id="bal">10</span> ብር</div>
  </div>
</div>
<div class="container">
  <div id="home-view">
    <div class="welcome-banner">
      <h2 class="welcome-title">🎱 እንኳን ደህና መጡ ወደ AHADU BINGO!</h2>
      <p class="welcome-sub">መልካም ዕድል! የሚፈልጉትን ጨዋታ ይምረጡ</p>
    </div>
    <div class="room-card" onclick="openRoom('10')">
      <div class="room-top"><span class="room-title">10 ብር ጨዋታ</span><span class="room-timer" id="timer-10">30 ሰከንድ</span></div>
      <div class="room-info"><span>ተጫዋቾች: <b id="players-10">0</b></span><span>ደራሽ: <b id="pot-10">0</b> ብር</span></div>
    </div>
    <div class="room-card" onclick="openRoom('20')">
      <div class="room-top"><span class="room-title">20 ብር ጨዋታ</span><span class="room-timer" id="timer-20">30 ሰከንድ</span></div>
      <div class="room-info"><span>ተጫዋቾች: <b id="players-20">0</b></span><span>ደራሽ: <b id="pot-20">0</b> ብር</span></div>
    </div>
    <div class="room-card" onclick="openRoom('50')">
      <div class="room-top"><span class="room-title">50 ብር (የእሁድ ልዩ)</span><span class="room-timer" id="timer-50">🟢 እሁድ 10:00</span></div>
      <div class="room-info"><span>ተጫዋቾች: <b id="players-50">0</b></span><span>ደራሽ: <b id="pot-50">0</b> ብር</span></div>
    </div>
  </div>
  <div id="select-view" class="hidden">
    <div style="display:flex; justify-content:space-between; align-items:center;">
      <h4 style="margin:0;" id="room-header">ካርቴላ ይምረጡ (ከፍተኛ 2)</h4>
      <span class="room-timer" id="room-countdown">30s</span>
    </div>
    <div class="select-live-bar">
      <span>👥 ተጫዋቾች: <b id="select-players" style="color:#38bdf8;">0</b></span>
      <span>💰 ደራሽ: <b id="select-pot" style="color:#22c55e;">0</b> ብር</span>
    </div>
    <div class="grid-400" id="cartela-grid"></div>
  </div>
  <div id="play-view" class="hidden">
    <div class="top-game-stats">
      <div class="top-stat-item"><span>💰 ደራሽ:</span><b id="live-pot" style="color:#22c55e;">0 ብር</b></div>
      <div class="top-stat-item"><span>👥 ሰው:</span><b id="live-players" style="color:#38bdf8;">0</b></div>
      <div class="top-stat-item"><span>🔢 ጥሪ:</span><b id="top-call-count" style="color:#facc15;">0/75</b></div>
      <button class="sound-btn" id="sound-toggle-btn" onclick="toggleSound()">🔊 ድምጽ</button>
    </div>
    <div class="play-top-calls">
      <div class="last3-box">
        <span class="last3-title">የመጨረሻ 3</span>
        <div class="last3-balls" id="last3-balls-wrap"></div>
      </div>
      <div class="call-circle-wrap">
        <div class="call-circle">
          <span class="call-circle-label" id="call-count-label">ጥሪ #0</span>
          <div class="current-num" id="curr-num">--</div>
        </div>
      </div>
    </div>
    <div class="play-layout">
      <div class="play-left">
        <div class="master-board">
          <div class="mb-grid-75" id="master-bingo-grid"></div>
        </div>
        <button class="auto-mark-btn" id="auto-mark-toggle-btn" onclick="toggleAutoMark()">🤖 Auto: OFF</button>
      </div>
      <div class="play-right">
        <div class="boards-wrap" id="my-boards"></div>
        <div class="spectate-note hidden" id="spectate-note">👀 ጨዋታውን በቀጥታ እየተመለከቱ ነው</div>
      </div>
    </div>
  </div>
</div>
<div class="modal-overlay hidden" id="winner-modal">
  <div class="winner-card">
    <h2 style="color:#facc15; margin-top:0; margin-bottom:8px; font-size:18px;" id="w-title">🏆 ቢንጎ አሸናፊ!</h2>
    <div class="winner-row"><span>የዘጋበት ቁጥር:</span><b id="w-closing-num" style="color:#facc15;">--</b></div>
    <div class="winner-row"><span>ጠቅላላ ደራሽ:</span><b id="w-total-prize" style="color:#22c55e;">0 ብር</b></div>
    <div class="swipe-hint hidden" id="w-swipe-hint">👉 ሌሎች አሸናፊዎችን ለማየት ወደ ጎን ይሳቡ</div>
    <div class="winner-slider" id="w-list"></div>
    <div id="w-auto-close-msg" style="font-size:11px; color:#94a3b8; margin-top:6px;">⏳ በ 8 ሰከንድ ውስጥ ወደ ቀጣይ ጨዋታ ይወስድዎታል...</div>
    <button class="close-modal-btn" onclick="closeWinnerModal()">እሺ</button>
  </div>
</div>
<div class="bottom-bar">የያዙት ካርቴላ: <span id="selected-badges">ምንም</span></div>
<script>
  const tg = window.Telegram ? window.Telegram.WebApp : null;
  if (tg) tg.expand();
  const socket = io();
  const uObj = (tg && tg.initDataUnsafe && tg.initDataUnsafe.user) ? tg.initDataUnsafe.user : {};
  const userId = String(new URLSearchParams(window.location.search).get('uid') || uObj.id || 'test_user_1');
  let currentRoom = null, myCartelas = [], state = {}, isMuted = false, isAutoMark = false, lastCalledList = [], winAutoTimer = null;

  const activePlayer = new Audio();
  const goodBingoAudio = new Audio('/sounds/good_bingo.m4a?v=3');

  function toggleSound() {
    isMuted = !isMuted;
    const btn = document.getElementById('sound-toggle-btn');
    if (isMuted) {
      activePlayer.pause();
      goodBingoAudio.pause();
      btn.innerText = '🔇 ዝም';
      btn.classList.add('muted');
    } else {
      btn.innerText = '🔊 ድምጽ';
      btn.classList.remove('muted');
    }
  }

  function playVoice(n) {
    if (isMuted) return;
    const pad = String(n).padStart(3, '0');
    activePlayer.src = '/sounds/Voice%20' + pad + '.m4a?v=2';
    activePlayer.play().catch(function() {
      activePlayer.src = '/sounds/' + n + '.m4a?v=2';
      activePlayer.play().catch(function() {});
    });
  }

  function playGoodBingo() {
    if (isMuted) return;
    activePlayer.pause();
    goodBingoAudio.currentTime = 0;
    goodBingoAudio.play().catch(function() {
      const alt = new Audio('/sounds/good_bingo.mp3?v=3');
      alt.play().catch(function() {});
    });
  }

  function formatCall(n) {
    if (!n) return '--';
    if (n <= 15) return 'B-' + n;
    if (n <= 30) return 'I-' + n;
    if (n <= 45) return 'N-' + n;
    if (n <= 60) return 'G-' + n;
    return 'O-' + n;
  }

  function generateCartela(cardId) {
    let seed = Number(cardId) * 9301 + 49297;
    function rand() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
    const ranges = [{ min: 1, max: 15 }, { min: 16, max: 30 }, { min: 31, max: 45 }, { min: 46, max: 60 }, { min: 61, max: 75 }];
    const cols = [];
    for (let c = 0; c < 5; c++) {
      const pool = [];
      for (let n = ranges[c].min; n <= ranges[c].max; n++) pool.push(n);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
      }
      cols.push(pool.slice(0, 5));
    }
    const board = [];
    for (let r = 0; r < 5; r++) {
      const row = [];
      for (let c = 0; c < 5; c++) row.push((r === 2 && c === 2) ? 'FREE' : cols[c][r]);
      board.push(row);
    }
    return board;
  }

  const WIN_LINES_CLIENT = [
    '0,1,2,3,4', '5,6,7,8,9', '10,11,12,13,14', '15,16,17,18,19', '20,21,22,23,24',
    '0,5,10,15,20', '1,6,11,16,21', '2,7,12,17,22', '3,8,13,18,23', '4,9,14,19,24',
    '0,6,12,18,24', '4,8,12,16,20', '0,4,20,24', '6,8,16,18'
  ].map(function(s) { return s.split(',').map(Number); });

  function getMarkedNumsForCard(cardId) {
    const nums = [];
    document.querySelectorAll('#bingo-card-' + cardId + ' .b-cell.marked[data-num]').forEach(function(el) {
      nums.push(Number(el.getAttribute('data-num')));
    });
    return nums;
  }

  function canCardWinRightNow(cardId, calledList) {
    if (!calledList || calledList.length === 0) return false;
    const lastNum = Number(calledList[calledList.length - 1]);
    const prevList = calledList.slice(0, -1);
    const markedNums = getMarkedNumsForCard(cardId);
    const board = generateCartela(cardId);
    const flat = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) flat.push(board[r][c]);
    }
    function isCompleteAndMarked(line, list) {
      return line.every(function(idx) {
        const v = flat[idx];
        if (v === 'FREE') return true;
        const n = Number(v);
        return list.includes(n) && markedNums.includes(n);
      });
    }
    function isCalledOnly(line, list) {
      return line.every(function(idx) {
        const v = flat[idx];
        return v === 'FREE' || list.includes(Number(v));
      });
    }
    if (String(currentRoom) === '50') {
      const allIdx = [];
      for (let i = 0; i < 25; i++) allIdx.push(i);
      return isCompleteAndMarked(allIdx, calledList) && !isCalledOnly(allIdx, prevList);
    }
    for (let i = 0; i < WIN_LINES_CLIENT.length; i++) {
      const line = WIN_LINES_CLIENT[i];
      if (!line.some(function(idx) { return Number(flat[idx]) === lastNum; })) continue;
      if (isCompleteAndMarked(line, calledList) && !isCalledOnly(line, prevList)) return true;
    }
    return false;
  }

  function checkMissedBingoButtons(calledList) {
    myCartelas.forEach(function(cid) {
      const btn = document.getElementById('bingo-btn-' + cid);
      if (!btn) return;
      if (canCardWinRightNow(cid, calledList)) {
        btn.classList.add('missed-alert');
      } else {
        btn.classList.remove('missed-alert');
      }
    });
  }

  function toggleAutoMark() {
    isAutoMark = !isAutoMark;
    const btn = document.getElementById('auto-mark-toggle-btn');
    if (isAutoMark) {
      btn.innerText = '🤖 Auto: ON';
      btn.classList.add('on');
    } else {
      btn.innerText = '🤖 Auto: OFF';
      btn.classList.remove('on');
    }
  }

  function autoMarkNewNumber(num) {
    if (!isAutoMark || !num) return;
    document.querySelectorAll('#my-boards .b-cell[data-num="' + num + '"]').forEach(function(el) {
      el.classList.add('marked');
    });
  }
  function renderMyBoards() {
    const wrap = document.getElementById('my-boards');
    wrap.innerHTML = '';
    myCartelas.forEach(function(cid) {
      const board = generateCartela(cid);
      const card = document.createElement('div');
      card.className = 'bingo-card';
      card.id = 'bingo-card-' + cid;
      card.innerHTML = '<div class="card-label">ካርቴላ #' + cid + '</div>';
      const grid = document.createElement('div');
      grid.className = 'b-grid';
      ['B', 'I', 'N', 'G', 'O'].forEach(function(ltr) {
        const h = document.createElement('div');
        h.className = 'b-head bh-' + ltr; h.innerText = ltr;
        grid.appendChild(h);
      });
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          const val = board[r][c];
          const cell = document.createElement('div');
          if (val === 'FREE') {
            cell.className = 'b-cell free marked';
            cell.innerText = 'FREE';
          } else {
            cell.className = 'b-cell';
            cell.setAttribute('data-num', val);
            cell.innerText = val;
            cell.onclick = function() {
              const isMarked = !cell.classList.contains('marked');
              document.querySelectorAll('#my-boards .b-cell[data-num="' + val + '"]').forEach(function(el) {
                el.classList.toggle('marked', isMarked);
              });
              checkMissedBingoButtons(lastCalledList);
            };
          }
          grid.appendChild(cell);
        }
      }
      card.appendChild(grid);
      const bBtn = document.createElement('button');
      bBtn.className = 'card-bingo-btn';
      bBtn.id = 'bingo-btn-' + cid;
      bBtn.innerText = '🎉 BINGO (#' + cid + ')';
      bBtn.onclick = function() {
        const marked = getMarkedNumsForCard(cid);
        socket.emit('claim_bingo', { userId: userId, room: currentRoom, cartela: cid, marked: marked });
      };
      card.appendChild(bBtn);
      wrap.appendChild(card);
    });
  }

  function buildWinningCardHtml(cardId, winLine, calledList) {
    const board = generateCartela(cardId);
    const winSet = winLine || [];
    const called = calledList || [];
    let html = '<div class="win-board-wrap"><div class="win-b-grid">';
    ['B', 'I', 'N', 'G', 'O'].forEach(function(ltr) {
      html += '<div class="mb-head bh-' + ltr + '">' + ltr + '</div>';
    });
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const idx = r * 5 + c;
        const val = board[r][c];
        const isWinCell = winSet.includes(idx);
        const isCalledCell = val === 'FREE' || called.includes(Number(val));
        let cls = 'wb-cell';
        if (isWinCell) cls += ' win-line';
        else if (isCalledCell) cls += ' called';
        html += '<div class="' + cls + '">' + (val === 'FREE' ? 'FREE' : val) + '</div>';
      }
    }
    html += '</div></div>';
    return html;
  }
  function renderLast3Balls(called) {
    const wrap = document.getElementById('last3-balls-wrap');
    if (!wrap) return;
    const list = called || [];
    const last3 = list.slice(-3).reverse();
    let html = '';
    for (let i = 0; i < 3; i++) {
      const n = last3[i];
      if (n !== undefined) {
        html += '<div class="l3-ball' + (i === 0 ? ' newest' : '') + '">' + formatCall(n) + '</div>';
      } else {
        html += '<div class="l3-ball empty">--</div>';
      }
    }
    wrap.innerHTML = html;
  }

  function renderMasterBoard(called) {
    renderLast3Balls(called);
    const grid = document.getElementById('master-bingo-grid');
    if (!grid) return;
    const list = called || [];
    const latest = list.length > 0 ? list[list.length - 1] : null;
    let html = '';
    ['B', 'I', 'N', 'G', 'O'].forEach(function(ltr) {
      html += '<div class="m-head bh-' + ltr + '">' + ltr + '</div>';
    });
    for (let row = 0; row < 15; row++) {
      for (let col = 0; col < 5; col++) {
        const num = col * 15 + row + 1;
        let cls = 'm-cell';
        if (num === latest) cls += ' latest';
        else if (list.includes(num)) cls += ' lit';
        html += '<div class="' + cls + '">' + num + '</div>';
      }
    }
    grid.innerHTML = html;
  }

  socket.emit('register_user', { userId: userId, firstName: uObj.first_name || 'ተጫዋች', username: uObj.username || '' });
  socket.on('balance_update', function(b) { document.getElementById('bal').innerText = b; });
  socket.on('balance_update_user', function(d) { if (String(d.userId) === userId) document.getElementById('bal').innerText = d.balance; });

  socket.on('lobby_state', function(rooms) {
    state = rooms;
    ['10', '20'].forEach(function(r) {
      if (!rooms[r]) return;
      const el = document.getElementById('timer-' + r);
      el.innerText = rooms[r].active ? '🔴 እየተጫወቱ ነው' : rooms[r].timer + ' ሰከንድ';
      el.classList.toggle('live', rooms[r].active);
      document.getElementById('players-' + r).innerText = rooms[r].playersCount;
      document.getElementById('pot-' + r).innerText = Math.floor(rooms[r].pot * 0.8);
      if (currentRoom === r) {
        if (!rooms[r].active) document.getElementById('room-countdown').innerText = rooms[r].timer + ' ሰከንድ';
        document.getElementById('select-players').innerText = rooms[r].playersCount;
        document.getElementById('select-pot').innerText = Math.floor(rooms[r].pot * 0.8);
        document.getElementById('live-pot').innerText = Math.floor(rooms[r].pot * 0.8) + ' ብር';
        document.getElementById('live-players').innerText = rooms[r].playersCount;
      }
    });
    if (rooms['50']) {
      document.getElementById('players-50').innerText = rooms['50'].playersCount;
      document.getElementById('pot-50').innerText = Math.floor(rooms['50'].pot * 0.8);
      const t50 = document.getElementById('timer-50');
      if (rooms['50'].active) { t50.innerText = '🔴 እየተጫወቱ ነው'; t50.classList.add('live'); }
      else if (rooms['50'].timerText) {
        t50.innerText = rooms['50'].timerText; t50.classList.remove('live');
        if (currentRoom === '50') document.getElementById('room-countdown').innerText = rooms['50'].timerText;
      }
      if (currentRoom === '50') {
        document.getElementById('select-players').innerText = rooms['50'].playersCount;
        document.getElementById('select-pot').innerText = Math.floor(rooms['50'].pot * 0.8);
        document.getElementById('live-pot').innerText = Math.floor(rooms['50'].pot * 0.8) + ' ብር';
        document.getElementById('live-players').innerText = rooms['50'].playersCount;
      }
    }
  });

  function openRoom(amt) {
    const rKey = String(amt);
    currentRoom = rKey;
    const info = state[currentRoom];
    document.getElementById('home-view').classList.add('hidden');
    document.getElementById('play-view').classList.add('hidden');
    document.getElementById('top-back-btn').classList.remove('hidden');
    if (info && info.active) {
      showPlay(info.called || [], info.pot || 0, info.playersCount || 0);
      return;
    }
    document.getElementById('select-view').classList.remove('hidden');
    document.getElementById('room-header').innerText = amt + ' ብር ካርቴላ (ከፍተኛ 2)';
    if (info) {
      if (info.timer !== undefined) document.getElementById('room-countdown').innerText = info.timer + ' ሰከንድ';
      else if (info.timerText) document.getElementById('room-countdown').innerText = info.timerText;
      document.getElementById('select-players').innerText = info.playersCount || 0;
      document.getElementById('select-pot').innerText = Math.floor((info.pot || 0) * 0.8);
    }
    renderGrid(info ? info.taken : []);
  }
  function showPlay(called, pot, playersCount) {
    lastCalledList = called || [];
    document.getElementById('select-view').classList.add('hidden');
    document.getElementById('play-view').classList.remove('hidden');
    document.getElementById('top-back-btn').classList.remove('hidden');
    document.getElementById('curr-num').innerText = lastCalledList.length ? formatCall(lastCalledList[lastCalledList.length - 1]) : '--';
    document.getElementById('call-count-label').innerText = 'ጥሪ #' + lastCalledList.length;
    document.getElementById('top-call-count').innerText = lastCalledList.length + '/75';
    document.getElementById('live-pot').innerText = Math.floor((pot || 0) * 0.8) + ' ብር';
    document.getElementById('live-players').innerText = playersCount || 0;
    renderMasterBoard(lastCalledList);
    renderMyBoards();
    checkMissedBingoButtons(lastCalledList);
    const hasCards = myCartelas.length > 0;
    document.getElementById('spectate-note').classList.toggle('hidden', hasCards);
    document.getElementById('auto-mark-toggle-btn').classList.toggle('hidden', !hasCards);
  }

  function goHome() {
    currentRoom = null;
    document.getElementById('home-view').classList.remove('hidden');
    document.getElementById('select-view').classList.add('hidden');
    document.getElementById('play-view').classList.add('hidden');
    document.getElementById('top-back-btn').classList.add('hidden');
  }

  function updateBottomBadges() {
    const el = document.getElementById('selected-badges');
    if (myCartelas.length === 0) el.innerText = 'ምንም';
    else el.innerHTML = myCartelas.map(function(c) { return '<span class="mini-badge">#' + c + '</span>'; }).join('');
  }

  function renderGrid(taken) {
    taken = taken || [];
    const grid = document.getElementById('cartela-grid');
    grid.innerHTML = '';
    for (let i = 1; i <= 400; i++) {
      const btn = document.createElement('button');
      const mine = myCartelas.includes(i), isT = taken.includes(i) && !mine;
      btn.id = 'cbtn-' + i;
      btn.className = 'c-btn' + (mine ? ' mine' : '') + (isT ? ' taken' : '');
      btn.innerText = i;
      btn.onclick = function() {
        const bEl = document.getElementById('cbtn-' + i);
        if (bEl && bEl.classList.contains('taken')) return alert('ይህ ካርቴላ ተይዟል!');
        if (myCartelas.includes(i)) {
          if (String(currentRoom) === '50') {
            return alert('⚠️ በ50 ብር የእሁድ ልዩ ጨዋታ የያዙትን ካርቴላ መመለስ አይቻልም!');
          }
          socket.emit('unpick_cartela', { userId: userId, room: currentRoom, cartela: i });
          return;
        }
        const bal = parseFloat(document.getElementById('bal').innerText) || 0;
        if (bal < Number(currentRoom)) return alert('⚠️ በቂ ሂሳብ የለዎትም! እባክዎ መጀመሪያ ቦቱ ላይ ገቢ ያድርጉ።');
        if (myCartelas.length >= 2) return alert('ከ2 ካርቴላ በላይ መያዝ አይችሉም!');
        socket.emit('pick_cartela', { userId: userId, room: currentRoom, cartela: i });
      };
      grid.appendChild(btn);
    }
  }

  function updateSingleCartelaBtn(num, status) {
    const btn = document.getElementById('cbtn-' + num);
    if (!btn) return;
    btn.classList.remove('mine', 'taken');
    if (status === 'mine') btn.classList.add('mine');
    else if (status === 'taken') btn.classList.add('taken');
  }

  socket.on('insufficient_balance', function() { alert('⚠️ በቂ ሂሳብ የለዎትም!'); });
  socket.on('cartela_picked', function(d) {
    if (d.mine) {
      if (!myCartelas.includes(d.cartela)) myCartelas.push(d.cartela);
      updateBottomBadges();
      updateSingleCartelaBtn(d.cartela, 'mine');
    }
  });
  socket.on('cartela_unpicked', function(d) {
    myCartelas = myCartelas.filter(function(c) { return c !== d.cartela; });
    updateBottomBadges();
    updateSingleCartelaBtn(d.cartela, 'free');
  });
  socket.on('cartela_taken_global', function(d) {
    if (currentRoom === String(d.room) && !document.getElementById('select-view').classList.contains('hidden')) {
      const t = state[currentRoom] ? state[currentRoom].taken : [];
      if (!t.includes(d.cartela)) t.push(d.cartela);
      if (!myCartelas.includes(d.cartela)) updateSingleCartelaBtn(d.cartela, 'taken');
    }
  });
  socket.on('cartela_freed_global', function(d) {
    if (currentRoom === String(d.room) && !document.getElementById('select-view').classList.contains('hidden')) {
      let t = state[currentRoom] ? state[currentRoom].taken : [];
      t = t.filter(function(c) { return c !== d.cartela; });
      if (state[currentRoom]) state[currentRoom].taken = t;
      if (!myCartelas.includes(d.cartela)) updateSingleCartelaBtn(d.cartela, 'free');
    }
  });
  socket.on('game_started', function(d) {
    if (currentRoom === String(d.room)) showPlay([], d.pot, d.playersCount);
  });
  socket.on('number_called', function(d) {
    if (currentRoom === String(d.room)) {
      playVoice(d.current);
      lastCalledList = d.called || [];
      document.getElementById('curr-num').innerText = formatCall(d.current);
      document.getElementById('call-count-label').innerText = 'ጥሪ #' + lastCalledList.length;
      document.getElementById('top-call-count').innerText = lastCalledList.length + '/75';
      if (d.pot !== undefined) document.getElementById('live-pot').innerText = Math.floor(d.pot * 0.8) + ' ብር';
      if (d.playersCount !== undefined) document.getElementById('live-players').innerText = d.playersCount;
      renderMasterBoard(lastCalledList);
      autoMarkNewNumber(d.current);
      checkMissedBingoButtons(lastCalledList);
    }
  });
  socket.on('bingo_not_yet', function(d) {
    if (d.unMarked) {
      return alert('⚠️ ካርቴላ #' + d.cartela + ' ላይ የዘለሉት (ያልመዘገቡት) ቁጥር አለ! BINGO ለማለት የመስመሩ ቁጥሮች በሙሉ መመዝገብ አለባቸው።');
    }
    const lastStr = d.lastNum ? ' (' + formatCall(d.lastNum) + ')' : '';
    alert('⚠️ ካርቴላ #' + d.cartela + ' በመጨረሻዋ ቁጥር' + lastStr + ' አልዘጋም! ቢንጎ የሚበላው የመጨረሻዋ የተጠራች ቁጥር አዲስ መስመር ስትዘጋ ብቻ ነው።');
  });
  socket.on('game_over', function(d) {
    myCartelas = []; lastCalledList = []; updateBottomBadges();
    if (currentRoom === String(d.room)) {
      const winners = d.winners || [];
      const isNoWinner = d.noWinner || winners.length === 0;
      const countTxt = d.callCount ? ' (' + d.callCount + 'ኛ ጥሪ)' : '';

      if (isNoWinner) {
        document.getElementById('w-title').innerText = '⏰ ጨዋታው አልቋል (አሸናፊ የለም)';
        document.getElementById('w-closing-num').innerText = formatCall(d.closingNumber) + countTxt;
        document.getElementById('w-total-prize').innerText = '0 ብር';
        document.getElementById('w-swipe-hint').classList.add('hidden');
        document.getElementById('w-list').innerHTML = '<div class="winner-box-item" style="text-align:center; color:#cbd5e1; font-size:13px;">75ቱም ቁጥሮች ተጠርተው ማንም አልዘጋም።</div>';
      } else {
        playGoodBingo();
        document.getElementById('w-title').innerText = winners.length > 1 ? '🏆 ' + winners.length + ' አሸናፊዎች (እኩል ተካፍለዋል)!' : '🏆 ቢንጎ አሸናፊ!';
        document.getElementById('w-closing-num').innerText = formatCall(d.closingNumber) + countTxt;
        document.getElementById('w-total-prize').innerText = d.totalPrize + ' ብር';
        document.getElementById('w-swipe-hint').classList.toggle('hidden', winners.length <= 1);
        
        const listHtml = winners.map(function(w, idx) {
          const boardHtml = buildWinningCardHtml(w.cartela, w.winLine, d.calledList);
          const badge = winners.length > 1 ? '<span style="background:#facc15; color:#000; padding:1px 7px; border-radius:10px; font-size:11px; font-weight:900;">' + (idx + 1) + ' / ' + winners.length + '</span>' : '';
          return '<div class="winner-box-item">' +
            '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;"><span>👤 ስም: <b>' + w.name + '</b> <span style="color:#38bdf8; font-size:11px;">(' + w.username + ')</span></span>' + badge + '</div>' +
            '<div style="display:flex; justify-content:space-between; margin-bottom:4px;"><span>🎱 የበላው ካርቴላ:</span><b style="color:#facc15;">#' + w.cartela + '</b></div>' +
            '<div style="display:flex; justify-content:space-between;"><span>💰 የደረሰው ሽልማት:</span><b style="color:#22c55e;">' + d.sharePrize + ' ብር</b></div>' +
            boardHtml +
          '</div>';
        }).join('');
        const wListEl = document.getElementById('w-list');
        wListEl.innerHTML = listHtml;
        wListEl.scrollLeft = 0;
      }

      document.getElementById('winner-modal').classList.remove('hidden');

      if (winAutoTimer) clearInterval(winAutoTimer);
      let secLeft = 8;
      const msgEl = document.getElementById('w-auto-close-msg');
      if (msgEl) msgEl.innerText = '⏳ በ ' + secLeft + ' ሰከንድ ውስጥ ወደ ቀጣይ ጨዋታ ይወስድዎታል...';
      winAutoTimer = setInterval(function() {
        secLeft--;
        if (secLeft > 0) {
          if (msgEl) msgEl.innerText = '⏳ በ ' + secLeft + ' ሰከንድ ውስጥ ወደ ቀጣይ ጨዋታ ይወስድዎታል...';
        } else {
          closeWinnerModal();
        }
      }, 1000);
    }
  });
  function closeWinnerModal() {
    if (winAutoTimer) { clearInterval(winAutoTimer); winAutoTimer = null; }
    document.getElementById('winner-modal').classList.add('hidden');
    if (currentRoom === '10' || currentRoom === '20') {
      openRoom(currentRoom);
    } else {
      goHome();
    }
  }
</script>
</body>
</html>
