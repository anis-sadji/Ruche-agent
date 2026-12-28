import { register, init } from 'svelte-i18n';

// Reuses the existing 15 fully-translated locale bundles as-is (1700+ keys,
// flat "SCREEN$KEY" naming from the old i18next setup) -- copied verbatim
// into static/locales, no re-translation needed. Backend Settings.language
// is the source of truth once loaded (see routes/(app)/+layout.svelte);
// this just needs a sane locale before that arrives.
//
// Known gap: a handful of source strings use i18next-style "{{var}}"
// interpolation, but svelte-i18n/intl-messageformat expects ICU "{var}".
// None of the keys used so far need interpolation -- revisit if/when one
// does (reformat that specific string, not a global migration).
export const SUPPORTED_LOCALES = [
	'ar',
	'ca',
	'de',
	'en',
	'es',
	'fr',
	'it',
	'ja',
	'ko-KR',
	'no',
	'pt',
	'tr',
	'uk',
	'zh-CN',
	'zh-TW'
] as const;

for (const locale of SUPPORTED_LOCALES) {
	register(locale, () => fetch(`/locales/${locale}/translation.json`).then((r) => r.json()));
}

// Last language confirmed by the backend (Settings.language), cached so the
// *next* app load starts directly on the right locale. Without this,
// initialLocale is guessed from the navigator; when the guess disagrees with
// the backend setting, locale.set() later triggers a second bundle load,
// flipping $isLoading back to true and blanking the whole app a second time
// (the (app) layout gates rendering on !$isLoading).
const LOCALE_CACHE_KEY = 'confirmed-locale';

export function cacheLocale(lang: string) {
	try {
		localStorage.setItem(LOCALE_CACHE_KEY, lang);
	} catch {
		// localStorage unavailable -- worst case is the old double-load.
	}
}

function cachedLocale(): string | null {
	try {
		const cached = localStorage.getItem(LOCALE_CACHE_KEY);
		return cached && (SUPPORTED_LOCALES as readonly string[]).includes(cached) ? cached : null;
	} catch {
		return null;
	}
}

let initialized = false;

export function initI18n() {
	if (initialized) return;
	initialized = true;
	init({
		fallbackLocale: 'en',
		initialLocale: cachedLocale() ?? 'en'
	});
}
