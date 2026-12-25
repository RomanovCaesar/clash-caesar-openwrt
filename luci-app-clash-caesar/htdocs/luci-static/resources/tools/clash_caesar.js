'use strict';
'require baseclass';
'require fs';
'require uci';
'require ui';
'require request';

const HELPER = '/usr/share/clash-caesar/caesar.sh';
const THEME_KEY = 'cc_theme';
const SVG_NS = 'http://www.w3.org/2000/svg';
const RIPPLE_SEL = 'button, .cbi-button, .btn, .cc-btn, .cc-theme-btn, .cc-icon-btn, .cc-segmented-btn, .cc-delay-btn, .cc-region-btn, .cc-pin-btn, .cc-eye-btn, .cc-dropdown-item, .cc-node-card, .cc-group-card, ul.cbi-tabmenu > li > a, .tabs > li > a';

function installRipple() {
	if (window.__ccRippleBound)
		return;
	window.__ccRippleBound = true;
	document.addEventListener('pointerdown', (e) => {
		if (!document.body || !document.body.classList.contains('cc-md3-page'))
			return;
		if (e.pointerType === 'mouse' && e.button !== 0)
			return;
		const t = e.target;
		const el = (t && t.closest) ? t.closest(RIPPLE_SEL) : null;
		if (!el || el.tagName === 'INPUT' || el.disabled || el.getAttribute('disabled') != null || el.classList.contains('is-readonly'))
			return;
		const rect = el.getBoundingClientRect();
		if (!rect.width || !rect.height)
			return;
		const x = e.clientX - rect.left;
		const y = e.clientY - rect.top;
		const rx = Math.max(x, rect.width - x);
		const ry = Math.max(y, rect.height - y);
		const radius = Math.sqrt(rx * rx + ry * ry) + 2;
		const size = radius * 2;

		const wave = document.createElement('span');
		wave.className = 'cc-ripple';
		wave.style.width = size + 'px';
		wave.style.height = size + 'px';
		wave.style.left = (x - radius) + 'px';
		wave.style.top = (y - radius) + 'px';
		el.appendChild(wave);

		void wave.offsetWidth;
		wave.classList.add('is-expanding');

		const downAt = Date.now();
		let ended = false;
		const fadeOut = () => {
			if (ended)
				return;
			ended = true;
			window.removeEventListener('pointerup', fadeOut, true);
			window.removeEventListener('pointercancel', fadeOut, true);
			el.removeEventListener('pointerleave', fadeOut);
			const wait = Math.max(0, 160 - (Date.now() - downAt));
			window.setTimeout(() => {
				wave.classList.add('is-fading');
				window.setTimeout(() => {
					if (wave.parentNode)
						wave.parentNode.removeChild(wave);
				}, 280);
			}, wait);
		};
		window.addEventListener('pointerup', fadeOut, true);
		window.addEventListener('pointercancel', fadeOut, true);
		el.addEventListener('pointerleave', fadeOut, { once: true });
		window.setTimeout(fadeOut, 900);
	}, true);
}

function svgIcon(paths) {
	const el = document.createElementNS(SVG_NS, 'svg');
	el.setAttribute('viewBox', '0 0 24 24');
	el.setAttribute('fill', 'none');
	el.setAttribute('stroke', 'currentColor');
	el.setAttribute('stroke-width', '2');
	el.setAttribute('stroke-linecap', 'round');
	el.setAttribute('stroke-linejoin', 'round');
	paths.forEach((d) => {
		const p = document.createElementNS(SVG_NS, 'path');
		p.setAttribute('d', d);
		el.appendChild(p);
	});
	return el;
}

function detectLuciDark() {
	const root = document.documentElement;
	return root.getAttribute('data-darkmode') === 'true' ||
		root.classList.contains('dark') ||
		document.body.classList.contains('dark');
}

function savedTheme() {
	try {
		const v = window.localStorage.getItem(THEME_KEY);
		if (v === 'light' || v === 'dark')
			return v;
	}
	catch (e) {}
	return detectLuciDark() ? 'dark' : 'light';
}

return baseclass.extend({
	exec(args) {
		return fs.exec(HELPER, args).then((res) => {
			if (res.code !== 0)
				throw new Error((res.stderr || res.stdout || '').trim() || _('Command failed (%d)').format(res.code));
			return res.stdout || '';
		});
	},

	execJSON(args) {
		return this.exec(args).then((out) => JSON.parse(out));
	},

	status() {
		return this.execJSON(['status']);
	},

	// Long work (downloads) runs in the background on the router; this polls until it ends.
	job(name, args, onLog) {
		return this.exec(['job', name].concat(args)).then(() => new Promise((resolve, reject) => {
			const tick = () => this.execJSON(['job_status', name]).then((st) => {
				if (onLog)
					onLog(st.log || '');
				if (st.running)
					return window.setTimeout(tick, 1500);
				if (st.rc === 0)
					resolve(st.log || '');
				else
					reject(new Error((st.log || '').trim().split('\n').pop() || _('Failed')));
			}).catch(reject);
			window.setTimeout(tick, 1000);
		}));
	},

	notify(promise, done) {
		return promise.then((out) => {
			ui.addNotification(null, E('p', done || _('Done')), 'info');
			return out;
		}, (err) => {
			ui.addNotification(null, E('p', err.message), 'danger');
			throw err;
		});
	},

	isDark() {
		return document.documentElement.getAttribute('data-cc-theme') === 'dark';
	},

	setTheme(mode) {
		const dark = mode === 'dark';
		document.documentElement.setAttribute('data-cc-theme', dark ? 'dark' : 'light');
		try {
			window.localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
		}
		catch (e) {}
		document.querySelectorAll('.cc-theme-btn').forEach((btn) => this.syncThemeBtn(btn));
	},

	syncThemeBtn(btn) {
		const dark = this.isDark();
		const icon = dark
			? svgIcon(['M12 3a6 6 0 0 0 9 9a9 9 0 1 1 -9 -9z'])
			: svgIcon(['M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0 -8z', 'M12 2v2', 'M12 20v2', 'M4.93 4.93l1.41 1.41', 'M17.66 17.66l1.41 1.41', 'M2 12h2', 'M20 12h2', 'M4.93 19.07l1.41 -1.41', 'M17.66 6.34l1.41 -1.41']);
		btn.title = dark ? _('Switch to light mode') : _('Switch to dark mode');
		btn.replaceChildren(icon, E('span', {}, dark ? _('Dark mode') : _('Light mode')));
	},

	themeButton() {
		const btn = E('button', { 'type': 'button', 'class': 'cc-theme-btn' });
		this.syncThemeBtn(btn);
		btn.addEventListener('click', () => this.setTheme(this.isDark() ? 'light' : 'dark'));
		return btn;
	},

	theme(wide) {
		if (!document.getElementById('cc-md3-css')) {
			const href = L.resource('clash-caesar/caesar.css');
			document.head.appendChild(E('link', {
				'id': 'cc-md3-css',
				'rel': 'stylesheet',
				'href': href + (href.indexOf('?') > -1 ? '&' : '?') + 'cc=032'
			}));
		}
		installRipple();
		if (!document.documentElement.getAttribute('data-cc-theme'))
			document.documentElement.setAttribute('data-cc-theme', savedTheme());
		document.body.classList.add('cc-md3-page');
		document.body.classList.toggle('cc-md3-wide', Boolean(wide));
	},

	// Page heading with the Clash Caesar logo in front and theme toggle on the right.
	heading(text, wide, noThemeBtn) {
		this.theme(wide);
		return this.brand(E('h2', {}, text), noThemeBtn);
	},

	brand(h, noThemeBtn) {
		if (h && !h.querySelector('.cc-logo')) {
			h.style.display = 'flex';
			h.style.alignItems = 'center';
			h.style.gap = '.45em';
			h.insertBefore(E('img', {
				'class': 'cc-logo', 'src': L.resource('clash-caesar/logo.png'), 'alt': '',
				'width': 30, 'height': 30, 'style': 'flex:none;border-radius:7px'
			}), h.firstChild);
			if (!noThemeBtn)
				h.appendChild(this.themeButton());
		}
		return h;
	},

	// For form.Map pages, whose heading the Map renders.
	branded(node) {
		this.theme(false);
		this.brand(node.querySelector('h2'));
		return node;
	},

	// The core's REST controller, reached straight from the browser.
	controller() {
		return uci.load('clash-caesar').then(() => ({
			base: 'http://%s:%s'.format(window.location.hostname, uci.get('clash-caesar', 'main', 'controller_port') || '9090'),
			secret: uci.get('clash-caesar', 'main', 'secret') || ''
		}));
	},

	httpsBlocked() {
		return window.location.protocol === 'https:';
	},

	api(method, path, body) {
		return this.controller().then((c) => fetch(c.base + path, {
			method: method,
			headers: Object.assign({ 'Authorization': 'Bearer ' + c.secret },
				body ? { 'Content-Type': 'application/json' } : {}),
			body: body ? JSON.stringify(body) : null
		})).then((res) => {
			if (!res.ok)
				return res.text().then((t) => { throw new Error(t || res.statusText); });
			return res.status === 204 ? null : res.json().catch(() => null);
		});
	},

	VARIANTS: [['cn', _('China mainland')], ['ru', _('Russia')], ['ir', _('Iran')]],

	// Choices of a template select: the built-in template, imported ones, none.
	templateChoices(o) {
		o.value('builtin', _('Built-in template'));
		uci.sections('clash-caesar', 'template').forEach((t) => o.value(t['.name'], t.name || t['.name']));
		o.value('none', _('No template'));
	},

	// Readable name of a template value ('' = follow the default).
	templateLabel(v) {
		if (!v)
			return _('Default');
		if (v === 'none')
			return _('No template');
		if (v === 'builtin') {
			const r = this.VARIANTS.filter((x) => x[0] === (uci.get('clash-caesar', 'main', 'template_variant') || 'cn'))[0];
			return _('Built-in template') + (r ? ' (' + r[1] + ')' : '');
		}
		if (v === 'cn' || v === 'ru' || v === 'ir')
			return _('Built-in template') + ' (' + v + ')';
		return uci.get('clash-caesar', v, 'name') || v;
	},

	// Whole file from the router, past the ubus message size limit.
	readFile(path) {
		return fs.read_direct(path).then((t) => t == null ? '' : String(t));
	},

	// Text to a file on the router (the ACL names the paths).
	writeFile(path, text) {
		const data = new FormData();
		data.append('sessionid', L.env.sessionid);
		data.append('filename', path);
		data.append('filedata', new Blob([text], { type: 'application/octet-stream' }));
		return request.post(L.env.cgi_base + '/cgi-upload', data).then((res) => {
			const reply = res.json();
			if (L.isObject(reply) && reply.failure)
				throw new Error(_('Upload request failed: %s').format(reply.message));
		});
	},

	bytes(n) {
		const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
		let i = 0;
		n = +n || 0;
		while (n >= 1024 && i < u.length - 1) {
			n /= 1024;
			i++;
		}
		return (i ? n.toFixed(1) : Math.round(n)) + ' ' + u[i];
	},

	date(ts) {
		return ts ? new Date(ts * 1000).toLocaleString() : '-';
	},

	// "upload=1; download=2; total=3; expire=4" from the Subscription-Userinfo header.
	userinfo(s) {
		const r = {};
		(s || '').split(';').forEach((kv) => {
			const m = kv.trim().match(/^(\w+)=(\d+)/);
			if (m)
				r[m[1]] = +m[2];
		});
		if (r.total == null)
			return '';
		let t = _('%s of %s').format(this.bytes((r.upload || 0) + (r.download || 0)), this.bytes(r.total));
		if (r.expire)
			t += ' · ' + _('expires %s').format(new Date(r.expire * 1000).toLocaleDateString());
		return t;
	}
});
