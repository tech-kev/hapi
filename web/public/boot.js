// Runs synchronously in <head> before the app bundle so font scale and
// theme background apply on first paint. Kept as a file (not inline) so the
// hub's Content-Security-Policy can use script-src 'self' without hashes.
(function () {
    try {
        var raw = localStorage.getItem('hapi-font-scale')
        var scale = Number(raw)
        if (scale === 0.8 || scale === 0.9 || scale === 1 || scale === 1.1 || scale === 1.2) {
            document.documentElement.style.setProperty('--app-font-scale', String(scale))
        }
    } catch (error) {
        // Ignore storage errors.
    }
})();

(function () {
    var lightColor = '#ffffff'
    var darkColor = '#1c1c1e'
    var oledColor = '#000000'
    var themeBackgrounds = {
        notion: { light: '#fafafa', dark: '#191919' },
        one: { light: '#fbfbff', dark: '#1f2433' },
        proof: { light: '#f8f7f2', dark: '#18231f' },
        raycast: { light: '#ffffff', dark: '#201617' },
        'rose-pine': { light: '#fffaf3', dark: '#191724' },
        solarized: { light: '#fdf6e3', dark: '#002b36' },
        vercel: { light: '#ffffff', dark: '#000000' },
        'vs-code-plus': { light: '#ffffff', dark: '#1e1e1e' },
        xcode: { light: '#f7f9ff', dark: '#1f2024' },
        linear: { light: '#f7f7fb', dark: '#08090d' },
        lobster: { light: '#fff7f4', dark: '#161821' },
        material: { light: '#fffbfe', dark: '#1c1b1f' },
        matrix: { light: '#f5fff7', dark: '#030806' },
        monokai: { light: '#f8f7ef', dark: '#272822' },
        'night-owl': { light: '#fbfdff', dark: '#011627' },
        nord: { light: '#eceff4', dark: '#2e3440' },
    }

    function getInitialScheme() {
        try {
            var appearance = localStorage.getItem('hapi-appearance')
            if (appearance === 'dark' || appearance === 'light' || appearance === 'oled') return appearance
        } catch (error) {
            // Ignore storage errors.
        }

        return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
    }

    var scheme = getInitialScheme()
    var colorTheme = 'default'
    try {
        var storedColorTheme = localStorage.getItem('hapi-color-theme')
        if (storedColorTheme && themeBackgrounds[storedColorTheme]) colorTheme = storedColorTheme
    } catch (error) {
        // Ignore storage errors.
    }
    var paletteScheme = scheme === 'light' ? 'light' : 'dark'
    var color = colorTheme === 'default'
        ? (scheme === 'oled' ? oledColor : (scheme === 'dark' ? darkColor : lightColor))
        : themeBackgrounds[colorTheme][paletteScheme]
    document.documentElement.setAttribute('data-theme', scheme)
    document.documentElement.setAttribute('data-color-theme', colorTheme)
    document.documentElement.style.backgroundColor = color
    document.querySelector('meta[name="theme-color"]').setAttribute('content', color)
})();
