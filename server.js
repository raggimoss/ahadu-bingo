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

const BOT_TOKEN = process.env.BOT_TOKEN || '';
const WEB_APP_URL = (process.env.WEB_APP_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');

let bot = null;
if (BOT_TOKEN) {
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

const WIN_LINES = [
  '0,1,2,3,4',
  '5,6,7,8,9',
  '10,11,12,13,14',
  '15,16,17,18,19',
  '20,21,22,23,24',
  '0,5,10,15,20',
  '1,6,11,16,21',
  '2,7,12,17,22',
  '3,8,13,18,23',
  '4,9,14,19,24',
  '0,6,12,18,24',
  '4,8,12,16,20',
  '0,4,20,24',
  '6,8,16,18'
].map((s) => s.split(',').map(Number));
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
    u.balance -= cost;
    r.taken.push(d.cartela);
    r.pot += cost;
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

    const markedNums = Array.isArray(d.marked) ? d.marked.map(Number) : [];
    const board = generateCartela(cardId);
    const flat = [];
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) flat.push(board[row][col]);
    }

    function isLineCalledAndMarked(line) {
      return line.every((idx) => {
        const val = flat[idx];
        if (val === 'FREE') return true;
        const n = Number(val);
        return r.called.includes(n) && markedNums.includes(n);
      });
    }

    let winLine = null;
    if (roomKey === '50') {
      const allIdx = Array.from({ length: 25 }, (_, i) => i);
      if (isLineCalledAndMarked(allIdx)) winLine = allIdx;
    } else {
      for (const line of WIN_LINES) {
        if (isLineCalledAndMarked(line)) {
          winLine = line;
          break;
        }
      }
    }

    if (!winLine) {
      return socket.emit('bingo_not_yet', { cartela: cardId });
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
    const gameUrl = WEB_APP_URL ? `${WEB_APP_URL}?uid=${chatId}` : '';
    const opts = gameUrl
      ? {
          reply_markup: {
            inline_keyboard: [
              [{ text: '🎮 ጨዋታ ክፈት (Play Bingo)', web_app: { url: gameUrl } }]
            ]
          }
        }
      : {};
    bot.sendMessage(
      chatId,
      `🎱 እንኳን ደህና መጡ ወደ AHADU BINGO!\n💰 ቀሪ ሂሳብ: ${u.balance} ብር${gameUrl ? '' : '\n\n⚠️ እባክዎ ሰርቨር ላይ WEB_APP_URL ያስገቡ።'}`,
      opts
    );
  });

  bot.onText(/\/balance/, (msg) => {
    const chatId = msg.chat.id;
    const u = getUser(chatId, msg.from.first_name, msg.from.username);
    bot.sendMessage(chatId, `💰 የአሁኑ ቀሪ ሂሳብዎ: *${u.balance} ብር*`, { parse_mode: 'Markdown' });
  });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('AHADU BINGO Server running on port ' + PORT));
