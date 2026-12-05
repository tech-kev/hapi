/**
 * Label stored with this browser's sign-in, shown in the device list under
 * Settings → Account (e.g. "Web · Firefox · Linux").
 */
export function describeWebClient(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
    const browser = /Edg\//.test(userAgent) ? 'Edge'
        : /OPR\//.test(userAgent) ? 'Opera'
            : /Firefox\//.test(userAgent) ? 'Firefox'
                : /Chrome\//.test(userAgent) ? 'Chrome'
                    : /Safari\//.test(userAgent) ? 'Safari'
                        : null
    const os = /Android/.test(userAgent) ? 'Android'
        : /iPhone|iPad|iPod/.test(userAgent) ? 'iOS'
            : /Windows/.test(userAgent) ? 'Windows'
                : /Mac OS X|Macintosh/.test(userAgent) ? 'macOS'
                    : /Linux/.test(userAgent) ? 'Linux'
                        : null
    return ['Web', browser, os].filter(Boolean).join(' · ')
}
