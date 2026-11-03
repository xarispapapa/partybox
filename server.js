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
const puzzleSymbols = [
  { name: 'Radioactive', icon: '☢', safeWire: 'Blue', unsafeWires: ['Red', 'Green'] },
  { name: 'Biohazard', icon: '☣', safeWire: 'Green', unsafeWires: ['Red', 'Blue'] },
  { name: 'Skull', icon: '☠', safeWire: 'Red', unsafeWires: ['Green', 'Blue'] }
];
const puzzleWires = ['Red', 'Green', 'Blue'];
const puzzleDurationSeconds = 60;
const puzzleResultDurationMs = 10000;
const spyLocations = [
  'Submarine',
  'Casino',
  'Space Station',
  'Pirate Ship',
  'Hospital',
  'Bank',
  'Cinema',
  'Supermarket',
  'Restaurant',
  'School'
];
const spyDurationSeconds = 180;
const gameInstructions = {
  bluff: {
    title: 'The Bluff Game',
    bullets: [
      'Read the weird trivia on the TV.',
      'Type a believable lie on your phone.',
      'Find the truth and trick your friends to steal their points!'
    ]
  },
  spy: {
    title: 'Find The Spy',
    bullets: [
      'Everyone gets the same secret location... except the SPY!',
      'Ask each other questions to find the Spy.',
      'The Spy must stay hidden and guess the location!'
    ]
  },
  defuse: {
    title: 'Co-op Puzzle',
    bullets: [
      'The TV shows a ticking bomb.',
      'One player has the buttons, the rest have the instructions on their phones.',
      'Talk out loud and fast to defuse it before time runs out!'
    ]
  }
};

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
    game: { phase: 'lobby', roundNumber: 0, submissions: new Map(), votes: new Map(), choices: [], puzzle: null, spyGame: null, instructionGameId: null }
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

function clearPuzzleTimers(puzzle) {
  if (!puzzle) return;
  clearInterval(puzzle.tickTimer);
  clearTimeout(puzzle.deadlineTimer);
  clearTimeout(puzzle.returnTimer);
}

function cancelPuzzle(roomCode, message) {
  const room = rooms.get(roomCode);
  if (!room?.game.puzzle) return;

  clearPuzzleTimers(room.game.puzzle);
  room.game.puzzle = null;
  room.game.phase = 'lobby';
  io.to(roomCode).emit('puzzle-cancelled', { message });
}

function finishPuzzle(roomCode, selectedWire, reason = 'wire') {
  const room = rooms.get(roomCode);
  const puzzle = room?.game.puzzle;
  if (!room || !puzzle || room.game.phase !== 'puzzle') return;

  clearInterval(puzzle.tickTimer);
  clearTimeout(puzzle.deadlineTimer);
  puzzle.phase = 'results';
  room.game.phase = 'puzzle-results';
  const defused = selectedWire === puzzle.correctWire;
  io.to(roomCode).emit('puzzle-ended', {
    defused,
    selectedWire,
    reason
  });

  puzzle.returnTimer = setTimeout(() => {
    const currentRoom = rooms.get(roomCode);
    if (!currentRoom || currentRoom.game.puzzle !== puzzle) return;
    currentRoom.game.phase = 'lobby';
    currentRoom.game.puzzle = null;
    io.to(roomCode).emit('puzzle-returned');
  }, puzzleResultDurationMs);
}

function clearSpyTimers(spyGame) {
  if (!spyGame) return;
  clearInterval(spyGame.tickTimer);
  clearTimeout(spyGame.discussionTimer);
}

function cancelSpyGame(roomCode, message) {
  const room = rooms.get(roomCode);
  if (!room?.game.spyGame) return;

  clearSpyTimers(room.game.spyGame);
  room.game.spyGame = null;
  room.game.phase = 'lobby';
  io.to(roomCode).emit('spyCancelled', { message });
}

function startSpyVoting(roomCode) {
  const room = rooms.get(roomCode);
  const spyGame = room?.game.spyGame;
  if (!room || room.game.phase !== 'spy-discussion' || !spyGame) return false;

  clearSpyTimers(spyGame);
  room.game.phase = 'spy-voting';
  const candidates = room.players.map(({ id, name }) => ({ id, name }));
  sendHost(roomCode, 'spyVotingPhase', { players: candidates });
  room.players.forEach((player) => {
    if (player.id === spyGame.spyId) {
      io.to(player.id).emit('spyVotingPhase', { role: 'spy', locations: spyLocations });
    } else {
      io.to(player.id).emit('spyVotingPhase', {
        role: 'local',
        candidates: candidates.filter(({ id }) => id !== player.id)
      });
    }
  });
  return true;
}

function finishSpyGame(roomCode) {
  const room = rooms.get(roomCode);
  const spyGame = room?.game.spyGame;
  if (!room || room.game.phase !== 'spy-voting' || !spyGame) return;

  const locals = room.players.filter(({ id }) => id !== spyGame.spyId);
  if (spyGame.votes.size !== locals.length || !spyGame.spyGuess) return;

  room.game.phase = 'spy-results';
  const spyVotes = [...spyGame.votes.values()].filter((id) => id === spyGame.spyId).length;
  const votesByPlayer = room.players.map(({ id, name }) => ({
    name,
    votes: [...spyGame.votes.values()].filter((votedId) => votedId === id).length
  }));
  io.to(roomCode).emit('spyResults', {
    spyName: room.players.find(({ id }) => id === spyGame.spyId)?.name || 'Unknown',
    location: spyGame.location,
    spyGuess: spyGame.spyGuess,
    localsCaughtSpy: spyVotes > locals.length / 2,
    spyVotes,
    totalVotes: locals.length,
    spyGuessedLocation: spyGame.spyGuess === spyGame.location,
    votesByPlayer
  });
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

    if (room.game.phase === 'submissions' || room.game.phase === 'voting' || room.game.phase === 'puzzle' || room.game.phase === 'puzzle-results' || room.game.phase.startsWith('spy-')) {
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
    if (room.game.phase === 'instructions') {
      const details = gameInstructions[room.game.instructionGameId];
      if (details) socket.emit('displayInstructions', { gameId: room.game.instructionGameId, ...details });
    }
  };

  socket.on('joinRoom', handleJoinRoom);
  socket.on('join-room', handleJoinRoom);

  socket.on('showInstructions', (payload = {}, acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);
    const gameId = String(payload.gameId || '');

    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can choose a game.' });
      return;
    }
    if (!gameInstructions[gameId]) {
      respond({ ok: false, error: 'Choose a supported game.' });
      return;
    }
    if (room.game.phase !== 'lobby' && room.game.phase !== 'results') {
      respond({ ok: false, error: 'Another game or instruction screen is already active.' });
      return;
    }

    room.game.phase = 'instructions';
    room.game.instructionGameId = gameId;
    respond({ ok: true });
    io.to(roomCode).emit('displayInstructions', { gameId, ...gameInstructions[gameId] });
  });

  socket.on('cancelInstructions', (acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);
    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can close the instructions.' });
      return;
    }
    if (room.game.phase !== 'instructions') {
      respond({ ok: false, error: 'The instruction screen is not active.' });
      return;
    }

    room.game.phase = 'lobby';
    room.game.instructionGameId = null;
    respond({ ok: true });
    io.to(roomCode).emit('instructionsCancelled');
  });

  socket.on('start-round', (acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);

    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can start a round.' });
      return;
    }

    if (room.game.phase !== 'instructions' || room.game.instructionGameId !== 'bluff') {
      respond({ ok: false, error: 'Open The Bluff Game instructions before starting.' });
      return;
    }

    if (room.players.length < 2) {
      respond({ ok: false, error: 'At least two players must join first.' });
      return;
    }

    const question = questions[randomInt(questions.length)];
    room.game.phase = 'submissions';
    room.game.instructionGameId = null;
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

  socket.on('startPuzzleGame', (acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);

    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can start the puzzle.' });
      return;
    }

    if (room.game.phase !== 'instructions' || room.game.instructionGameId !== 'defuse') {
      respond({ ok: false, error: 'Open Co-op Puzzle instructions before starting.' });
      return;
    }

    if (room.players.length < 2) {
      respond({ ok: false, error: 'At least two players must join first.' });
      return;
    }

    const captain = room.players[randomInt(room.players.length)];
    const symbol = puzzleSymbols[randomInt(puzzleSymbols.length)];
    const readers = room.players.filter(({ id }) => id !== captain.id);
    const clueVariants = [
      (wire) => `If the symbol is ${symbol.name}, do NOT cut the ${wire} wire.`,
      (wire) => `The ${wire} wire is not safe with ${symbol.name}.`,
      (wire) => `${symbol.name} rules out the ${wire} wire.`,
      (wire) => `Keep the ${wire} wire connected for ${symbol.name}.`
    ];
    const clues = readers.length === 1
      ? [`For ${symbol.name}, do NOT cut ${symbol.unsafeWires[0]} or ${symbol.unsafeWires[1]}.`]
      : readers.map((_, index) => clueVariants[Math.floor(index / 2) % clueVariants.length](symbol.unsafeWires[index % 2]));

    const puzzle = {
      captainId: captain.id,
      correctWire: symbol.safeWire,
      symbol: { name: symbol.name, icon: symbol.icon },
      deadline: Date.now() + puzzleDurationSeconds * 1000,
      phase: 'playing',
      tickTimer: null,
      deadlineTimer: null,
      returnTimer: null
    };
    room.game.puzzle = puzzle;
    room.game.phase = 'puzzle';
    room.game.instructionGameId = null;
    respond({ ok: true });
    sendHost(roomCode, 'puzzle-started', {
      symbol: puzzle.symbol,
      captainName: captain.name,
      duration: puzzleDurationSeconds
    });

    readers.forEach((reader, index) => {
      io.to(reader.id).emit('puzzle-started', {
        role: 'reader',
        symbol: puzzle.symbol,
        clue: clues[index],
        duration: puzzleDurationSeconds
      });
    });
    io.to(captain.id).emit('puzzle-started', {
      role: 'captain',
      symbol: puzzle.symbol,
      duration: puzzleDurationSeconds
    });

    puzzle.tickTimer = setInterval(() => {
      if (room.game.phase !== 'puzzle' || room.game.puzzle !== puzzle) return;
      const secondsRemaining = Math.max(0, Math.ceil((puzzle.deadline - Date.now()) / 1000));
      sendHost(roomCode, 'puzzle-tick', { secondsRemaining });
    }, 1000);
    puzzle.deadlineTimer = setTimeout(() => finishPuzzle(roomCode, null, 'timeout'), puzzleDurationSeconds * 1000);
  });

  socket.on('puzzle-cut-wire', (payload = {}, acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.playerRoomCode;
    const room = rooms.get(roomCode);
    const puzzle = room?.game.puzzle;
    const wire = String(payload.wire || '');

    if (!room || room.game.phase !== 'puzzle' || !puzzle) {
      respond({ ok: false, error: 'The puzzle is not active.' });
      return;
    }

    if (socket.id !== puzzle.captainId) {
      respond({ ok: false, error: 'Only the Captain can cut a wire.' });
      return;
    }

    if (!puzzleWires.includes(wire)) {
      respond({ ok: false, error: 'Choose a valid wire.' });
      return;
    }

    respond({ ok: true });
    finishPuzzle(roomCode, wire);
  });

  socket.on('startSpyGame', (acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);

    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can start Find The Spy.' });
      return;
    }

    if (room.game.phase !== 'instructions' || room.game.instructionGameId !== 'spy') {
      respond({ ok: false, error: 'Open Find The Spy instructions before starting.' });
      return;
    }

    if (room.players.length < 3) {
      respond({ ok: false, error: 'At least three players must join first.' });
      return;
    }

    const spy = room.players[randomInt(room.players.length)];
    const location = spyLocations[randomInt(spyLocations.length)];
    const spyGame = {
      spyId: spy.id,
      location,
      votes: new Map(),
      spyGuess: null,
      deadline: Date.now() + spyDurationSeconds * 1000,
      tickTimer: null,
      discussionTimer: null
    };
    room.game.spyGame = spyGame;
    room.game.phase = 'spy-discussion';
    room.game.instructionGameId = null;
    respond({ ok: true });
    sendHost(roomCode, 'spyStarted', {
      duration: spyDurationSeconds,
      locations: spyLocations,
      playerCount: room.players.length
    });

    room.players.forEach((player) => {
      io.to(player.id).emit('spyStarted', player.id === spy.id
        ? { role: 'spy', locations: spyLocations, duration: spyDurationSeconds }
        : { role: 'local', location, duration: spyDurationSeconds });
    });

    spyGame.tickTimer = setInterval(() => {
      if (room.game.phase !== 'spy-discussion' || room.game.spyGame !== spyGame) return;
      const secondsRemaining = Math.max(0, Math.ceil((spyGame.deadline - Date.now()) / 1000));
      io.to(roomCode).emit('spyTick', { secondsRemaining });
    }, 1000);
    spyGame.discussionTimer = setTimeout(() => startSpyVoting(roomCode), spyDurationSeconds * 1000);
  });

  socket.on('endSpyDiscussion', (acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);
    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can end the discussion.' });
      return;
    }

    if (!startSpyVoting(roomCode)) {
      respond({ ok: false, error: 'The discussion phase is not active.' });
      return;
    }
    respond({ ok: true });
  });

  socket.on('spySubmitVote', (payload = {}, acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.playerRoomCode;
    const room = rooms.get(roomCode);
    const spyGame = room?.game.spyGame;
    const voter = room?.players.find(({ id }) => id === socket.id);
    const candidateId = String(payload.candidateId || '');

    if (!room || room.game.phase !== 'spy-voting' || !spyGame) {
      respond({ ok: false, error: 'Spy voting is not open.' });
      return;
    }
    if (!voter || socket.id === spyGame.spyId) {
      respond({ ok: false, error: 'Only locals can vote for the spy.' });
      return;
    }
    if (!room.players.some(({ id }) => id === candidateId) || candidateId === socket.id) {
      respond({ ok: false, error: 'Choose another player from the room.' });
      return;
    }
    if (spyGame.votes.has(socket.id)) {
      respond({ ok: false, error: 'Your vote has already been counted.' });
      return;
    }

    spyGame.votes.set(socket.id, candidateId);
    respond({ ok: true });
    const totalLocals = room.players.length - 1;
    sendHost(roomCode, 'spyVoteProgress', { votes: spyGame.votes.size, total: totalLocals });
    finishSpyGame(roomCode);
  });

  socket.on('spySubmitGuess', (payload = {}, acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.playerRoomCode;
    const room = rooms.get(roomCode);
    const spyGame = room?.game.spyGame;
    const location = String(payload.location || '');

    if (!room || room.game.phase !== 'spy-voting' || !spyGame) {
      respond({ ok: false, error: 'The spy cannot guess right now.' });
      return;
    }
    if (socket.id !== spyGame.spyId) {
      respond({ ok: false, error: 'Only the spy can guess the location.' });
      return;
    }
    if (!spyLocations.includes(location)) {
      respond({ ok: false, error: 'Choose a location from the list.' });
      return;
    }
    if (spyGame.spyGuess) {
      respond({ ok: false, error: 'Your guess has already been submitted.' });
      return;
    }

    spyGame.spyGuess = location;
    respond({ ok: true });
    io.to(spyGame.spyId).emit('spyGuessReceived');
    sendHost(roomCode, 'spyGuessProgress', { submitted: true });
    finishSpyGame(roomCode);
  });

  socket.on('returnSpyToLobby', (acknowledge = () => {}) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {};
    const roomCode = socket.data.hostRoomCode;
    const room = rooms.get(roomCode);
    if (!room || room.hostSocketId !== socket.id) {
      respond({ ok: false, error: 'Only the host can return to the lobby.' });
      return;
    }
    if (room.game.phase !== 'spy-results' || !room.game.spyGame) {
      respond({ ok: false, error: 'Spy results are not ready yet.' });
      return;
    }

    clearSpyTimers(room.game.spyGame);
    room.game.spyGame = null;
    room.game.phase = 'lobby';
    respond({ ok: true });
    io.to(roomCode).emit('spyReturned');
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
        clearPuzzleTimers(room.game.puzzle);
        clearSpyTimers(room.game.spyGame);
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
      } else if (room.game.phase === 'puzzle') {
        cancelPuzzle(playerRoomCode, 'A player disconnected, so the puzzle was cancelled.');
      } else if (room.game.phase === 'spy-discussion' || room.game.phase === 'spy-voting') {
        cancelSpyGame(playerRoomCode, 'A player disconnected, so Find The Spy was cancelled.');
      }
      sendPlayerList(playerRoomCode);
    }
  });
});

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`PartyBox is running at http://localhost:${port}`);
});