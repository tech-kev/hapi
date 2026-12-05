import { createHash, type Hash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { APP_VERSION } from '@hapi/protocol'
import type { EmbeddedWebAsset } from './embeddedAssets'

/**
 * Short fingerprint of the web build the hub serves, exposed on `/health` so
 * a PWA notices a new hub build at once and re-checks its service worker.
 * Vite asset file names carry content hashes, so the sorted asset list plus
 * index.html and sw.js identify a build without hashing every file.
 */

function hashFileBestEffort(hash: Hash, filePath: string): void {
    try {
        hash.update(readFileSync(filePath))
    } catch {
        // Missing/unreadable files only weaken the fingerprint.
    }
}

export function computeEmbeddedWebBuildId(assets: Map<string, EmbeddedWebAsset>): string | null {
    const indexHtml = assets.get('/index.html')
    if (!indexHtml) {
        return null
    }
    const hash = createHash('sha256')
    hash.update(APP_VERSION)
    for (const path of [...assets.keys()].sort()) {
        hash.update('\0')
        hash.update(path)
    }
    hashFileBestEffort(hash, indexHtml.sourcePath)
    const sw = assets.get('/sw.js')
    if (sw) {
        hashFileBestEffort(hash, sw.sourcePath)
    }
    return hash.digest('hex').slice(0, 12)
}

export function computeDistWebBuildId(distDir: string): string | null {
    const indexHtmlPath = join(distDir, 'index.html')
    try {
        if (!existsSync(indexHtmlPath)) {
            return null
        }
        const hash = createHash('sha256')
        hash.update(APP_VERSION)
        hash.update(readFileSync(indexHtmlPath))
        hashFileBestEffort(hash, join(distDir, 'sw.js'))
        const assetsDir = join(distDir, 'assets')
        if (existsSync(assetsDir)) {
            for (const entry of readdirSync(assetsDir).sort()) {
                hash.update('\0')
                hash.update(entry)
            }
        }
        return hash.digest('hex').slice(0, 12)
    } catch {
        return null
    }
}

/**
 * Build id provider. Embedded assets never change at runtime; a dist dir can
 * be rebuilt while the hub runs, so it is re-hashed when index.html, sw.js or
 * the assets dir change (cheap stat per call).
 */
export function createWebBuildIdProvider(options: {
    embeddedAssetMap: Map<string, EmbeddedWebAsset> | null
    distDir: string
}): () => string | null {
    if (options.embeddedAssetMap) {
        const id = computeEmbeddedWebBuildId(options.embeddedAssetMap)
        return () => id
    }

    let marker: string | undefined
    let id: string | null = null
    return () => {
        try {
            const next = ['index.html', 'sw.js', 'assets'].map((name) => {
                const stat = statSync(join(options.distDir, name), { throwIfNoEntry: false })
                return stat ? `${stat.ino}:${stat.mtimeMs}:${stat.size}` : ''
            }).join('|')
            if (next !== marker) {
                id = computeDistWebBuildId(options.distDir)
                marker = id ? next : undefined
            }
        } catch {
            id = null
            marker = undefined
        }
        return id
    }
}
