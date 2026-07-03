import argon2 from "argon2";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { loginSchema, registerSchema } from "@scheduler/contracts";
import { schema } from "@scheduler/db";
import { conflict, unauthorized } from "../lib/errors.js";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  cookieOptions,
} from "../lib/tokens.js";

export async function authRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const { db, tokens, config } = app;
  const cookies = cookieOptions(config.NODE_ENV === "production");

  async function issueCookies(reply: FastifyReply, userId: string) {
    reply.setCookie(ACCESS_COOKIE, await tokens.signAccess(userId), cookies);
    reply.setCookie(REFRESH_COOKIE, await tokens.signRefresh(userId), {
      ...cookies,
      path: "/api/v1/auth",
    });
  }

  r.post(
    "/register",
    { schema: { body: registerSchema, tags: ["auth"] } },
    async (req, reply) => {
      const { email, password, name } = req.body;
      const existing = await db.query.users.findFirst({
        where: eq(schema.users.email, email),
      });
      if (existing) throw conflict("An account with this email already exists");

      const [user] = await db
        .insert(schema.users)
        .values({
          email,
          name,
          passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
        })
        .returning();

      await issueCookies(reply, user!.id);
      return reply.status(201).send({ id: user!.id, email: user!.email, name: user!.name });
    },
  );

  r.post(
    "/login",
    { schema: { body: loginSchema, tags: ["auth"] } },
    async (req, reply) => {
      const { email, password } = req.body;
      const user = await db.query.users.findFirst({
        where: eq(schema.users.email, email),
      });
      // Same error for unknown email and wrong password — no account enumeration
      if (!user || !(await argon2.verify(user.passwordHash, password))) {
        throw unauthorized("Invalid email or password");
      }
      await issueCookies(reply, user.id);
      return { id: user.id, email: user.email, name: user.name };
    },
  );

  r.post("/refresh", { schema: { tags: ["auth"] } }, async (req, reply) => {
    const token = req.cookies[REFRESH_COOKIE];
    const userId = token ? await tokens.verify(token, "refresh") : null;
    if (!userId) throw unauthorized("Invalid refresh token");
    // Rotation: every refresh issues a new refresh token
    await issueCookies(reply, userId);
    return { ok: true };
  });

  r.post("/logout", { schema: { tags: ["auth"] } }, async (_req, reply) => {
    reply.clearCookie(ACCESS_COOKIE, cookies);
    reply.clearCookie(REFRESH_COOKIE, { ...cookies, path: "/api/v1/auth" });
    return { ok: true };
  });

  r.get(
    "/me",
    { preHandler: [app.authenticate], schema: { tags: ["auth"] } },
    async (req) => {
      const user = await db.query.users.findFirst({
        where: eq(schema.users.id, req.userId),
        columns: { id: true, email: true, name: true },
      });
      if (!user) throw unauthorized();
      return user;
    },
  );
}
