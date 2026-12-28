const LIGHT_KEY = 'theme-light';
const ACCENT_DARK_KEY = 'accent-dark';
const ACCENT_LIGHT_KEY = 'accent-light';

export const DEFAULT_ACCENT_DARK = '#c9b974';
export const DEFAULT_ACCENT_LIGHT = '#F4B400';

// Runes-based reactive theme state. localStorage is only a same-device cache
// for the flash-prevention script in app.html (see there for why); the
// backend Settings (light_theme_enabled / accent_color_dark /
// accent_color_light) is the real source of truth, reconciled into this
// store by syncFromSettings() once /api/v1/settings has loaded.
class ThemeState {
	isLight = $state(true);
	accentDark = $state(DEFAULT_ACCENT_DARK);
	accentLight = $state(DEFAULT_ACCENT_LIGHT);

	get accent() {
		return this.isLight ? this.accentLight : this.accentDark;
	}
}

export const theme = new ThemeState();

function apply() {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;
	root.setAttribute('data-theme', theme.isLight ? 'light' : 'dark');
	root.style.setProperty('--app-primary', theme.accent);
	try {
		localStorage.setItem(LIGHT_KEY, String(theme.isLight));
		localStorage.setItem(ACCENT_DARK_KEY, theme.accentDark);
		localStorage.setItem(ACCENT_LIGHT_KEY, theme.accentLight);
	} catch {
		// localStorage unavailable (private mode, etc.) -- theme still applies
		// for this session, just doesn't survive a refresh.
	}
}

export function initThemeFromCache() {
	if (typeof localStorage === 'undefined') return;
	const rawLight = localStorage.getItem(LIGHT_KEY);
	theme.isLight = rawLight === null ? true : rawLight === 'true';
	theme.accentDark = localStorage.getItem(ACCENT_DARK_KEY) || DEFAULT_ACCENT_DARK;
	theme.accentLight = localStorage.getItem(ACCENT_LIGHT_KEY) || DEFAULT_ACCENT_LIGHT;
	
	// Upgrade old orange default to new yellow default for light theme
	if (theme.accentLight === '#ea580c' || theme.accentLight === '#FFB820' || theme.accentLight === '#e8a817') {
		theme.accentLight = DEFAULT_ACCENT_LIGHT;
		try { localStorage.removeItem(ACCENT_LIGHT_KEY); } catch (e) {}
	}
	
	// Upgrade old gold default to new yellow default for dark theme
	if (theme.accentDark === '#FFB820') {
		theme.accentDark = DEFAULT_ACCENT_DARK;
		try { localStorage.removeItem(ACCENT_DARK_KEY); } catch (e) {}
	}
	
	apply();
}

export function syncFromSettings(settings: {
	light_theme_enabled?: boolean | string | null;
	accent_color_dark?: string | null;
	accent_color_light?: string | null;
}) {
	if (
		settings.light_theme_enabled !== undefined &&
		settings.light_theme_enabled !== null &&
		settings.light_theme_enabled !== 'null'
	) {
		theme.isLight = settings.light_theme_enabled === true || settings.light_theme_enabled === 'true';
	}
	theme.accentDark = (settings.accent_color_dark && settings.accent_color_dark !== 'null') ? settings.accent_color_dark : DEFAULT_ACCENT_DARK;
	theme.accentLight = (settings.accent_color_light && settings.accent_color_light !== 'null') ? settings.accent_color_light : DEFAULT_ACCENT_LIGHT;
	
	// Upgrade old orange default to new yellow default for light theme
	if (theme.accentLight === '#ea580c' || theme.accentLight === '#FFB820' || theme.accentLight === '#e8a817') {
		theme.accentLight = DEFAULT_ACCENT_LIGHT;
	}
	
	// Upgrade old gold default to new yellow default for dark theme
	if (theme.accentDark === '#FFB820') {
		theme.accentDark = DEFAULT_ACCENT_DARK;
	}
	
	apply();
}

export function setLight(enabled: boolean) {
	theme.isLight = enabled;
	apply();
}

export function setAccent(color: string) {
	if (theme.isLight) theme.accentLight = color;
	else theme.accentDark = color;
	apply();
}

export function resetAccents() {
	theme.accentDark = DEFAULT_ACCENT_DARK;
	theme.accentLight = DEFAULT_ACCENT_LIGHT;
	apply();
}
