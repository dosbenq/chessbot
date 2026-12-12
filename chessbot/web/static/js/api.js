// Thin wrapper over the server API. The server is the referee: every call
// either returns the new game state or throws an ApiError that carries the
// true state, so the page can always return to the real position.

export class ApiError extends Error {
  constructor(message, code, state, status) {
    super(message);
    this.code = code;
    this.state = state;
    this.status = status;
  }
}

async function request(method, path, body, signal) {
  const init = { method, signal, cache: "no-store", headers: {} };
  if (method === "POST") {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body ?? {});
  }
  const res = await fetch(path, init);
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    throw new ApiError(data?.error?.message || res.statusText, data?.error?.code, data?.state, res.status);
  }
  return data;
}

export const api = {
  config: () => request("GET", "/api/config"),
  state: () => request("GET", "/api/state"),
  poll: (since, signal) => request("GET", `/api/state?since=${since}&wait=25`, undefined, signal),
  score: (preset) => request("GET", `/api/score?preset=${encodeURIComponent(preset)}`),
  newGame: (color, preset) => request("POST", "/api/new", { color, preset }),
  move: (uci, ply) => request("POST", "/api/move", { uci, ply }),
  premove: (uci, ply) => request("POST", "/api/premove", { uci, ply }),
  takeback: () => request("POST", "/api/takeback"),
  resign: () => request("POST", "/api/resign"),
};
