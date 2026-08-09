import express from "express";
import { createServer } from "node:http";
import { Server, Socket } from "socket.io";
import jwt from "jsonwebtoken";
import { readFileSync, existsSync } from "node:fs";
import postgres from "postgres";
import { randomBytes } from "node:crypto";

const sql = postgres({
  host: process.env.POSTGRES_HOST ?? "localhost",
  port: Number(process.env.POSTGRES_PORT ?? 5432),
  database: process.env.POSTGRES_DB ?? "postgres",
  username: process.env.POSTGRES_USER ?? "postgres",
  password: process.env.POSTGRES_PASSWORD ?? "password",
  ssl: process.env.POSTGRES_SSL === "true" ? { rejectUnauthorized: false } : false,
});

type TeamStructure = number[];

type Table = {
  id: string;
  gameId: string;
  teamStructure: TeamStructure;
  maxPlayers: number;
  players: Map<string, string>;
  createdAt: Date;
};

type MatchmakingMode = "simple" | "advanced";

type AuthPayload = {
  username: string;
  [key: string]: unknown;
};

const TEAM_STRUCTURE: TeamStructure = [2, 2];
const MAX_PLAYERS = TEAM_STRUCTURE.reduce((acc, n) => acc + n, 0);

const MODE: MatchmakingMode = "simple" as MatchmakingMode;

function loadPublicKey(): string {
  let cert = readFileSync("./public.pem", "utf-8");
  if (!cert) {
    throw new Error("No RSA public key found. Set PUBLIC_KEY_PATH or PUBLIC_KEY env var.");
  }
  return cert;
}

const PUBLIC_KEY = loadPublicKey();

function verifyToken(token: string): AuthPayload {
  return jwt.verify(token, PUBLIC_KEY, { algorithms: ["RS256"] }) as AuthPayload;
}

const app = express();
const httpServer = createServer(app);

const io = new Server(httpServer, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

let nextTableId = 1;
const tables: Table[] = [];

// TODO: fix this function with proper types later.
async function findGameById(gameId: string): Promise<any> {
  return new Promise((resolve, reject) => {
  sql`SELECT * FROM games WHERE name = ${gameId} LIMIT 1`
    .then((result) => {
      resolve(result[0]);
    }).catch(e => {
      resolve(null);
    });
  });
}

function findAvailableTable(gameId: string): Table | null {
  for (const table of tables) {
    if (table.gameId === gameId && table.players.size < table.maxPlayers) {
      return table;
    }
  }
  return null;
}

function createTable(gameId: string, teamStructure: TeamStructure): Table {
  const table: Table = {
    id: gameId.slice(0, 5) + randomBytes(4).toHex() + String(Date.now()%100),
    gameId,
    teamStructure,
    maxPlayers: teamStructure.reduce((acc, n) => acc + n, 0),
    players: new Map(),
    createdAt: new Date(),
  };
  tables.push(table);
  return table;
}

function removePlayerFromTable(socketId: string): void {
  for (const table of tables) {
    if (table.players.has(socketId)) {
      const username = table.players.get(socketId);
      table.players.delete(socketId);
      io.to(table.id).emit("player_left", { username, remaining: table.players.size });
      if (table.players.size === 0) {
        const idx = tables.indexOf(table);
        if (idx !== -1) tables.splice(idx, 1);
      }
      return;
    }
  }
}

function getTeamAssignments(table: Table): Record<string, number> {
  const assignments: Record<string, number> = {};
  let idx = 0;
  for (const [socketId] of table.players) {
    let teamIdx = 0;
    let accum = 0;
    for (let t = 0; t < table.teamStructure.length; t++) {
      accum += table.teamStructure[t]!;
      if (idx < accum) {
        teamIdx = t;
        break;
      }
    }
    assignments[socketId] = teamIdx;
    idx++;
  }
  return assignments;
}

async function onTableFull(table: Table): Promise<void> {

  const players = Array.from(table.players.entries()).map(([socketId, playerId]) => ({
    socketId,
    playerId,
    team: getTeamAssignments(table)[socketId],
  }));

  // TODO: fix this function with proper types later.
  const game = await findGameById(table.gameId);
  const hosts = game.hosts;

  try {
    const response = await fetch(`http://${hosts}/api/game/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        matchId: table.id,
        teamAssignments: getTeamAssignments(table),
        players,
      }),
    });
    
    const data = await response.json();
    io.to(table.id).emit("table_full", {ok:true, tableId: table.id, players, serverResponse: data });
    // the matchmaker should be acknowledged by all the players here
    // then processde to delete the table

    tables.splice(tables.indexOf(table), 1);

  } catch (err) {

    console.log(err);

    io.to(table.id).emit("table_full", {
      ok: false,
      tableId: table.id,
      players,
      serverResponse: { error: "API call failed" },
    });

  }
}

io.on("connection", (socket: Socket) => {

  console.log("Client connected:", socket.id);

  let authedUsername: string | null = null;
  let selectedGameId: string | null = null;
  let selectedGame: any = null;

  socket.on("auth", (token: string, callback) => {
    try {
      // return if the user is already authenticated
      if(authedUsername) {
        if(callback) {
          callback({ success: true, username: authedUsername });
          return;
        }
        socket.emit("auth_ok", { username: authedUsername });
        return;
      }
      const payload = verifyToken(token);
      authedUsername = payload.username;
      console.log(`Client ${socket.id} authed as ${authedUsername}`);
      if(callback) {
        callback({ success: true, username: authedUsername });
        return;
      }
      socket.emit("auth_ok", { username: authedUsername });
    } catch(e) {
      console.log("auth failed", e);
      if(callback) {
        callback({ success: false, message: "Invalid or expired token" });
        return;
      }
      socket.emit("auth_error", { message: "Invalid or expired token" });
    }
  });

  socket.on("set_game", async (gameId: string, callback) => {
    selectedGameId = gameId;
    selectedGame = await findGameById(gameId);
    if(!selectedGame) {
      if(callback) {
        callback({ success: false, message: "Game not found" });
        return;
      }
      socket.emit("game_set_error", {gameId});
      return;
    };
    console.log(`Client ${socket.id} set game to ${gameId}`);
    if(callback) {
      callback({ success: true, gameId });
      return;
    }
    
    socket.emit("game_set", { gameId });

  });

  socket.on("ready", (_, callback) => {

    if (!authedUsername) {
      if(typeof callback === "function") {
        callback({ success: false, message: "Authenticate first with auth event" });
        return;
      }
      socket.emit("game_error", { message: "Authenticate first with auth event" });
      return;
    }

    if (!selectedGameId) {
      if(typeof callback === "function") {
        callback({ success: false, message: "Set game first with set_game event" });
        return;
      }
      socket.emit("game_error", { message: "Set game first with set_game event" });
      return;
    }

    if(tables.some(table => table.players.has(socket.id))) {
      if(typeof callback === "function") {
        callback({ success: false, message: "You are already in a table" });
        return;
      }
      socket.emit("game_error", { message: "You are already in a table" });
      return;
    }

    if (MODE === "simple") {
      let table = findAvailableTable(selectedGameId);
      if (!table) {
        table = createTable(selectedGameId, TEAM_STRUCTURE);
      }

      table.players.set(socket.id, authedUsername);
      socket.join(table.id);

      const teamAssignments = getTeamAssignments(table);

      const info = {
        tableId: table.id,
        teamStructure: table.teamStructure,
        playerCount: table.players.size,
        maxPlayers: table.maxPlayers,
        yourTeam: teamAssignments[socket.id],
      };

      if(typeof callback === "function") {
        callback({success: true, ...info });
      } else {
        socket.emit("joined_table", info);
      }

      socket.to(table.id).emit("player_joined", 
        {username: authedUsername, playerCount: table.players.size}
      );

      if (table.players.size === table.maxPlayers) {
        onTableFull(table);
      }

    }

    if (MODE === "advanced") {
      // TODO: implement advanced matchmaking
    }

  });

  socket.on("disconnect", () => {
    console.log("Client disconnected:", socket.id);
    if(tables.some(table => table.players.has(socket.id))) {
      console.log(`Removing player ${socket.id} from table`);
      removePlayerFromTable(socket.id);
    }
  });
});

app.get("/", (_req, res) => {
  res.send("use websocket server");
});

const port = Number(process.env.PORT ?? 3001);

httpServer.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`);
});
