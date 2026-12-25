// ==================== 安全 SVG 操作 ====================

/**
 * 补齐根 <svg> 缺失的 xmlns 命名空间。
 * 插件用 addIcon() 注册的自定义图标（BRAT、Excalidraw、Templater 等）
 * 经 outerHTML 取出后没有 xmlns，按 image/svg+xml 解析会得到命名空间为 null
 * 的元素，插入 DOM 后浏览器不会按 SVG 渲染（表现为图标空白）。
 */
export function ensureSvgNamespace(svgContent: string): string {
	const trimmed = (svgContent || '').trim();
	if (!trimmed.includes('<svg')) return trimmed;
	return trimmed.replace(/<svg(?![^>]*\bxmlns\s*=)/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

/**
 * 安全地将 SVG 内容插入到元素中
 */
export function setSvgContent(element: HTMLElement, svgContent: string): void {
	element.empty();
	if (!svgContent || !svgContent.includes('<svg')) return;

	const parser = new DOMParser();
	const doc = parser.parseFromString(ensureSvgNamespace(svgContent), 'image/svg+xml');
	const svg = doc.querySelector('svg');
	if (svg) {
		hardenSvg(svg);
		svg.classList.add('svg-icon');
		svg.removeAttribute('width');
		svg.removeAttribute('height');
		element.appendChild(svg);
	}
}

/**
 * 解析 SVG 内容并返回 SVG 元素
 */
export function parseSvg(svgContent: string): SVGSVGElement | null {
	if (!svgContent || !svgContent.includes('<svg')) return null;

	const parser = new DOMParser();
	const doc = parser.parseFromString(ensureSvgNamespace(svgContent), 'image/svg+xml');
	const svg = doc.querySelector('svg');
	if (svg) hardenSvg(svg);
	return svg;
}

/**
 * 移除 SVG 中的事件属性、危险元素与外链，防止粘贴的自定义 SVG 成为自我 XSS 载体
 */
export function hardenSvg(svg: SVGSVGElement): void {
	const scrub = (el: Element) => {
		// 1) 删除所有事件处理属性（onclick/onload 等）
		Array.from(el.attributes).forEach(attr => {
			if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
		});
		// 2) 删除危险元素
		if (el.tagName === 'script' || el.tagName === 'foreignObject') {
			el.remove();
			return;
		}
		// 3) a 标签的 javascript: 协议链接
		if (el.tagName === 'a') {
			const href = el.getAttribute('href') || '';
			if (href.toLowerCase().startsWith('javascript:')) el.removeAttribute('href');
		}
		// 4) use/image 的外部引用（仅保留本地 #id 引用）
		if (el.tagName === 'use' || el.tagName === 'image') {
			['href', 'xlink:href'].forEach(attr => {
				const v = el.getAttribute(attr);
				if (v && !v.startsWith('#')) el.removeAttribute(attr);
			});
		}
	};
	scrub(svg);
	svg.querySelectorAll('*').forEach(scrub);
}

/**
 * 从完整功能名中提取短标签（去掉 "插件名: " 之类的前缀）
 */
export function extractActionLabel(fullName: string): string {
	// 冒号：插件/分类前缀的标准分隔符
	for (const sep of [':', '：']) {
		if (fullName.includes(sep)) {
			const parts = fullName.split(sep);
			if (parts.length > 1) {
				const label = parts.slice(1).join(sep).trim();
				if (label) return label;
			}
		}
	}

	// 连字符：仅「空格 - 空格」才算分隔符，
	// 避免 "Read-only mode"、"well-known" 这类词内连字符被误切
	const dash = fullName.match(/\s[-–—]\s/);
	if (dash && dash.index !== undefined) {
		const label = fullName.slice(dash.index + dash[0].length).trim();
		if (label) return label;
	}

	// 竖线
	if (fullName.includes('|')) {
		const parts = fullName.split('|');
		if (parts.length > 1) {
			const label = parts.slice(1).join('|').trim();
			if (label) return label;
		}
	}

	return fullName;
}

/**
 * 清理 SVG 中的硬编码颜色值，使其继承主题颜色
 */
export function sanitizeSvgColors(svg: SVGSVGElement): void {
	try {
		const keepValues = new Set(['none', 'currentColor']);
		const colorAttrs = ['fill', 'stroke'];

		svg.querySelectorAll('*').forEach(el => {
			colorAttrs.forEach(attr => {
				const value = el.getAttribute(attr);
				if (value && !keepValues.has(value)) {
					if (value.startsWith('#') || value.startsWith('rgb') || value.startsWith('hsl') ||
						/^[a-zA-Z]+$/.test(value)) {
						el.setAttribute(attr, 'currentColor');
					}
				}
			});
		});

		// Also check the root <svg> element itself, not just descendants
		// 只要存在 fill/stroke 声明（即使是 fill="none" 这种有意描边风格）就不干预；
		// 仅当整个 SVG 完全没有颜色属性时才补 fill="currentColor" 保证可见
		const hasFill = svg.hasAttribute('fill') || svg.querySelector('[fill]');
		const hasStroke = svg.hasAttribute('stroke') || svg.querySelector('[stroke]');
		if (!hasFill && !hasStroke) {
			svg.setAttribute('fill', 'currentColor');
		}
	} catch (e) {
		console.warn('Sidebar Organizer: failed to sanitize SVG colors', e);
	}
}
