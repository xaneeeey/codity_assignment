import { SignJWT, jwtVerify } from "jose";

const ACCESS_TTL = "15m";
const REFRESH_TTL = "7d";
export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";

export interface TokenService {
  signAccess(userId: string): Promise<string>;
  signRefresh(userId: string): Promise<string>;
  verify(token: string, type: "access" | "refresh"): Promise<string | null>;
}

export function createTokenService(secret: string): TokenService {
  const key = new TextEncoder().encode(secret);

  const sign = (userId: string, type: string, ttl: string) =>
    new SignJWT({ type })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(ttl)
      .sign(key);

  return {
    signAccess: (userId) => sign(userId, "access", ACCESS_TTL),
    signRefresh: (userId) => sign(userId, "refresh", REFRESH_TTL),
    async verify(token, type) {
      try {
        const { payload } = await jwtVerify(token, key);
        if (payload.type !== type || !payload.sub) return null;
        return payload.sub;
      } catch {
        return null;
      }
    },
  };
}

export function cookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    path: "/",
  } as const;
}
