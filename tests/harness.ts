import { spawn } from "node:child_process";
import { once } from "node:events";
import { strict as assert } from "node:assert";
export async function boot(port: number) {
  const url = process.env.TEST_URL || "http://127.0.0.1:" + port;
  if (!process.env.TEST_URL) {
    const child = spawn(process.execPath, ["src/server.ts"], {
      env: {
        ...process.env,
        PORT: String(port),
        VERCEL: "",
        DB_FILE: ":memory:",
        DATABASE_URL: "",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    process.on("exit", () => child.kill());
    child.on("exit", (code, signal) =>
      console.error(`Server on ${port} stopped early:`, code ?? signal),
    );
    child.unref();
    (child.stdout as any).unref();
    const timer = setTimeout(() => {
      throw Error("Server boot timed out");
    }, 30000);
    await once(child.stdout, "data");
    clearTimeout(timer);
  }
  async function request(path: string, data?: any, t = "", status = 200) {
    const res = await fetch(url + path, {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + t,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
    });
    const raw = await res.text();
    assert.equal(res.status, status, path + " " + raw.slice(0, 100));
    return path === "/api/chat"
      ? raw
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : JSON.parse(raw);
  }
  return { request, url };
}
