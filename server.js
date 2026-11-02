'use strict';

const path = require('node:path');
const os = require('node:os');
const { randomInt, randomUUID } = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { createServer } = require('node:http');
const { Server } = require('socket.io');

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);
const rooms = new Map();
const roomCodeCharacters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const port = Number(process.env.PORT) || 3000;
const questions = [
  { prompt: 'What is the name for a group of flamingos? _____', answer: 'A flamboyance' },
  { prompt: 'Which planet has the shortest day in our solar system? _____', answer: 'Jupiter' },
  { prompt: 'What is the only mammal capable of true flight? _____', answer: 'A bat' },
  { prompt: 'Which sea creature has three hearts? _____', answer: 'An octopus' },
  { prompt: 'What is the largest desert on Earth? _____', answer: 'The Antarctic Desert' }
];

app.get('/', (_request, response) => response.redirect('/host.html'));
app.use(express.static(path.join(__dirname, 'public')));

function createRoomCode() {
  let roomCode;

  do {
    roomCode = Array.from({ length: 4 }, () =>
      roomCodeCharacters[randomInt(roomCodeCharacters.length)]
    ).join('');
  } while (rooms.has(roomCode));

  return roomCode;
}

function getLocalIPv4Address() {
  const addresses = Object.values(os.networkInterfaces())
    .flatMap((networkInterface) => networkInterface || [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address }) => address);
  const privateAddress = addresses.find((address) => {
    const [first, second] = address.split('.').map(Number);
    return first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168);
  });

  return privateAddress || addresses[0] || '127.0.0.1';
}

app.get('/room/:roomCode/qr.png', async (request, response, next) => {
  const roomCode = String(request.params.roomCode || '').toUpperCase();
  const room = rooms.get(roomCode);
  if (!/^[A-Z]{4}$/.test(roomCode) || !room) {
    response.sendStatus(404);
    return;
  }

  try {
    const image = await QRCode.toBuffer(room.mobileUrl, {
      type: 'png',
      width: 320,
      margin: 2,
      color: { dark: '#201427', light: '#ffffff' }
    });
    response.set('Cache-Control', 'no-store').type('png').send(image);
  } catch (error) {
    next(error);
  }
});

function createHostRoom(socket) {
  const roomCode = createRoomCode();
  const localIp = getLocalIPv4Address();
  let mobileOrigin = `http://${localIp}:${port}`;
  const codespaceName = process.env.CODESPACE_NAME;
  const forwardingDomain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
  const requiresPublicPort = Boolean(codespaceName && forwardingDomain);
  const browserOrigin = socket.handshake.headers.origin;

  if (requiresPublicPort) {
    mobileOrigin = `https://${codespaceName}-${port}.${forwardingDomain}`;
  } else if (browserOrigin) {
    try {
      const parsedOrigin = new URL(browserOrigin);
      const hostname = parsedOrigin.hostname.toLowerCase();
      const isLoopback = hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname === '0.0.0.0' ||
        hostname === '::1' ||
        /^127(?:\.\d{1,3}){3}$/.test(hostname);

      if (!isLoopback) mobileOrigin = parsedOrigin.origin;
    } catch {
      // Use the detected LAN address if the socket origin is not a valid URL.
    }
  }

  const mobileUrl = new URL('/mobile.html', mobileOrigin);
  mobileUrl.searchParams.set('room', roomCode);
  rooms.set(roomCode, {
    hostSocketId: socket.id,
    players: [],
    mobileUrl: mobileUrl.toString(),
    game: { phase: 'lobby', roundNumber: 0, submissions: new Map(), votes: new Map(), choices: [] }
  });
  socket.data.hostRoomCode = roomCode;
  socket.join(roomCode);
  socket.emit('room-created', {
    roomCode,
    localIp,
    mobileUrl: mobileUrl.toString(),
    requiresPublicPort
  });
  sendPlayerList(roomCode);
}

function sendPlayerList(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;

  io.to(room.hostSocketId).emit(
    'players-updated',
    room.players.map(({ name }) => name)
  );
}

function sendHost(roomCode, event, payload) {
  const room = rooms.get(roomCode);
  if (room) io.to(room.hostSocketId).emit(event, payload);
}

function shuffle(items) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
  return items;
}

function cancelRound(roomCode, message) {
  const room = rooms.get(roomCode);
  if (!room) return;

  room.game.phase = 'lobby';
  room.game.submissions = new Map();
  room.game.votes = new Map();
  room.game.choices = [];
  io.to(roomCode).emit('round-cancelled', { message });
}

function startVoting(roomCode) {
  const room = rooms.get(roomCode);
  if (!room || room.game.phase !== 'submissions') return;

  if (room.players.length < 2) {
    cancelRound(roomCode, 'At least two players are needed to play.');
    return;
  }

  const fakeChoices = room.players.map((player) => ({
    id: randomUUID(),
    text: room.game.submissions.get(player.id),
    ownerId: player.id,
    isCorrect: false
  }));
  const truth = {
    id: randomUUID(),
    text: room.game.correctAnswer,
    ownerId: null,
    isCorrect: true
  };

  room.game.choices = shuffle([...fakeChoices, truth]);
  room.game.phase = 'voting';
  sendHost(roomCode, 'voting-started', {
    choices: room.game.choices.map(({ id, text }) => ({ id, text })),
    total: room.players.length
  });

  room.players.forEach((player) => {
    io.to(player.id).emit('voting-started', {
      choices: room.game.choices
        .filter(({ ownerId }) => ownerId !== player.id)
        .map(({ id, text }) => ({ id, text })),
      yourAnswer: room.game.submissions.get(player.id),
      total: room.players.length
    });
  });
}

function finishRound(roomCode) {
  const room = rooms.get(roomCode);
  if (!room || room.game.phase !== 'voting') return;

  const pointsByPlayer = new Map(room.players.map(({ id }) => [id, 0]));
  room.game.votes.forEach((choiceId, voterId) => {
    const choice = room.game.choices.find(({ id }) => id === choiceId);
    if (!choice) return;

    if (choice.isCorrect) {
      pointsByPlayer.set(voterId, (pointsByPlayer.get(voterId) || 0) + 1000);
    } else if (pointsByPlayer.has(choice.ownerId)) {
      pointsByPlayer.set(choice.ownerId, (pointsByPlayer.get(choice.ownerId) || 0) + 500);
    }
  });

  room.players.forEach((player) => {
    player.roundPoints = pointsByPlayer.get(player.id) || 0;
    player.score += player.roundPoints;
  });
  room.game.phase = 'results';

  const choices = room.game.choices.map((choice) => ({
    text: choice.text,
    isCorrect: choice.isCorrect,
    author: choice.ownerId
      ? room.players.find(({ id }) => id === choice.ownerId)?.name || 'Player left'
      : null,
    votes: [...room.game.votes.values()].filter((id) => id === choice.id).length
  }));
  const scores = room.players
    .map(({ id, name, score, roundPoints }) => ({ id, name, score, roundPoints }))
    .sort((left, right) => right.score - left.score);

  io.to(roomCode).emit('round-results', { choices, scores, roundNumber: room.game.roundNumber });
}

io.on('connection', (socket) => {
  if (socket.handshake.auth?.role === 'host') createHostRoom(socket);

  const handleJoinRoom = (payload = {}, acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = String(payload.roomCode || '').trim().toUpperCase();
    const name = String(payload.name || '').trim().slice(0, 20);
    const room = rooms.get(roomCode);

    if (!/^[A-Z]{4}$/.test(roomCode)) {
      respond({ ok: false, error: 'Enter a valid 4-letter room code.' });
      return;
    }

    if (!name) {
      respond({ ok: false, error: 'Enter your name to join.' });
      return;
    }

    if (!room) {
      respond({ ok: false, error: 'That room could not be found.' });
      return;
    }

    if (room.game.phase === 'submissions' || room.game.phase === 'voting') {
      respond({ ok: false, error: 'This game is already in progress.' });
      return;
    }

    if (socket.data.playerRoomCode) {
      respond({ ok: false, error: 'You have already joined a room.' });
      return;
    }

    room.players.push({ id: socket.id, name, score: 0, roundPoints: 0 });
    socket.data.playerRoomCode = roomCode;
    socket.join(roomCode);
    respond({ ok: true, name });
    sendPlayerList(roomCode);
  };

  socket.on('joinRoom', handleJoinRoom);
  socket.on('join-room', handleJoinRoom);

  socket.on('start-round', (acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);

    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can start a round.' });
      return;
    }

    if (room.game.phase !== 'lobby' && room.game.phase !== 'results') {
      respond({ ok: false, error: 'A round is already in progress.' });
      return;
    }

    if (room.players.length < 2) {
      respond({ ok: false, error: 'At least two players must join first.' });
      return;
    }

    const question = questions[randomInt(questions.length)];
    room.game.phase = 'submissions';
    room.game.roundNumber += 1;
    room.game.prompt = question.prompt;
    room.game.correctAnswer = question.answer;
    room.game.submissions = new Map();
    room.game.votes = new Map();
    room.game.choices = [];
    respond({ ok: true });
    io.to(roomCode).emit('round-started', {
      prompt: room.game.prompt,
      roundNumber: room.game.roundNumber,
      total: room.players.length
    });
    sendHost(roomCode, 'submission-progress', { submitted: 0, total: room.players.length });
  });

  socket.on('submit-answer', (payload = {}, acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.playerRoomCode;
    const room = rooms.get(roomCode);
    const answer = String(payload.answer || '').trim().slice(0, 120);

    if (!room || room.game.phase !== 'submissions') {
      respond({ ok: false, error: 'Answers are not being collected right now.' });
      return;
    }

    if (!room.players.some(({ id }) => id === socket.id)) {
      respond({ ok: false, error: 'Join the room before submitting an answer.' });
      return;
    }

    if (!answer) {
      respond({ ok: false, error: 'Enter an answer first.' });
      return;
    }

    if (room.game.submissions.has(socket.id)) {
      respond({ ok: false, error: 'Your answer has already been submitted.' });
      return;
    }

    room.game.submissions.set(socket.id, answer);
    respond({ ok: true });
    sendHost(roomCode, 'submission-progress', {
      submitted: room.game.submissions.size,
      total: room.players.length
    });

    if (room.game.submissions.size === room.players.length) startVoting(roomCode);
  });

  socket.on('vote-answer', (payload = {}, acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.playerRoomCode;
    const room = rooms.get(roomCode);

    if (!room || room.game.phase !== 'voting') {
      respond({ ok: false, error: 'Voting is not open right now.' });
      return;
    }

    if (!room.players.some(({ id }) => id === socket.id)) {
      respond({ ok: false, error: 'Join the room before voting.' });
      return;
    }

    if (room.game.votes.has(socket.id)) {
      respond({ ok: false, error: 'Your vote has already been counted.' });
      return;
    }

    const choice = room.game.choices.find(({ id }) => id === payload.choiceId);
    if (!choice || choice.ownerId === socket.id) {
      respond({ ok: false, error: 'Choose an answer you did not submit.' });
      return;
    }

    room.game.votes.set(socket.id, choice.id);
    respond({ ok: true });
    sendHost(roomCode, 'vote-progress', {
      voted: room.game.votes.size,
      total: room.players.length
    });

    if (room.game.votes.size === room.players.length) finishRound(roomCode);
  });

  socket.on('disconnect', () => {
    const hostRoomCode = socket.data.hostRoomCode;
    if (hostRoomCode) {
      const room = rooms.get(hostRoomCode);
      if (room?.hostSocketId === socket.id) {
        room.players.forEach(({ id }) => {
          io.to(id).emit('host-disconnected');
        });
        rooms.delete(hostRoomCode);
      }
    }

    const playerRoomCode = socket.data.playerRoomCode;
    const room = rooms.get(playerRoomCode);
    if (room) {
      room.players = room.players.filter(({ id }) => id !== socket.id);
      if (room.game.phase === 'submissions' || room.game.phase === 'voting') {
        cancelRound(playerRoomCode, 'A player left, so the round was cancelled. Start another round when everyone is ready.');
      }
      sendPlayerList(playerRoomCode);
    }
  });
});

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`PartyBox is running at http://localhost:${port}`);
});