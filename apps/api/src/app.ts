import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify from "fastify";
import { Redis } from "ioredis";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { createDb, type Db } from "@scheduler/db";
import type { ApiConfig } from "./config.js";
import { registerErrorHandler } from "./lib/errors.js";
import { createTokenService, type TokenService } from "./lib/tokens.js";
import { authPlugin } from "./plugins/auth.js";
import { authRoutes } from "./routes/auth.js";
import { orgRoutes } from "./routes/orgs.js";
import { projectRoutes } from "./routes/projects.js";
import { queueRoutes } from "./routes/queues.js";

declare module "fastify" {
  interface FastifyInstance {
    db: Db;
    redis: Redis;
    tokens: TokenService;
    config: ApiConfig;
  }
}

export async function buildApp(config: ApiConfig) {
  const app = Fastify({
    logger: config.NODE_ENV !== "test",
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);

  const { db, client } = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
  app.decorate("db", db);
  app.decorate("redis", redis);
  app.decorate("tokens", createTokenService(config.JWT_SECRET));
  app.decorate("config", config);
  app.addHook("onClose", async () => {
    await client.end();
    redis.disconnect();
  });

  await app.register(cookie);
  await app.register(cors, {
    origin: config.WEB_ORIGIN,
    credentials: true,
    allowedHeaders: ["content-type", "x-csrf"],
  });
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
    redis: config.NODE_ENV === "test" ? undefined : redis,
    nameSpace: "rl:api:",
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: "Distributed Job Scheduler API",
        description: "Queues, jobs, workers, schedules, and DLQ management",
        version: "1.0.0",
      },
      servers: [{ url: "/" }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  await app.register(authPlugin, { tokens: app.tokens });

  app.get("/health", async () => ({ status: "ok" }));

  // Stricter rate limit on credential endpoints (brute-force defense)
  await app.register(
    async (instance) => {
      await instance.register(rateLimit, {
        max: config.NODE_ENV === "test" ? 1000 : 10,
        timeWindow: "1 minute",
        redis: config.NODE_ENV === "test" ? undefined : redis,
        nameSpace: "rl:auth:",
      });
      await instance.register(authRoutes);
    },
    { prefix: "/api/v1/auth" },
  );

  await app.register(orgRoutes, { prefix: "/api/v1/orgs" });
  await app.register(projectRoutes, { prefix: "/api/v1" });
  await app.register(queueRoutes, { prefix: "/api/v1" });

  return app;
}
