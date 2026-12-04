import packageJson from '../package.json'

// Injected via `bun build --define` in scripts/build-executable.ts.
declare const HAPI_BUILD_GIT_HASH: string
declare const HAPI_BUILD_GIT_DIRTY: string
declare const HAPI_BUILD_GIT_TAG: string

export type CliBuildInfo = {
    version: string
    gitHash: string | null
    dirty: boolean | null
    tag: string | null
}

export function getCliBuildInfo(): CliBuildInfo {
    const gitHash = typeof HAPI_BUILD_GIT_HASH !== 'undefined' ? HAPI_BUILD_GIT_HASH : null
    const dirty = typeof HAPI_BUILD_GIT_DIRTY !== 'undefined' ? HAPI_BUILD_GIT_DIRTY === 'true' : null
    const tag = typeof HAPI_BUILD_GIT_TAG !== 'undefined' && HAPI_BUILD_GIT_TAG ? HAPI_BUILD_GIT_TAG : null
    return { version: packageJson.version, gitHash, dirty, tag }
}

export function formatCliVersion(info: CliBuildInfo = getCliBuildInfo()): string {
    if (!info.gitHash) {
        return `hapi version: ${info.version} (source)`
    }
    const state = info.dirty ? 'dirty' : 'clean'
    const tag = info.tag ? `, tag ${info.tag}` : ''
    return `hapi version: ${info.version} (${info.gitHash}, ${state}${tag})`
}
