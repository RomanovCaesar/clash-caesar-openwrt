'use strict';
'require view';
'require poll';
'require ui';
'require uci';
'require tools.clash_caesar as cc';

const MODES = [['rule', _('Rule')], ['global', _('Global')], ['direct', _('Direct')]];
const PROBE_PREFIX = '__caesar_probe_';

return view.extend({
	load() {
		return Promise.all([cc.status().catch((e) => ({ error: e.message })), uci.load('clash-caesar')]);
	},

	row(label, value) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, label),
			E('td', { 'class': 'td left' }, value)
		]);
	},

	statusRows(st) {
		if (st.error)
			return [this.row(_('Error'), st.error)];
		const pid = uci.get('clash-caesar', 'main', 'profile');
		const p = pid ? uci.get('clash-caesar', pid) : null;
		// Same resolution as template_file in caesar.sh: off, own choice, default, built-in.
		const isTpl = (v) => ['none', 'builtin', 'cn', 'ru', 'ir'].indexOf(v) > -1 || uci.get('clash-caesar', v) != null;
		const own = p && p.template, def = uci.get('clash-caesar', 'main', 'template') || 'builtin';
		const tpl = uci.get('clash-caesar', 'main', 'template_enabled') !== '1' ? 'none'
			: own && isTpl(own) ? own : isTpl(def) ? def : 'builtin';
		const info = p && st.profiles ? st.profiles[pid] : null;
		return [
			this.row(_('Status'), st.running
				? E('span', { 'class': 'cc-status-badge is-up' }, [
					E('span', { 'class': 'cc-status-dot' }),
					_('Running (PID %d)').format(st.pid)
				])
				: E('span', { 'class': 'cc-status-badge is-down' }, [
					E('span', { 'class': 'cc-status-dot' }),
					st.enabled ? _('Not running, see the log') : _('Stopped')
				])),
			this.row(_('Concord core'), st.core_exists
				? (st.core_version || _('installed (unknown version)')) + ' · ' + st.core_path
				: E('span', {}, [_('Not installed. '), E('a', { 'href': L.url('admin/services/clash-caesar/settings') }, _('Install it on the Settings page'))])),
			this.row(_('Memory'), st.running ? cc.bytes(st.rss_kb * 1024) : '-'),
			this.row(_('Profile'), p
				? '%s · %s%s'.format(p.name || pid, tpl === 'none' ? _('no template') : _('template %s').format(cc.templateLabel(tpl)),
					info && info.userinfo ? ' · ' + cc.userinfo(info.userinfo) : '')
				: E('a', { 'href': L.url('admin/services/clash-caesar/profiles') }, _('Add a subscription'))),
			this.row(_('Transparent proxy'), st.running
				? '%s · %s: %s · dnsmasq: %s%s'.format(
					{ tun: 'TUN', mixed: _('Mixed (TCP TPROXY, UDP TUN)') }[st.method] || 'TPROXY',
					_('Firewall'), st.firewall ? _('on') : _('off'), st.dnsmasq ? _('on') : _('off'),
					st.method === 'tun' || st.method === 'mixed' ? ' · %s: %s'.format(_('TUN device'), st.tun ? _('on') : _('off')) : '')
				: '-'),
			this.row(_('Plugin'), 'Clash Caesar %s · %s'.format(st.version, st.arch))
		];
	},

	action(name) {
		this.busy = true;
		this.updateButtons();
		return cc.notify(cc.exec(['service', name]), _('Done')).finally(() => {
			this.busy = false;
			window.setTimeout(() => this.refresh(), 1500);
		});
	},

	// Start only when stopped, stop only when there is something to stop.
	updateButtons() {
		const st = this.st || {}, b = this.buttons;
		if (!b)
			return;
		b.start.disabled = this.busy || !!st.running || !st.core_exists;
		b.restart.disabled = this.busy || !st.running;
		b.stop.disabled = this.busy || (!st.running && !st.enabled);
	},

	refresh() {
		return cc.status().then((st) => {
			this.st = st;
			const tbody = this.table;
			while (tbody.firstChild)
				tbody.removeChild(tbody.firstChild);
			this.statusRows(st).forEach((r) => tbody.appendChild(r));
			this.updateButtons();
		}).catch(() => {});
	},

	setMode(mode) {
		return cc.api('PATCH', '/configs', { mode: mode })
			.then(() => cc.exec(['set_mode', mode]))
			.then(() => this.markMode(mode))
			.catch((e) => ui.addNotification(null, E('p', e.message), 'danger'));
	},

	markMode(mode) {
		this.modeButtons.forEach((b) => {
			b.classList.toggle('is-active', b.dataset.mode === mode);
		});
	},

	traffic() {
		if (!this.st || !this.st.running) {
			if (this.metrics) {
				this.metrics.up.textContent = '-';
				this.metrics.down.textContent = '-';
				this.metrics.total.textContent = '-';
				this.metrics.conns.textContent = '-';
			}
			this.trafficNote.style.display = 'none';
			return Promise.resolve();
		}
		return cc.api('GET', '/connections').then((c) => {
			const now = Date.now(), last = this.last;
			let up = 0, down = 0;
			if (last && now > last.t) {
				up = Math.max(0, (c.uploadTotal - last.up) * 1000 / (now - last.t));
				down = Math.max(0, (c.downloadTotal - last.down) * 1000 / (now - last.t));
			}
			this.last = { t: now, up: c.uploadTotal, down: c.downloadTotal };
			const conns = (c.connections || []).filter((item) => {
				const inb = item && item.metadata && item.metadata.inboundName;
				return String(inb || '').indexOf(PROBE_PREFIX) !== 0;
			});
			this.metrics.up.textContent = '↑ ' + cc.bytes(up) + '/s';
			this.metrics.down.textContent = '↓ ' + cc.bytes(down) + '/s';
			this.metrics.total.textContent = '↑ ' + cc.bytes(c.uploadTotal) + ' · ↓ ' + cc.bytes(c.downloadTotal);
			this.metrics.conns.textContent = String(conns.length);
			this.trafficNote.style.display = 'none';
		}).catch((e) => {
			this.trafficNote.textContent = cc.httpsBlocked()
				? _('The controller is plain HTTP; open LuCI over HTTP to see live data.')
				: _('Controller unreachable: %s').format(e.message);
			this.trafficNote.style.display = '';
		});
	},

	render(data) {
		const st = data[0];
		this.st = st;
		this.table = E('tbody', {}, this.statusRows(st));
		this.checkOut = E('pre', { 'class': 'cc-check-pre', 'style': 'display:none' });

		this.metrics = {
			up: E('div', { 'class': 'cc-metric-val' }, '-'),
			down: E('div', { 'class': 'cc-metric-val' }, '-'),
			total: E('div', { 'class': 'cc-metric-val' }, '-'),
			conns: E('div', { 'class': 'cc-metric-val' }, '-')
		};
		this.trafficNote = E('div', { 'style': 'display:none;margin-top:10px;font-size:13px;color:var(--cc-fg-muted)' });

		const metricBox = (label, valEl) => E('div', { 'class': 'cc-metric-box' }, [
			E('div', { 'class': 'cc-metric-label' }, label),
			valEl
		]);

		const btn = (label, cls, fn) => {
			const b = E('button', { 'class': 'cbi-button ' + cls }, label);
			b.addEventListener('click', ui.createHandlerFn(this, () => fn(b)));
			return b;
		};

		const mode = uci.get('clash-caesar', 'main', 'mode') || 'rule';
		this.modeButtons = MODES.map(([m, label]) => {
			const b = E('button', { 'type': 'button', 'class': 'cc-segmented-btn', 'data-mode': m }, label);
			b.addEventListener('click', ui.createHandlerFn(this, () => this.setMode(m)));
			return b;
		});
		this.markMode(mode);

		this.buttons = {
			start: btn(_('Start'), 'cbi-button-action', () => this.action('start')),
			restart: btn(_('Restart'), 'cbi-button-positive', () => this.action('restart')),
			stop: btn(_('Stop'), 'cbi-button-negative', () => this.action('stop'))
		};
		this.updateButtons();

		poll.add(() => this.refresh(), 5);
		poll.add(() => this.traffic(), 2);

		return E('div', {}, [
			cc.heading('Clash Caesar'),
			E('div', { 'class': 'cbi-section' }, [
				E('table', { 'class': 'table' }, this.table),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;margin-top:14px' }, [
					this.buttons.start, this.buttons.restart, this.buttons.stop,
					btn(_('Check profile'), 'cbi-button', () => cc.exec(['check']).then((out) => {
						let text = out;
						try {
							const r = JSON.parse(out);
							text = r.error ? r.error : (r.warnings || []).map((w) => '[%s] %s: %s'.format(w.level, w.path, w.message)).join('\n') || _('No warnings');
						} catch (e) {}
						this.checkOut.textContent = text;
						this.checkOut.style.display = '';
					}, (e) => {
						this.checkOut.textContent = e.message;
						this.checkOut.style.display = '';
					}))
				]),
				this.checkOut
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Mode')),
				E('div', { 'class': 'cc-segmented' }, this.modeButtons),
				E('h3', { 'style': 'margin-top:18px' }, _('Traffic')),
				E('div', { 'class': 'cc-traffic-grid' }, [
					metricBox(_('Upload speed'), this.metrics.up),
					metricBox(_('Download speed'), this.metrics.down),
					metricBox(_('Total traffic'), this.metrics.total),
					metricBox(_('Connections'), this.metrics.conns)
				]),
				this.trafficNote
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
