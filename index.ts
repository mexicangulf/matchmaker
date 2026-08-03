import express from "express";
import { createServer } from "node:http";
import { Server, Socket } from "socket.io";

type TeamStructure = number[];

type Table = {
  id: string;
  teamStructure: TeamStructure;
  maxPlayers: number;
  players: Map<string, string>;
  createdAt: Date;
};

type MatchmakingMode = "simple" | "advanced";

const TEAM_STRUCTURE: TeamStructure = [2, 2];
const MAX_PLAYERS = TEAM_STRUCTURE.reduce((acc, n) => acc + n, 0);

const MODE: MatchmakingMode = "simple" as MatchmakingMode;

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

function findAvailableTable(): Table | null {
  for (const table of tables) {
    if (table.players.size < table.maxPlayers) {
      return table;
    }
  }
  return null;
}

function createTable(teamStructure: TeamStructure): Table {
  const table: Table = {
    id: String(nextTableId++),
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
      io.to(table.id).emit("player_left", {username, remaining: table.players.size });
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

  try {

    const response = await fetch("PLACEHOLDER_API_URL", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tableId: table.id,
        teamStructure: table.teamStructure,
        players,
      }),
    });

    const data = await response.json();
    io.to(table.id).emit("table_full", { tableId: table.id, players, serverResponse: data });

  } catch (err) {

    io.to(table.id).emit("table_full", {
      tableId: table.id,
      players,
      serverResponse: { error: "API call failed" },
    });

  }
  
}

io.on("connection", (socket: Socket) => {
  console.log("Client connected:", socket.id);

  if (MODE === "simple") {
    let table = findAvailableTable();
    if (!table) {
      table = createTable(TEAM_STRUCTURE);
    }

    table.players.set(socket.id, socket.id);
    socket.join(table.id);

    const teamAssignments = getTeamAssignments(table);
    socket.emit("joined_table", {
      tableId: table.id,
      teamStructure: table.teamStructure,
      playerCount: table.players.size,
      maxPlayers: table.maxPlayers,
      yourTeam: teamAssignments[socket.id],
    });

    if (table.players.size === table.maxPlayers) {
      onTableFull(table);
    }
    
  }

  if (MODE === "advanced") {
    // TODO: implement advanced matchmaking
  }

  socket.on("disconnect", () => {
    console.log("Client disconnected:", socket.id);
    if (MODE === "simple") {
      removePlayerFromTable(socket.id);
    }
  });
});

app.get("/", (_req, res) => {
  res.send("use websocket server");
});

const port = Number(process.env.PORT ?? 3000);

httpServer.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`);
});