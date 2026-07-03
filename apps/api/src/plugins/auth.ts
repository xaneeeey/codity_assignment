import fp from "fastify-plugin";
import type { FastifyReply, FastifyRequest } from "fastify";
import { ACCESS_COOKIE, type TokenService } from "../lib/tokens.js";
import { unauthorized, forbidden } from "../lib/errors.js";

declare module "fastify" {
  interface FastifyRequest {
    userId: string;
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Cookie-JWT authentication + CSRF defense. Because auth rides on cookies,
 * mutating requests must also carry the custom `x-csrf: 1` header — a
 * cross-site form can't set custom headers, and cross-origin fetch with
 * custom headers is blocked by CORS preflight.
 */
export const authPlugin = fp<{ tokens: TokenService }>(async (app, opts) => {
  app.decorateRequest("userId", "");

  app.decorate("authenticate", async (req: FastifyRequest) => {
    const token = req.cookies[ACCESS_COOKIE];
    if (!token) throw unauthorized();
    const userId = await opts.tokens.verify(token, "access");
    if (!userId) throw unauthorized("Invalid or expired token");
    if (MUTATING.has(req.method) && req.headers["x-csrf"] !== "1") {
      throw forbidden("Missing x-csrf header");
    }
    req.userId = userId;
  });
});
