import { SignJWT, jwtVerify } from 'jose'
import { z } from 'zod'

const WEB_JWT_TTL = '4h'

/**
 * Whether the sign-in a JWT belongs to (its refresh-token row) still exists.
 * Logout, revoking a device and changing the password delete that row, so
 * the JWT stops working right away instead of living out its 4 h.
 */
export type WebSessionCheck = (sessionId: string) => boolean

export type WebJwtClaims = { uid: number; ns: string; sid: string }

const webJwtPayloadSchema = z.object({
    uid: z.number(),
    ns: z.string(),
    sid: z.string().min(1)
})

/** Short-lived bearer token accepted by the web API, SSE, and `/terminal`. */
export async function signWebJwt(
    jwtSecret: Uint8Array,
    userId: number,
    namespace: string,
    sessionId: string
): Promise<string> {
    return await new SignJWT({ uid: userId, ns: namespace, sid: sessionId })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime(WEB_JWT_TTL)
        .sign(jwtSecret)
}

/** Verifies signature, expiry and the bound sign-in; null for any failure. */
export async function verifyWebJwt(
    jwtSecret: Uint8Array,
    token: string,
    isSessionActive: WebSessionCheck
): Promise<WebJwtClaims | null> {
    try {
        const verified = await jwtVerify(token, jwtSecret, { algorithms: ['HS256'] })
        const parsed = webJwtPayloadSchema.safeParse(verified.payload)
        if (!parsed.success) return null
        if (!isSessionActive(parsed.data.sid)) return null
        return parsed.data
    } catch {
        return null
    }
}
