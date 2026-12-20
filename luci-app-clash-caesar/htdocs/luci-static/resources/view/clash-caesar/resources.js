'use strict';
'require view';
'require ui';
'require tools.clash_caesar as cc';

// External resources manager: Proxy Providers, Rule Providers and Geodata.
// Kept free of regex literals and template strings for OpenWrt SDK jsmin.

function formatUpdated(iso) {
	if (!iso)
		return '-';
	const t = Date.parse(iso);
	if (!t || t <= 0 || isNaN(t))
		return '-';
	return new Date(t).toLocaleString();
}

function subInfoText(info) {
	if (!info || info.Total == null)
		return '';
	const used = (+info.Upload || 0) + (+info.Download || 0);
	let t = _('%s of %s').format(cc.bytes(used), cc.bytes(info.Total));
	if (info.Expire)
		t += ' · ' + _('expires %s').format(new Date(info.Expire * 1000).toLocaleDateString());
	return t;
}

return view.extend({
	load() {
		return Promise.all([
			cc.api('GET', '/providers/proxies').catch((e) => ({ error: e.message })),
			cc.api('GET', '/providers/rules').catch((e) => ({ error: e.message })),
			cc.status().catch(() => ({}))
		]);
	},

	updateProxyProvider(name, btn) {
		if (btn)
			btn.disabled = true;
		return cc.api('PUT', '/providers/proxies/' + encodeURIComponent(name))
			.then(() => cc.exec(['probe']).catch(() => null))
			.then(() => this.reload())
			.then(() => ui.addNotification(null, E('p', _('Updated %s').format(name)), 'info'))
			.catch((e) => ui.addNotification(null, E('p', e.message), 'danger'))
			.finally(() => { if (btn) btn.disabled = false; });
	},

	updateRuleProvider(name, btn) {
		if (btn)
			btn.disabled = true;
		return cc.api('PUT', '/providers/rules/' + encodeURIComponent(name))
			.then(() => this.reload())
			.then(() => ui.addNotification(null, E('p', _('Updated %s').format(name)), 'info'))
			.catch((e) => ui.addNotification(null, E('p', e.message), 'danger'))
			.finally(() => { if (btn) btn.disabled = false; });
	},

	renderProxyProviders() {
		const map = (this.proxyProv && this.proxyProv.providers) || {};
		const list = Object.keys(map).map((k) => map[k])
			.filter((p) => p && p.vehicleType !== 'Compatible')
			.sort((a, b) => String(a.name).localeCompare(String(b.name)));

		const frag = document.createDocumentFragment();
		if (list.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' }, _('No proxy providers configured in the active profile.')));
			this.ppBox.replaceChildren(frag);
			this.ppAllBtn.disabled = true;
			return;
		}
		this.ppAllBtn.disabled = false;
		list.forEach((p) => {
			const updBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, _('Update'));
			updBtn.addEventListener('click', () => this.updateProxyProvider(p.name, updBtn));
			const sub = subInfoText(p.subscriptionInfo);
			frag.appendChild(E('div', { 'class': 'cc-list-row' }, [
				E('div', { 'class': 'cc-list-main' }, [
					E('div', { 'class': 'cc-list-title' }, [
						E('span', { 'style': 'font-weight:600' }, p.name),
						E('span', { 'class': 'cc-chip cc-chip-primary' }, _('%d nodes').format((p.proxies || []).length)),
						p.vehicleType ? E('span', { 'class': 'cc-chip' }, p.vehicleType) : null
					].filter(Boolean)),
					E('div', { 'class': 'cc-list-sub' }, [
						E('span', { 'class': 'cc-sub-text' }, _('Updated: %s').format(formatUpdated(p.updatedAt))),
						sub ? E('span', { 'class': 'cc-sub-text' }, sub) : null
					].filter(Boolean))
				]),
				E('div', { 'class': 'cc-list-side' }, [updBtn])
			]));
		});
		this.ppBox.replaceChildren(frag);
	},

	renderRuleProviders() {
		const map = (this.ruleProv && this.ruleProv.providers) || {};
		const q = String(this.rpFilter || '').trim().toLowerCase();
		const all = Object.keys(map).map((k) => map[k]).filter(Boolean)
			.sort((a, b) => String(a.name).localeCompare(String(b.name)));
		const list = !q ? all : all.filter((p) => String(p.name || '').toLowerCase().indexOf(q) > -1);

		const frag = document.createDocumentFragment();
		if (all.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' }, _('No rule providers configured in the active profile.')));
			this.rpBox.replaceChildren(frag);
			this.rpAllBtn.disabled = true;
			return;
		}
		this.rpAllBtn.disabled = list.length === 0;
		if (list.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' }, _('No matching rule providers')));
			this.rpBox.replaceChildren(frag);
			return;
		}
		list.forEach((p) => {
			const updBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, _('Update'));
			updBtn.addEventListener('click', () => this.updateRuleProvider(p.name, updBtn));
			frag.appendChild(E('div', { 'class': 'cc-list-row' }, [
				E('div', { 'class': 'cc-list-main' }, [
					E('div', { 'class': 'cc-list-title' }, [
						E('span', { 'style': 'font-weight:600' }, p.name),
						E('span', { 'class': 'cc-chip cc-chip-primary' }, _('%d entries').format(p.ruleCount || 0)),
						p.behavior ? E('span', { 'class': 'cc-chip' }, p.behavior) : null,
						p.format ? E('span', { 'class': 'cc-chip cc-chip-subtle' }, p.format) : null
					].filter(Boolean)),
					E('div', { 'class': 'cc-list-sub' }, [
						E('span', { 'class': 'cc-sub-text' }, (p.vehicleType || 'HTTP') + ' · ' + _('Updated: %s').format(formatUpdated(p.updatedAt)))
					])
				]),
				E('div', { 'class': 'cc-list-side' }, [updBtn])
			]));
		});
		this.rpBox.replaceChildren(frag);
	},

	renderGeo() {
		const geo = (this.st && this.st.geo) || {};
		const files = Object.keys(geo);
		const frag = document.createDocumentFragment();
		if (files.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' }, _('Not downloaded yet: the profile\'s first start fetches what it needs.')));
			this.geoBox.replaceChildren(frag);
			return;
		}
		files.forEach((f) => {
			frag.appendChild(E('div', { 'class': 'cc-list-row' }, [
				E('div', { 'class': 'cc-list-main' }, [
					E('div', { 'class': 'cc-list-title' }, [
						E('span', { 'style': 'font-weight:600;font-family:var(--cc-mono)' }, f),
						E('span', { 'class': 'cc-chip cc-chip-subtle' }, cc.bytes(geo[f].size))
					]),
					E('div', { 'class': 'cc-list-sub' }, [
						E('span', { 'class': 'cc-sub-text' }, _('Updated: %s').format(cc.date(geo[f].mtime)))
					])
				])
			]));
		});
		this.geoBox.replaceChildren(frag);
	},

	reload() {
		return this.load().then((data) => {
			this.proxyProv = data[0] || {};
			this.ruleProv = data[1] || {};
			this.st = data[2] || {};
			this.renderProxyProviders();
			this.renderRuleProviders();
			this.renderGeo();
		});
	},

	render(data) {
		const head = cc.heading(_('Resources'));
		this.proxyProv = data[0] || {};
		this.ruleProv = data[1] || {};
		this.st = data[2] || {};
		this.rpFilter = '';

		const apiErr = this.proxyProv.error || this.ruleProv.error;
		const warn = apiErr ? E('div', { 'class': 'alert-message warning', 'style': 'margin-bottom:14px' },
			cc.httpsBlocked()
				? _('LuCI is open over HTTPS but the core controller is plain HTTP, so the browser blocks it. Open LuCI over HTTP.')
				: _('Cannot reach the core controller (%s). Is Clash Caesar running?').format(apiErr)) : null;

		this.ppAllBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, _('Update all'));
		this.ppAllBtn.addEventListener('click', ui.createHandlerFn(this, () => {
			const map = (this.proxyProv && this.proxyProv.providers) || {};
			const names = Object.keys(map).filter((k) => map[k] && map[k].vehicleType !== 'Compatible');
			return Promise.all(names.map((n) => cc.api('PUT', '/providers/proxies/' + encodeURIComponent(n)).catch(() => null)))
				.then(() => cc.exec(['probe']).catch(() => null))
				.then(() => this.reload())
				.then(() => ui.addNotification(null, E('p', _('Done')), 'info'));
		}));
		this.ppBox = E('div', { 'class': 'cc-list-box' });

		const rpInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:200px',
			'placeholder': _('Filter rule providers…')
		});
		rpInput.addEventListener('input', () => {
			this.rpFilter = rpInput.value;
			this.renderRuleProviders();
		});
		this.rpAllBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, _('Update all'));
		this.rpAllBtn.addEventListener('click', ui.createHandlerFn(this, () => {
			const map = (this.ruleProv && this.ruleProv.providers) || {};
			const names = Object.keys(map);
			return Promise.all(names.map((n) => cc.api('PUT', '/providers/rules/' + encodeURIComponent(n)).catch(() => null)))
				.then(() => this.reload())
				.then(() => ui.addNotification(null, E('p', _('Done')), 'info'));
		}));
		this.rpBox = E('div', { 'class': 'cc-list-box' });

		this.geoLog = E('div', { 'style': 'margin-top:8px;font-size:12px;color:var(--cc-fg-muted);white-space:pre-wrap' });
		const geoBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, _('Update geodata'));
		geoBtn.addEventListener('click', ui.createHandlerFn(this, () => {
			this.geoLog.textContent = _('Downloading…');
			return cc.job('geo', ['geo_update'], (log) => { this.geoLog.textContent = log; })
				.then((log) => {
					this.geoLog.textContent = (log || '').trim() || _('Done');
					return this.reload();
				}, (e) => { this.geoLog.textContent = e.message; });
		}));
		this.geoBox = E('div', { 'class': 'cc-list-box' });

		this.renderProxyProviders();
		this.renderRuleProviders();
		this.renderGeo();

		return E('div', {}, [
			head,
			warn,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-sec-head' }, [E('h3', {}, _('Proxy providers')), this.ppAllBtn]),
				this.ppBox
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-sec-head' }, [
					E('h3', {}, _('Rule providers')),
					E('div', { 'style': 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, [rpInput, this.rpAllBtn])
				]),
				this.rpBox
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-sec-head' }, [E('h3', {}, _('Geodata')), geoBtn]),
				this.geoBox,
				this.geoLog
			])
		].filter(Boolean));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
