const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

let players = [];
let hands = {};       // socket.id -> cards[]
let slots = {};       // socket.id -> [[], [], []]
let turnIndex = 0;
let started = false;
let pile = [];
let deck = [];
const MAX_TOTAL = 14;
const MAX_SLOT_CARDS = 4;
let hasDrawn = false;
let slotStatus = {};   // socket.id -> [true/false, true/false, ...]

// Create a simple deck
function createDeck() {
  const suits = ["♠", "♥", "♦", "♣"];
  const values = ["A","2","3","4","5","6","7","8","9","10","J","Q","K"];
  let deck = [];
  for (let s of suits) {
    for (let v of values) {
      deck.push(v + s);
    }
  }
  const fullDeck = deck.concat(deck); // 2 decks for more cards
  fullDeck.push("JK");
  fullDeck.push("JK");
  return fullDeck;
 
}

function sortCards(cards) {
  const valueOrder = ["A","2","3","4","5","6","7","8","9","10","J","Q","K"];
  const suitOrder = ["♥","♠","♦","♣"];

  return cards.sort((a, b) => {

    if (a.startsWith("JK")) return 1;
    if (b.startsWith("JK")) return -1;

    const valueA = a.slice(0, -1);
    const suitA = a.slice(-1);
    const valueB = b.slice(0, -1);
    const suitB = b.slice(-1);

    // 🔥 First compare suits
    if (suitOrder.indexOf(suitA) !== suitOrder.indexOf(suitB)) {
      return suitOrder.indexOf(suitA) - suitOrder.indexOf(suitB);
    }

    // 🔥 Then compare values inside same suit
    return valueOrder.indexOf(valueA) - valueOrder.indexOf(valueB);
  });
}

function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
}

function startGame() {
  deck = createDeck();
  shuffle(deck);
  // Deal 13 cards to each player
  players.forEach(p => {
    hands[p.id] = sortCards(deck.splice(0, MAX_TOTAL - 1));
    slots[p.id] = Array(4).fill().map(() => []);   // init 3 slots per player
    slotStatus[p.id] = Array(4).fill(false);
  });
  started = true;
  turnIndex = 0;
  pile = [];
  hasDrawn = false;
  sendState();
}

function sendState() {
  if (players.length === 0) return;

  const currentPlayerId = players[turnIndex].id;

  players.forEach((p) => {
    io.to(p.id).emit("state", {
      yourHand: hands[p.id],
      yourSlots: slots[p.id],
      pile: pile,
      yourTurn: p.id === currentPlayerId,
      deckCount: deck.length,

      // show all players + current turn
      players: players.map((pl, i) => ({
        id: pl.id,
        name: pl.name,
        isCurrentTurn: i === turnIndex
      }))
    });
  });
}

//check group validity
function isValidGroup(cards) {

  if (cards.length < 3) return false;

  const order = ["A","2","3","4","5","6","7","8","9","10","J","Q","K"];

  const jokers = cards.filter(c => c.startsWith("JK"));
  const normalCards = cards.filter(c => !c.startsWith("JK"));

  // If all jokers → valid
  if (normalCards.length === 0) return true;

  const values = normalCards.map(c => c.slice(0, -1));
  const suits = normalCards.map(c => c.slice(-1));

  const uniqueValues = [...new Set(values)];
  const uniqueSuits = [...new Set(suits)];

  // 🔹 CASE 1: SET (same value, different suits)
  if (uniqueValues.length === 1) {
    return true; // jokers can act as missing suits
  }

  // 🔹 CASE 2: SEQUENCE (same suit)
  if (uniqueSuits.length === 1) {

    const sortedIndexes = values
      .map(v => order.indexOf(v))
      .sort((a, b) => a - b);

    let gaps = 0;

    for (let i = 1; i < sortedIndexes.length; i++) {
      const diff = sortedIndexes[i] - sortedIndexes[i - 1];
      if (diff === 0) return false; // duplicate value
      if (diff > 1) gaps += (diff - 1);
    }

    // Jokers must fill the gaps
    return gaps <= jokers.length;
  }

  return false;
}

function isPureSequence(cards) {

  if (cards.length < 3) return false;

  // ❌ If any joker present → not pure
  if (cards.some(c => c.startsWith("JK"))) {
    return false;
  }

  const suits = cards.map(c => c.slice(-1));
  const values = cards.map(c => c.slice(0, -1));

  const uniqueSuits = [...new Set(suits)];
  if (uniqueSuits.length !== 1) return false;

  const order = ["A","2","3","4","5","6","7","8","9","10","J","Q","K"];

  const sortedIndexes = values
    .map(v => order.indexOf(v))
    .sort((a, b) => a - b);

  for (let i = 1; i < sortedIndexes.length; i++) {
    if (sortedIndexes[i] !== sortedIndexes[i - 1] + 1) {
      return false;
    }
  }

  return true;
}


// Socket.IO event handling
io.on("connection", (socket) => {
  console.log("Player connected:", socket.id);
  if (players.length >= 5 || started) {
    socket.emit("full", "Game already started or room is full.");
    return;
  }
  const username = socket.handshake.auth.username || "Guest";
  players.push({id: socket.id,name: username});
  io.emit("message", `Player joined (${players.length}/5)`);
  if (players.length === 2) {
    io.emit("message", "5 players joined! Starting game...");
    startGame();
  }
  
  // Draw random card from deck
  socket.on("drawCard", () => {
  if (!started) return;
  const currentPlayerId = players[turnIndex].id;
  if (socket.id !== currentPlayerId) return; // Not your turn
  if (hasDrawn) {
    socket.emit("message", "You already drew a card this turn!");
    return;
  }
  if (deck.length === 0) return; // No cards left
  const hand = hands[socket.id];
  const s = slots[socket.id];
  const totalCards = hand.length + s.flat().length;
  if (totalCards >= MAX_TOTAL) {
    socket.emit("message", "You reached the maximum total cards!");
    return;
  }
  const card = deck.pop();
  hand.push(card);
  hands[socket.id] = sortCards(hand);
  hasDrawn = true;
  sendState();
});

  //take card from pile
  socket.on("takeCard", () => {
    if (!started) return;
    const currentPlayerId = players[turnIndex].id;
    if (socket.id !== currentPlayerId) return; // Not your turn
    if (hasDrawn) {
    socket.emit("message", "You already drew a card this turn!");
    return;
  }
    if (pile.length === 0) return; // No cards left
    const hand = hands[socket.id];
    const s = slots[socket.id];
    const totalCards = hand.length + s.flat().length;
    if (totalCards >= MAX_TOTAL) {
    socket.emit("message", "You reached the maximum total cards!");
    return;
  }
    const topcard = pile.pop();
    hands[socket.id].push(topcard);
    hands[socket.id] = sortCards(hands[socket.id]);
    hasDrawn = true;
    sendState();
  });

// Move card between hand and slots
socket.on("moveCard", ({ card, from, to }) => {

  if (!started) return;

  const hand = hands[socket.id];
  const s = slots[socket.id];

  // 🔴 Check destination FIRST
  if (typeof to === "number") {
    if (s[to].length >= MAX_SLOT_CARDS) {
      socket.emit("message", "Slot is full!");
      return;
    }
  }

  // 🔹 Now remove from source
  let removed = false;

  if (from === "hand") {
    const idx = hand.indexOf(card);
    if (idx !== -1) {
      hand.splice(idx, 1);
      removed = true;
    }
  }
  else if (typeof from === "number") {
    const idx = s[from].indexOf(card);
    if (idx !== -1) {
      s[from].splice(idx, 1);
      removed = true;
    }
  }

  if (!removed) return;

  // 🔹 Add to destination
  if (to === "hand") {
    hand.push(card);
    hands[socket.id] = sortCards(hand);
  }
  else if (typeof to === "number") {
    s[to].push(card);
    s[to] = sortCards(s[to]);
  }

  // 🔹 Reset validation status properly
  if (typeof from === "number") {
    slotStatus[socket.id][from] = false;
  }

  if (typeof to === "number") {
    slotStatus[socket.id][to] = false;
  }

  sendState();
});

// Play selected card (from hand or slot UI)
  socket.on("playSelected", (card) => {
  if (!started) return;
  const currentPlayerId = players[turnIndex].id;
  if (socket.id !== currentPlayerId) return;
  if (!hasDrawn) {
    socket.emit("message", "You must draw before playing!");
    return;
  }
  const hand = hands[socket.id];
  const s = slots[socket.id];
  let removed = false;
  // Try remove from hand
  let idx = hand.indexOf(card);
  if (idx !== -1) {
    hand.splice(idx, 1);
    removed = true;
  } else {
    // Try remove from slots
    for (let i = 0; i < s.length; i++) {
      let slotIdx = s[i].indexOf(card);
      if (slotIdx !== -1) {
        s[i].splice(slotIdx, 1);
        removed = true;
        break;      }    }  }
  if (!removed) {
    socket.emit("message", "Card not found!");
    return;
  }
  pile.push(card);
  turnIndex = (turnIndex + 1) % players.length;
  hasDrawn = false;
  sendState();
});

//check valid slot entry
socket.on("checkSlot", (slotIndex) => {

  const playerSlots = slots[socket.id];
  const playerStatus = slotStatus[socket.id];

  if (!playerSlots || !playerSlots[slotIndex]) {
    socket.emit("message", "Invalid slot!");
    return;
  }

  const slotCards = playerSlots[slotIndex];

  if (slotCards.length < 3) {
    socket.emit("message", "Need at least 3 cards!");
    return;
  }

  const isValid = isValidGroup(slotCards);

  // Save slot validity
  playerStatus[slotIndex] = isValid;

  socket.emit("slotChecked", {
    slotIndex,
    isValid,
    message: isValid ? "✅ Valid Group!" : "❌ Invalid Group!"
  });
});

socket.on("declare", () => {

  const playerSlots = slots[socket.id];
  const playerHand = hands[socket.id];

  // ❌ Must use all cards
  if (playerHand.length !== 0) {
    socket.emit("message", "❌ You must group all cards before declaring!");
    return;
  }

  let pureCount = 0;
  let sequenceCount = 0;
  let allValid = true;

  for (let slot of playerSlots) {

    if (slot.length === 0) continue;

    if (isPureSequence(slot)) {
      pureCount++;
      sequenceCount++;
    }
    else if (isValidGroup(slot)) {

      const suits = slot.map(c => c.slice(-1));
      const uniqueSuits = [...new Set(suits)];

      if (uniqueSuits.length === 1) {
        sequenceCount++;
      }
    }
    else {
      allValid = false;
    }
  }

  if (pureCount >= 1 && sequenceCount >= 2 && allValid) {

    const playerObj = players.find(p => p.id === socket.id);
const playerName = playerObj ? playerObj.name : "Unknown";

io.emit("message",
  "🏆 " + playerName + " DECLARES & WINS!"
);

    started = false;

  } else {
    socket.emit("message", "❌ Invalid Declare!");
  }
});

  socket.on("disconnect", () => {
    console.log("Player disconnected:", socket.id);
    players = players.filter(p => p.id !== socket.id);
    delete hands[socket.id];
    delete slots[socket.id];
    delete slotStatus[socket.id];
    started = false;
    pile = [];
    deck = [];
    io.emit("message", "A player left. Game reset. Reload to play again.");
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log("Server running on http://localhost:" + PORT);
});

server.on("error", (err) => {
  console.error("Server error:", err);

});