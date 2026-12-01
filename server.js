require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const TelegramBot = require('node-telegram-bot-api');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = process.env.ADMIN_ID;
const WEBAPP_URL = process.env.WEBAPP_URL || 'http://localhost:3000';
const bot = new TelegramBot(BOT_TOKEN, { polling: true });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

const users = {};
let adminPendingDepositUserId = null;
const usedReceipts = new Set();

function parseAndVerifyReceipt(smsText) {
  const clean = String(smsText || '').trim();
  const lower = clean.toLowerCase();

  const tbNum = process.env.TELEBIRR_NUMBER || '0919946150';
  const cbeAcc = process.env.CBE_ACCOUNT || '1000786167136';

  const hasValidRecipient =
    clean.includes('ሞገስ') ||
    clean.includes('ግርማይ') ||
    lower.includes('moges') ||
    lower.includes('girmay') ||
    clean.includes(tbNum) ||
    clean.includes(tbNum.replace(/^0/, '251')) ||
    clean.includes(cbeAcc) ||
    clean.includes('7136');

  if (!hasValidRecipient) {
    return { valid: false, reason: '⚠️ የላኩት ደረሰኝ በአካውንታችን ስም ወይም ቁጥር የተላከ አይደለም! እባክዎ ትክክለኛውን የደረሰኝ SMS ይላኩ።' };
  }

  let txId = null;
  const ftMatch = clean.match(/FT[A-Z0-9]{6,20}/i);
  if (ftMatch) {
    txId = ftMatch.at(0).toUpperCase();
  } else {
    const refMatch = clean.match(/(?:Ref|ID|Transaction|Receipt|ቁጥር|መለያ)[^A-Z0-9]{0,5}([A-Z0-9]{8,20})/i);
    if (refMatch) {
      txId = refMatch.at(1).toUpperCase();
    } else {
      const allCodes = clean.match(/[A-Z0-9]{9,20}/gi) || [];
      const filtered = allCodes.filter((code) => !code.includes('7136') && !code.includes('946150'));
      if (filtered.length > 0) txId = filtered.at(0).toUpperCase();
    }
  }

  if (!txId) {
    return { valid: false, reason: '⚠️ የደረሰኝ ቁጥር (Transaction ID) አልተገኘም! እባክዎ ሙሉውን የባንክ/ቴሌብር SMS ኮፒ አድርገው ይላኩ።' };
  }

  if (usedReceipts.has(txId)) {
    return { valid: false, reason: '⚠️ ይህ ደረሰኝ (ቁጥር: ' + txId + ') ቀድሞ ጥቅም ላይ ውሏል! አዲስ ደረሰኝ ይላኩ።' };
  }

  const amtMatch = clean.match(/(?:ETB|Birr|ብር)\s*([0-9,]+(?:\.[0-9]+)?)|([0-9,]+(?:\.[0-9]+)?)\s*(?:ETB|Birr|ብር)/i);
  const rawAmt = amtMatch ? (amtMatch.at(1) || amtMatch.at(2)) : null;
  const amount = rawAmt ? Math.floor(parseFloat(rawAmt.replace(/,/g, ''))) : 0;

  return { valid: true, txId: txId, amount: amount };
}

function getUser(id, name, username) {
  const key = String(id);
  if (!users[key]) {
    users[key] = { id: key, name: name || 'ተጫዋች', username: username || '', balance: 10, step: null, withdrawAmount: 0, withdrawMethod: '', depositMethod: '' };
  } else {
    if (name && name !== 'ተጫዋች') users[key].name = name;
    if (username) users[key].username = username;
  }
  return users[key];
}
function generateCartela(cardId, roomKey) {
  const roomOffset = Number(roomKey || 10) * 100003;
  let seed = (Number(cardId) + roomOffset) * 9301 + 49297;
  function rand() {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  }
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

function getAllWinningPatterns(board, calledList, roomKey) {
  const flat = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      flat.push(board.at(r).at(c));
    }
  }

  function has(idx) {
    const val = flat.at(idx);
    return val === 'FREE' || calledList.includes(Number(val));
  }

  if (String(roomKey) === '50') {
    const allIdx = [];
    for (let i = 0; i < 25; i++) {
      if (!has(i)) return Array.of();
      allIdx.push(i);
    }
    return Array.of(allIdx);
  }

  const lines = Array.of(
    Array.of(0, 1, 2, 3, 4),
    Array.of(5, 6, 7, 8, 9),
    Array.of(10, 11, 12, 13, 14),
    Array.of(15, 16, 17, 18, 19),
    Array.of(20, 21, 22, 23, 24),
    Array.of(0, 5, 10, 15, 20),
    Array.of(1, 6, 11, 16, 21),
    Array.of(2, 7, 12, 17, 22),
    Array.of(3, 8, 13, 18, 23),
    Array.of(4, 9, 14, 19, 24),
    Array.of(0, 6, 12, 18, 24),
    Array.of(4, 8, 12, 16, 20),
    Array.of(0, 4, 20, 24),
    Array.of(6, 8, 16, 18)
  );

  return lines.filter((line) => line.every((idx) => has(idx)));
}

function getWinDetails(cardId, calledList, roomKey, markedNums) {
  if (!calledList || calledList.length === 0) return null;
  const board = generateCartela(cardId, roomKey);
  const allWinLines = getAllWinningPatterns(board, calledList, roomKey);
  if (allWinLines.length === 0) return null;

  const flat = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      flat.push(board.at(r).at(c));
    }
  }

  const lastNum = Number(calledList.at(-1));
  const marked = Array.isArray(markedNums) ? markedNums.map(Number) : [];

  for (const line of allWinLines) {
    const hasLastNum = line.some((idx) => Number(flat.at(idx)) === lastNum);
    if (!hasLastNum) continue;

    const allMarked = line.every((idx) => {
      const val = flat.at(idx);
      return val === 'FREE' || marked.includes(Number(val));
    });
    if (allMarked) return line;
  }

  return null;
}
const mainMenu = {
  reply_markup: {
    keyboard: [
      [{ text: '🎮 Start (ጨዋታ ጀምር)' }],
      [{ text: '💰 ገቢ ለማድረግ (Deposit)' }, { text: '💸 ብር ለማውጣት (Withdraw)' }],
      [{ text: '💳 ቀሪ ሂሳብ (Balance)' }]
    ],
    resize_keyboard: true,
    is_persistent: true
  }
};

bot.onText(/\/start/, (msg) => {
  const isNew = !users[String(msg.from.id)];
  const user = getUser(msg.from.id, msg.from.first_name, msg.from.username);
  const bonusTxt = isNew ? '\n🎁 የእንኳን ደህና መጡ 10 ብር ቦነስ ተሰጥቶዎታል!\n' : '\n';
  bot.sendMessage(msg.chat.id, 'እንኳን ወደ AHADU BINGO (አሀዱ ቢንጎ) በደህና መጡ ' + user.name + '!' + bonusTxt + '\nቀሪ ሂሳብዎ: ' + user.balance + ' ብር', mainMenu);
});

bot.on('message', (msg) => {
  const chatId = msg.chat.id, text = msg.text;
  if (!text || text.startsWith('/')) return;

  if (String(chatId) === String(ADMIN_ID) && adminPendingDepositUserId) {
    const customAmt = parseFloat(text);
    if (!isNaN(customAmt) && customAmt > 0) {
      const target = getUser(adminPendingDepositUserId);
      target.balance += customAmt;
      io.emit('balance_update_user', { userId: String(adminPendingDepositUserId), balance: target.balance });
      bot.sendMessage(adminPendingDepositUserId, '🎉 እንኳን ደስ አለዎት! ' + customAmt + ' ብር ተጨምሯል። አዲስ ሂሳብ: ' + target.balance + ' ብር');
      bot.sendMessage(ADMIN_ID, '✅ ለ ' + target.name + ' ' + customAmt + ' ብር በተሳካ ሁኔታ ተሞልቷል።');
      adminPendingDepositUserId = null;
      return;
    }
  }

  const user = getUser(msg.from.id, msg.from.first_name, msg.from.username);

  if (text === '🎮 Start (ጨዋታ ጀምር)') {
    const personalUrl = WEBAPP_URL + (WEBAPP_URL.includes('?') ? '&' : '?') + 'uid=' + user.id;
    bot.sendMessage(chatId, 'የእርስዎ ቀሪ ሂሳብ: ' + user.balance + ' ብር ነው።\nጨዋታውን ለመክፈት ከታች ያለውን ይጫኑ፦', {
      reply_markup: { inline_keyboard: [[{ text: '🎱 AHADU BINGOን ክፈት', web_app: { url: personalUrl } }]] }
    });
  } else if (text === '💳 ቀሪ ሂሳብ (Balance)') {
    user.step = null;
    bot.sendMessage(chatId, '💳 የእርስዎ ቀሪ ሂሳብ: ' + user.balance + ' ብር ነው።', mainMenu);
  } else if (text === '💰 ገቢ ለማድረግ (Deposit)') {
    user.step = null;
    bot.sendMessage(chatId, '💳 ገቢ ማድረግ የሚፈልጉትን መንገድ ይምረጡ፦', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '📱 በቴሌብር (Telebirr)', callback_data: 'dmethod_telebirr' }],
          [{ text: '🏦 በንግድ ባንክ (CBE)', callback_data: 'dmethod_cbe' }]
        ]
      }
    });
  } else if (text === '💸 ብር ለማውጣት (Withdraw)') {
    if (user.balance < 50) return bot.sendMessage(chatId, '⚠️ ዝቅተኛው የወጪ መጠን 50 ብር ነው። ከ50 ብር በታች ማውጣት አይቻልም!\nቀሪ ሂሳብዎ: ' + user.balance + ' ብር');
    user.step = null;
    bot.sendMessage(chatId, '💸 ብር ማውጣት የሚፈልጉት በየትኛው ነው? ይምረጡ፦', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '📱 በቴሌብር (Telebirr)', callback_data: 'wmethod_telebirr' }],
          [{ text: '🏦 በንግድ ባንክ (CBE)', callback_data: 'wmethod_cbe' }]
        ]
      }
    });
  } else if (user.step === 'WAIT_DEPOSIT') {
    const check = parseAndVerifyReceipt(text);
    if (!check.valid) {
      return bot.sendMessage(chatId, check.reason);
    }
    usedReceipts.add(check.txId);
    user.step = null;
    const uname = user.username ? ' (@' + user.username + ')' : '';
    const dMethod = user.depositMethod ? ' (' + user.depositMethod + ')' : '';
    const detectedTxt = check.amount > 0 ? check.amount + ' ብር' : 'አልታወቀም';
    bot.sendMessage(chatId, '✅ ደረሰኝዎ (ቁጥር: ' + check.txId + ') ተረጋግጦ ደርሶናል። በጥቂት ሰከንዶች ውስጥ ሂሳብዎ ይሞላል።');

    const row1 = [];
    if (check.amount > 0) {
      row1.push({ text: '✅ ' + check.amount + ' ብር አጽድቅ', callback_data: 'dep_' + user.id + '_' + check.amount });
    } else {
      row1.push({ text: '✅ 50 ብር', callback_data: 'dep_' + user.id + '_50' });
      row1.push({ text: '✅ 100 ብር', callback_data: 'dep_' + user.id + '_100' });
    }
    const row2 = [
      { text: '✍️ ብር ጻፍ (Custom)', callback_data: 'custom_' + user.id },
      { text: '❌ ውድቅ', callback_data: 'rej_' + user.id }
    ];

    bot.sendMessage(
      ADMIN_ID,
      '🔔 አዲስ የተረጋገጠ የገቢ ጥያቄ!' + dMethod + '\n' +
      '👤 ተጫዋች: ' + user.name + uname + ' (ID: ' + user.id + ')\n' +
      '💰 የተነበበ መጠን: ' + detectedTxt + '\n' +
      '🧾 ደረሰኝ ቁጥር: ' + check.txId + '\n\n' +
      '📄 ሙሉ SMS:\n' + text,
      { reply_markup: { inline_keyboard: [row1, row2] } }
    );
  } else if (user.step === 'WAIT_WITHDRAW_AMOUNT') {
    const amount = parseFloat(text);
    if (isNaN(amount) || amount < 50 || amount > user.balance) return bot.sendMessage(chatId, '⚠️ ከ50 ብር በታች ማውጣት አይቻልም! እባክዎ ከ50 እስከ ' + user.balance + ' ብር ያለ ትክክለኛ መጠን ያስገቡ፦');
    user.withdrawAmount = amount;
    user.step = 'WAIT_WITHDRAW_ACCOUNT';
    if (user.withdrawMethod === 'CBE') {
      bot.sendMessage(chatId, '🏦 የንግድ ባንክ (CBE) አካውንት ቁጥርዎን እና ሙሉ ስምዎን ይጻፉ፦');
    } else {
      bot.sendMessage(chatId, '📱 የቴሌብር (Telebirr) ስልክ ቁጥርዎን እና ሙሉ ስምዎን ይጻፉ፦');
    }
  } else if (user.step === 'WAIT_WITHDRAW_ACCOUNT') {
    if (user.balance < user.withdrawAmount) {
      user.step = null;
      return bot.sendMessage(chatId, '❌ በቂ ሂሳብ የለዎትም።');
    }
    user.step = null;
    user.balance -= user.withdrawAmount;
    io.emit('balance_update_user', { userId: String(user.id), balance: user.balance });
    const methodLabel = user.withdrawMethod === 'CBE' ? '🏦 ንግድ ባንክ (CBE)' : '📱 ቴሌብር (Telebirr)';
    bot.sendMessage(chatId, '✅ የ' + user.withdrawAmount + ' ብር ወጪ ጥያቄዎ በ' + methodLabel + ' ተልኳል።\nቀሪ ሂሳብዎ: ' + user.balance + ' ብር');
    bot.sendMessage(ADMIN_ID, '🚨 አዲስ የወጪ ጥያቄ!\nተጫዋች: ' + user.name + '\nመጠን: ' + user.withdrawAmount + ' ብር\nዘዴ: ' + methodLabel + '\nአካውንት/ስልክ: ' + text, {
      reply_markup: { inline_keyboard: [[{ text: '✅ ተከፍሏል', callback_data: 'paid_' + user.id + '_' + user.withdrawAmount }]] }
    });
  }
});
bot.on('callback_query', (query) => {
  bot.answerCallbackQuery(query.id).catch(() => {});
  const parts = query.data.split('_');
  const action = parts.at(0);
  const targetUserId = parts.at(1);
  const val = parts.at(2);

  if (action === 'dmethod') {
    const u = getUser(query.from.id, query.from.first_name, query.from.username);
    u.step = 'WAIT_DEPOSIT';
    if (targetUserId === 'telebirr') {
      u.depositMethod = 'Telebirr';
      const tbNum = process.env.TELEBIRR_NUMBER || '0919946150';
      const tbName = process.env.TELEBIRR_NAME || 'ሞገስ ግርማይ ረዳ';
      bot.editMessageText(
        '📱 *በቴሌብር (Telebirr) ገቢ ለማድረግ፦*\n\n' +
        'ስልክ ቁጥር (ለመቅዳት ቁጥሩን ይንኩ)፦\n`' + tbNum + '`\n' +
        'ስም፦ *' + tbName + '*\n\n' +
        '✅ ብሩን ካስገቡ በኋላ የደረሰኙን ጽሁፍ (SMS) እዚህ ይላኩ፦',
        { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown' }
      );
    } else if (targetUserId === 'cbe') {
      u.depositMethod = 'CBE';
      const cbeAcc = process.env.CBE_ACCOUNT || '1000786167136';
      const cbeName = process.env.CBE_NAME || 'ሞገስ ግርማይ ረዳ';
      bot.editMessageText(
        '🏦 *በንግድ ባንክ (CBE) ገቢ ለማድረግ፦*\n\n' +
        'አካውንት ቁጥር (ለመቅዳት ቁጥሩን ይንኩ)፦\n`' + cbeAcc + '`\n' +
        'ስም፦ *' + cbeName + '*\n\n' +
        '✅ ብሩን ካስገቡ በኋላ የደረሰኙን ጽሁፍ (SMS) እዚህ ይላኩ፦',
        { chat_id: query.message.chat.id, message_id: query.message.message_id, parse_mode: 'Markdown' }
      );
    }
  } else if (action === 'wmethod') {
    const u = getUser(query.from.id, query.from.first_name, query.from.username);
    u.step = 'WAIT_WITHDRAW_AMOUNT';
    if (targetUserId === 'telebirr') {
      u.withdrawMethod = 'Telebirr';
      bot.editMessageText('📱 በቴሌብር (Telebirr) ተመርጧል።\n\nማውጣት የሚፈልጉትን የብር መጠን ይጻፉ (ከ50 እስከ ' + u.balance + ' ብር)፦', { chat_id: query.message.chat.id, message_id: query.message.message_id });
    } else if (targetUserId === 'cbe') {
      u.withdrawMethod = 'CBE';
      bot.editMessageText('🏦 በንግድ ባንክ (CBE) ተመርጧል።\n\nማውጣት የሚፈልጉትን የብር መጠን ይጻፉ (ከ50 እስከ ' + u.balance + ' ብር)፦', { chat_id: query.message.chat.id, message_id: query.message.message_id });
    }
  } else if (action === 'dep') {
    const target = getUser(targetUserId);
    target.balance += parseInt(val);
    io.emit('balance_update_user', { userId: String(targetUserId), balance: target.balance });
    bot.sendMessage(targetUserId, '🎉 እንኳን ደስ አለዎት! ' + val + ' ብር ተጨምሯል። አዲስ ሂሳብ: ' + target.balance + ' ብር');
    bot.editMessageText('✅ ለ ' + target.name + ' ' + val + ' ብር ተሞልቷል።', { chat_id: query.message.chat.id, message_id: query.message.message_id });
  } else if (action === 'custom') {
    adminPendingDepositUserId = targetUserId;
    const target = getUser(targetUserId);
    bot.sendMessage(ADMIN_ID, '✍️ ለ ' + target.name + ' የሚሞላውን ትክክለኛ የብር መጠን በቁጥር ይጻፉ (ለምሳሌ 70)፦');
  } else if (action === 'rej') {
    bot.sendMessage(targetUserId, '❌ የላኩት ደረሰኝ ውድቅ ተደርጓል።');
    bot.editMessageText('❌ ውድቅ ተደርጓል።', { chat_id: query.message.chat.id, message_id: query.message.message_id });
  } else if (action === 'paid') {
    bot.sendMessage(targetUserId, '💸 የጠየቁት ' + val + ' ብር ተልኳል!');
    bot.editMessageText('✅ ' + val + ' ብር ተከፍሏል።', { chat_id: query.message.chat.id, message_id: query.message.message_id });
  }
});
const rooms = {
  '10': { timer: 30, players: {}, taken: [], pot: 0, active: false, closing: false, called: [], pendingWinners: [], winTimeout: null },
  '20': { timer: 30, players: {}, taken: [], pot: 0, active: false, closing: false, called: [], pendingWinners: [], winTimeout: null },
  '50': { timer: 0, players: {}, taken: [], pot: 0, active: false, closing: false, called: [], pendingWinners: [], winTimeout: null }
};

let lastSundayStartedDate = '';

function getSundayStatus() {
  const now = new Date();
  const ethNow = new Date(now.toLocaleString('en-US', { timeZone: 'Africa/Addis_Ababa' }));
  const dateKey = ethNow.toDateString();
  const isSunday = ethNow.getDay() === 0;
  const hour = ethNow.getHours();

  if (isSunday && hour === 16 && ethNow.getMinutes() === 0 && lastSundayStartedDate !== dateKey) {
    lastSundayStartedDate = dateKey;
    if (!rooms['50'].active && Object.keys(rooms['50'].players).length > 0) {
      startBingoGame('50');
    }
  }

  const target = new Date(ethNow);
  const daysUntilSunday = (7 - ethNow.getDay()) % 7;
  target.setDate(ethNow.getDate() + daysUntilSunday);
  target.setHours(16, 0, 0, 0);
  if (ethNow >= target) target.setDate(target.getDate() + 7);

  const diff = target - ethNow;
  const d = Math.floor(diff / 86400000);
  const h = Math.floor((diff / 3600000) % 24);
  const m = Math.floor((diff / 60000) % 60);
  const s = Math.floor((diff / 1000) % 60);
  const txt = d + 'ቀ : ' + h + 'ሰ : ' + m + 'ደ : ' + s + 'ሴ';
  return { isOpen: true, text: '🟢 ' + txt };
}

setInterval(() => {
  ['10', '20'].forEach((r) => {
    const room = rooms[r];
    if (!room.active) {
      room.timer--;
      if (room.timer <= 0) {
        const totalCards = Object.values(room.players).reduce((sum, arr) => sum + arr.length, 0);
        if (totalCards >= 1) startBingoGame(r);
        else room.timer = 30;
      }
    }
  });

  const sunInfo = getSundayStatus();

  io.emit('lobby_state', {
    '10': { timer: rooms['10'].timer, playersCount: Object.keys(rooms['10'].players).length, pot: rooms['10'].pot, active: rooms['10'].active, taken: rooms['10'].taken, called: rooms['10'].called },
    '20': { timer: rooms['20'].timer, playersCount: Object.keys(rooms['20'].players).length, pot: rooms['20'].pot, active: rooms['20'].active, taken: rooms['20'].taken, called: rooms['20'].called },
    '50': { timerText: sunInfo.text, isOpen: true, playersCount: Object.keys(rooms['50'].players).length, pot: rooms['50'].pot, active: rooms['50'].active, taken: rooms['50'].taken, called: rooms['50'].called }
  });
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
    socket.emit('balance_update', u.balance);
    socket.emit('cartela_picked', { cartela: d.cartela, mine: true });
    io.emit('cartela_taken_global', { room: String(d.room), cartela: d.cartela });
  });
  socket.on('unpick_cartela', (d) => {
    const r = rooms[String(d.room)], u = getUser(d.userId), cost = Number(d.room);
    if (!r || r.active || !r.players[d.userId] || !r.players[d.userId].includes(d.cartela)) return;
    r.players[d.userId] = r.players[d.userId].filter((c) => c !== d.cartela);
    if (r.players[d.userId].length === 0) delete r.players[d.userId];
    r.taken = r.taken.filter((c) => c !== d.cartela);
    r.pot -= cost;
    u.balance += cost;
    socket.emit('balance_update', u.balance);
    socket.emit('cartela_unpicked', { cartela: d.cartela });
    io.emit('cartela_freed_global', { room: String(d.room), cartela: d.cartela });
  });
  socket.on('claim_bingo', (d) => {
    const roomKey = String(d.room), r = rooms[roomKey], cardId = Number(d.cartela);
    if (!r || !r.active) return;
    const userCards = r.players[String(d.userId)] || [];
    if (!userCards.includes(cardId)) return;

    const winLine = getWinDetails(cardId, r.called, roomKey, d.marked);
    if (!winLine) {
      return socket.emit('bingo_not_yet', { cartela: cardId, lastNum: r.called.at(-1) });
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

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('AHADU BINGO Server running on port ' + PORT));
