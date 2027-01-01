import { marked } from 'marked';
import DOMPurify from 'dompurify';

// Files of the conversation, or pictures written in the text itself.
function isLocalPicture(src: string): boolean {
	if (/^data:image\//i.test(src)) return true;
	try {
		const url = new URL(src, location.href);
		return url.origin === location.origin && /^\/api\/conversations\/[^/]+\/download$/.test(url.pathname);
	} catch {
		return false;
	}
}

// A picture loads without a click, and its address can carry private data to
// its site. So one from the web becomes a link. Done in a document that is not
// shown, where nothing loads. Found pictures are shown by ActionGroup.svelte.
export function markdownToSafeHtml(markdown: string): string {
	marked.setOptions({ breaks: true, gfm: true });
	const clean = DOMPurify.sanitize(marked.parse(markdown, { async: false }) as string, {
		USE_PROFILES: { html: true },
		FORBID_TAGS: ['style', 'audio', 'video', 'source', 'track', 'picture', 'form'],
		FORBID_ATTR: ['style', 'srcset', 'background', 'poster']
	});
	const page = new DOMParser().parseFromString(clean, 'text/html');
	for (const element of page.querySelectorAll('[src]')) {
		const src = element.getAttribute('src') ?? '';
		if (element.tagName === 'IMG' && isLocalPicture(src)) continue;
		if (element.tagName !== 'IMG' || !/^https?:\/\//i.test(src)) {
			element.remove();
			continue;
		}
		const text = element.getAttribute('alt') || src;
		// Already inside a link: a link cannot hold another one.
		if (element.closest('a')) {
			element.replaceWith(text);
			continue;
		}
		const link = page.createElement('a');
		link.href = src;
		link.textContent = text;
		element.replaceWith(link);
	}
	return page.body.innerHTML;
}
