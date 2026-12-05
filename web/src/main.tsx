import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { RouterProvider } from '@tanstack/react-router'
import './index.css'
import { initializeFontScale } from '@/hooks/useFontScale'
import { queryClient } from './lib/query-client'
import { createAppRouter } from './router'
import { I18nProvider, detectInitialLocale, loadLocaleDictionary } from './lib/i18n-context'
import { restoreSpaRedirect } from './lib/spaRedirect'
import { installScrollRestorationGuard } from './lib/scrollStorageGuard'

async function bootstrap() {
    installScrollRestorationGuard()
    initializeFontScale()

    // Handle static-host 404 redirects for SPA routing: a 404.html stores the
    // path in sessionStorage and redirects to /.
    restoreSpaRedirect()

    // Non-English dictionaries are lazy chunks (SOF-76). Load the initial one
    // before the first render so the app does not flash in English; it is one
    // small request, served from the PWA precache once installed. A failed
    // load falls back to English.
    await loadLocaleDictionary(detectInitialLocale()).catch(() => {})

    const router = createAppRouter()

    ReactDOM.createRoot(document.getElementById('root')!).render(
        <React.StrictMode>
            <I18nProvider>
                <QueryClientProvider client={queryClient}>
                    <RouterProvider router={router} />
                    {import.meta.env.DEV ? <ReactQueryDevtools initialIsOpen={false} /> : null}
                </QueryClientProvider>
            </I18nProvider>
        </React.StrictMode>
    )
}

void bootstrap()
