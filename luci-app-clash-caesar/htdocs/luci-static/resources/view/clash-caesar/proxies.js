'use strict';
'require view';
'require ui';
'require tools.clash_caesar as cc';

const TEST_URL = 'https://www.gstatic.com/generate_204';

return view.extend({
	load() {
		return cc.api('GET', '/proxies').catch((e) => ({ error: e.message }));
	},

	delayOf(name) {
		const p = this.proxies[name];
		if (!p)
			return null;
		if (p.all && p.now)
			return this.delayOf(p.now);
		const h = p.history || [];
		return h.length ? h[h.length - 1].delay : null;
	},

	delayBadge(d, active) {
		if (active)
			return E('small', { 'style': 'opacity:.85' }, d == null ? '-' : d === 0 ? _('timeout') : d + ' ms');
		if (d == null)
			return E('small', { 'style': 'color:#888' }, '-');
		if (d === 0)
			return E('small', { 'style': 'color:#c33' }, _('timeout'));
		return E('small', { 'style': 'color:' + (d < 300 ? '#2a2' : d < 800 ? '#d80' : '#c33') }, d + ' ms');
	},

	groupNames() {
		const all = this.proxies;
		const order = (all.GLOBAL && all.GLOBAL.all) || Object.keys(all);
		const names = order.filter((n) => all[n] && all[n].all && !all[n].hidden);
		if (all.GLOBAL)
			names.push('GLOBAL');
		return names;
	},

	renderGroup(name) {
		const g = this.proxies[name];
		const selectable = g.type === 'Selector' || g.fixed !== undefined;
		const nodes = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.4em' });
		(g.all || []).forEach((n) => {
			const b = E('button', {
				'class': 'cbi-button' + (n === g.now ? ' cbi-button-positive' : ''),
				'style': 'display:flex;flex-direction:column;align-items:flex-start;min-width:10em;text-align:left',
				'disabled': selectable ? null : ''
			}, [E('span', {}, n), this.delayBadge(this.delayOf(n), n === g.now)]);
			if (selectable)
				b.addEventListener('click', ui.createHandlerFn(this, () =>
					cc.api('PUT', '/proxies/' + encodeURIComponent(name), { name: n }).then(() => this.reload())
						.catch((e) => ui.addNotification(null, E('p', e.message), 'danger'))));
			nodes.appendChild(b);
		});

		const test = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Test latency'));
		test.addEventListener('click', ui.createHandlerFn(this, () => {
			const q = '?url=%s&timeout=5000'.format(encodeURIComponent(g.testUrl || TEST_URL));
			return cc.api('GET', '/group/' + encodeURIComponent(name) + '/delay' + q)
				.catch(() => null).then(() => this.reload());
		}));

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'display:flex;justify-content:space-between;align-items:center' }, [
				E('span', {}, [name, ' ', E('small', { 'style': 'font-weight:normal;color:#888' }, '%s · %s'.format(g.type, g.now || '-'))]),
				test
			]),
			nodes
		]);
	},

	reload() {
		return cc.api('GET', '/proxies').then((data) => {
			this.proxies = data.proxies || {};
			const root = this.root;
			while (root.firstChild)
				root.removeChild(root.firstChild);
			this.groupNames().forEach((n) => root.appendChild(this.renderGroup(n)));
		});
	},

	render(data) {
		const head = cc.heading(_('Proxy groups'));
		if (data.error)
			return E('div', {}, [head, E('div', { 'class': 'alert-message warning' },
				cc.httpsBlocked()
					? _('LuCI is open over HTTPS but the core controller is plain HTTP, so the browser blocks it. Open LuCI over HTTP.')
					: _('Cannot reach the core controller (%s). Is Clash Caesar running?').format(data.error))]);
		this.proxies = data.proxies || {};
		this.root = E('div', {}, this.groupNames().map((n) => this.renderGroup(n)));
		return E('div', {}, [head, this.root]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
