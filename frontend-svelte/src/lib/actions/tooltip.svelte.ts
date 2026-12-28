export function tooltip(node: HTMLElement, text: string) {
	let tooltipNode: HTMLDivElement | null = null;
	let _text = text;

	function createTooltip() {
		if (tooltipNode) return;
		if (!_text) return;
        
		tooltipNode = document.createElement('div');
		tooltipNode.textContent = _text;
		tooltipNode.className = 'absolute z-[10000] rounded-md border px-2.5 py-1 text-xs font-medium shadow-md pointer-events-none opacity-0 transition-opacity duration-150 ease-in-out';
		// Explicit request: deliberately inverted relative to the app's own
		// theme (light background in dark mode, dark background in light
		// mode) instead of matching it -- a small floating tooltip needs its
		// own strong contrast against whatever's behind it, same reasoning
		// VS Code/GitHub tooltips use, rather than blending into a themed
		// surface color that can end up low-contrast against itself.
		const isLightTheme = document.documentElement.getAttribute('data-theme') === 'light';
		tooltipNode.style.backgroundColor = isLightTheme ? '#1a1a1a' : '#ffffff';
		tooltipNode.style.color = isLightTheme ? '#ffffff' : '#1a1a1a';
		tooltipNode.style.borderColor = isLightTheme ? '#3a3a3a' : '#d4d4d4';
		
		document.body.appendChild(tooltipNode);
		
		// Position it
		const rect = node.getBoundingClientRect();
		const tooltipRect = tooltipNode.getBoundingClientRect();
		
		// Position at bottom center of the target by default
		let top = rect.bottom + window.scrollY + 6;
		let left = rect.left + window.scrollX + (rect.width / 2) - (tooltipRect.width / 2);
		
		// Prevent overflow horizontally
		if (left < 4) left = 4;
		if (left + tooltipRect.width > window.innerWidth - 4) left = window.innerWidth - tooltipRect.width - 4;
		
		// If bottom overflows, put it on top
		if (top + tooltipRect.height > window.innerHeight + window.scrollY - 4) {
			top = rect.top + window.scrollY - tooltipRect.height - 6;
		}

		tooltipNode.style.top = `${top}px`;
		tooltipNode.style.left = `${left}px`;
		
		// Trigger opacity transition
		requestAnimationFrame(() => {
			if (tooltipNode) tooltipNode.style.opacity = '1';
		});
	}

	function destroyTooltip() {
		if (tooltipNode) {
			tooltipNode.remove();
			tooltipNode = null;
		}
	}

	function onMouseEnter() {
		createTooltip();
	}

	function onMouseLeave() {
		destroyTooltip();
	}
    
	function onMouseDown() {
		destroyTooltip();
	}

	node.addEventListener('mouseenter', onMouseEnter);
	node.addEventListener('mouseleave', onMouseLeave);
	node.addEventListener('mousedown', onMouseDown);
	node.addEventListener('focus', onMouseEnter);
	node.addEventListener('blur', onMouseLeave);

	return {
		update(newText: string) {
			_text = newText;
			if (tooltipNode) {
				tooltipNode.textContent = _text;
			}
		},
		destroy() {
			destroyTooltip();
			node.removeEventListener('mouseenter', onMouseEnter);
			node.removeEventListener('mouseleave', onMouseLeave);
			node.removeEventListener('mousedown', onMouseDown);
			node.removeEventListener('focus', onMouseEnter);
			node.removeEventListener('blur', onMouseLeave);
		}
	};
}
