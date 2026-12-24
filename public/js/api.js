const BASE = "/api/v1";
const TOKEN_KEY = "ecowattToken";

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = token => localStorage.setItem(TOKEN_KEY, token);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

let onSessionEnd = () => {};
export const whenSessionEnds = callback => { onSessionEnd = callback; };

async function request(method, path, body) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response;
  try {
    response = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("Can't reach the EcoWatt server. Check your connection and try again.", 0);
  }
  if (response.ok) return response;

  const payload = await response.json().catch(() => ({}));
  const error = new ApiError(payload.error || `The request failed (${response.status}).`, response.status);
  // A 401 on a request that carried a token means the session is over.
  if (response.status === 401 && token && path !== "/login") onSessionEnd(error.message);
  throw error;
}

const json = async (...args) => (await request(...args)).json();

export const api = {
  get: path => json("GET", path),
  post: (path, body = {}) => json("POST", path, body),
  put: (path, body) => json("PUT", path, body),
  del: (path, body) => json("DELETE", path, body),

  // Downloads need the token, so the file is fetched first and then saved.
  async download(path) {
    const response = await request("GET", path);
    const name = /filename="?([^";]+)"?/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "ecowatt-download";
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return name;
  }
};
