import { SignJWT } from 'jose'

const WEB_JWT_TTL = '4h'

/** Short-lived bearer token accepted by the web API, SSE, and `/terminal`. */
export async function signWebJwt(jwtSecret: Uint8Array, userId: number, namespace: string): Promise<string> {
    return await new SignJWT({ uid: userId, ns: namespace })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime(WEB_JWT_TTL)
        .sign(jwtSecret)
}
