import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const uid = () => randomBytes(32).toString("base64url");
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
export const same = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
export const now = () => new Date().toISOString();
export class Fault extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "INVALID_REQUEST",
  ) {
    super(message);
  }
}
export function requireThat(
  value: unknown,
  status = 403,
  message = "Permission denied",
  code = "FORBIDDEN",
): asserts value {
  if (!value) throw new Fault(status, message, code);
}

function httpsOrigin(s?: string) {
  if (!s || !s.startsWith("https://") || new URL(s).origin !== s)
    throw Error("Expected an HTTPS origin without path");
  return s;
}
export function config(env: NodeJS.ProcessEnv = process.env) {
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(env.PORT ?? 4317);
  const mode = z.enum(["demo", "graph"]).parse(env.SOPPIYA_MODE ?? "demo");
  const demo = mode === "demo";
  const origin = demo
    ? "http://127.0.0.1:" + port
    : httpsOrigin(env.PUBLIC_ORIGIN);
  const issuer = demo ? origin : httpsOrigin(env.AUTH_ISSUER);
  const bridge = demo ? "" : httpsOrigin(env.BRIDGE_ORIGIN);
  const secret = demo ? "" : z.string().min(32).parse(env.BRIDGE_SECRET);
  if (
    !demo &&
    (!env.DATABASE_URL ||
      !["postgres:", "postgresql:"].includes(
        new URL(env.DATABASE_URL).protocol,
      ))
  )
    throw Error("Graph mode requires PostgreSQL");
  if (demo && env.NODE_ENV === "production")
    throw Error(
      "Demo identities are loopback only. Production needs SOPPIYA_MODE=graph.",
    );
  const callback = env.DEMO_REDIRECT_URI ?? "http://127.0.0.1:4318/callback";
  if (
    demo &&
    (!/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(callback) ||
      new URL(callback).origin === origin)
  )
    throw Error("Use a distinct local callback listener");
  const origins = new Set([
    origin,
    ...(env.CLIENT_ORIGINS ?? "").split(",").filter(Boolean).map(httpsOrigin),
  ]);
  return {
    demo,
    mode,
    port,
    origin,
    issuer,
    bridge,
    secret,
    callback,
    origins,
    endpoint: origin + "/mcp",
    host: demo ? "127.0.0.1" : "0.0.0.0",
    database: demo ? env.DEMO_DATABASE_URL : env.DATABASE_URL,
    dir: env.DEMO_DB_DIR ?? "data/pg",
  };
}
export type Config = ReturnType<typeof config>;
