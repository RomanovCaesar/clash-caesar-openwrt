'use strict';
'require view';
'require poll';
'require ui';
'require tools.clash_caesar as cc';

// Live & closed connections viewer, modeled on the Clash Caesar desktop app.
// Kept free of regex literals and template strings for OpenWrt SDK jsmin.

const PROBE_PREFIX = '__caesar_probe_';
const MAX_CLOSED = 200;

function formatAge(iso) {
	if (!iso)
		return '-';
	const t = Date.parse(iso);
	if (!t || isNaN(t))
		return '-';
	const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
	if (s < 60)
		return s + 's';
	if (s < 3600)
		return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
	return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
}

function connHost(c) {
	const m = (c && c.metadata) || {};
	const h = m.host || m.sniffHost || m.destinationIP || '-';
	return m.destinationPort ? h + ':' + m.destinationPort : h;
}

function connRule(c) {
	const r = c.rule || '';
	const p = c.rulePayload || '';
	if (r && p)
		return r + ' (' + p + ')';
	return r || p || '-';
}

function connChains(c) {
	const arr = Array.isArray(c.chains) ? c.chains.slice().reverse() : [];
	return arr.length ? arr.join(' → ') : '-';
}

return view.extend({
	load() {
		return cc.api('GET', '/connections').catch((e) => ({ error: e.message }));
	},

	isProbe(c) {
		const inb = c && c.metadata && c.metadata.inboundName;
		return String(inb || '').indexOf(PROBE_PREFIX) === 0;
	},

	ingest(data) {
		const now = Date.now();
		const dt = this.lastTs ? Math.max(200, now - this.lastTs) : 0;
		const prevMap = this.activeMap || {};
		const nextMap = {};
		const active = [];

		const list = (data && Array.isArray(data.connections)) ? data.connections : [];
		list.forEach((raw) => {
			if (!raw || !raw.id || this.isProbe(raw))
				return;
			const id = String(raw.id);
			const prev = prevMap[id];
			let upSpeed = 0, downSpeed = 0;
			if (prev && dt > 0) {
				upSpeed = Math.max(0, ((raw.upload || 0) - (prev.upload || 0)) * 1000 / dt);
				downSpeed = Math.max(0, ((raw.download || 0) - (prev.download || 0)) * 1000 / dt);
			}
			const item = Object.assign({}, raw, {
				_upSpeed: upSpeed,
				_downSpeed: downSpeed,
				_host: connHost(raw),
				_rule: connRule(raw),
				_chains: connChains(raw)
			});
			nextMap[id] = item;
			active.push(item);
		});

		Object.keys(prevMap).forEach((id) => {
			if (!nextMap[id]) {
				const closed = Object.assign({}, prevMap[id], {
					_upSpeed: 0,
					_downSpeed: 0,
					_closedAt: now
				});
				this.closedList.unshift(closed);
			}
		});
		if (this.closedList.length > MAX_CLOSED)
			this.closedList.length = MAX_CLOSED;

		let totalUpSpeed = 0, totalDownSpeed = 0;
		if (dt > 0 && this.lastTotals) {
			totalUpSpeed = Math.max(0, ((data.uploadTotal || 0) - this.lastTotals.up) * 1000 / dt);
			totalDownSpeed = Math.max(0, ((data.downloadTotal || 0) - this.lastTotals.down) * 1000 / dt);
		}
		this.lastTotals = { up: data.uploadTotal || 0, down: data.downloadTotal || 0 };
		this.lastTs = now;
		this.activeMap = nextMap;
		this.activeList = active;
		this.summary = {
			count: active.length,
			upSpeed: totalUpSpeed,
			downSpeed: totalDownSpeed,
			upTotal: data.uploadTotal || 0,
			downTotal: data.downloadTotal || 0
		};
	},

	showDetail(c) {
		const m = (c && c.metadata) || {};
		const rows = [
			[_('Host'), c._host],
			[_('Sniff host'), m.sniffHost || '-'],
			[_('Network'), ((m.network || '') + (m.type ? ' · ' + m.type : '')).toUpperCase() || '-'],
			[_('Source'), (m.sourceIP || '-') + (m.sourcePort ? ':' + m.sourcePort : '')],
			[_('Destination'), (m.destinationIP || '-') + (m.destinationPort ? ':' + m.destinationPort : '')],
			[_('Remote destination'), m.remoteDestination || '-'],
			[_('Inbound'), (m.inboundName || '-') + (m.inboundPort ? ' (:' + m.inboundPort + ')' : '')],
			[_('DNS mode'), m.dnsMode || '-'],
			[_('Rule'), c._rule],
			[_('Proxy chain'), c._chains],
			[_('Upload'), cc.bytes(c.upload || 0)],
			[_('Download'), cc.bytes(c.download || 0)],
			[_('Started'), c.start ? new Date(c.start).toLocaleString() : '-']
		];
		const tbl = E('table', { 'class': 'table' }, [
			E('tbody', {}, rows.map((r) => E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'style': 'width:34%;color:var(--cc-fg-muted)' }, r[0]),
				E('td', { 'class': 'td left', 'style': 'word-break:break-all;font-family:var(--cc-mono);font-size:12px' }, r[1])
			])))
		]);
		const actions = [E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Close'))];
		if (this.tab === 'active') {
			actions.unshift(E('button', {
				'class': 'cbi-button cbi-button-negative',
				'click': () => {
					ui.hideModal();
					this.closeOne(c.id);
				}
			}, _('Disconnect')), ' ');
		}
		ui.showModal(_('Connection details'), [tbl, E('div', { 'class': 'right' }, actions)]);
	},

	closeOne(id) {
		return cc.api('DELETE', '/connections/' + encodeURIComponent(id))
			.then(() => this.refresh())
			.catch((e) => ui.addNotification(null, E('p', e.message), 'danger'));
	},

	closeAll() {
		return cc.api('DELETE', '/connections')
			.then(() => {
				ui.addNotification(null, E('p', _('All connections closed')), 'info');
				return this.refresh();
			})
			.catch((e) => ui.addNotification(null, E('p', e.message), 'danger'));
	},

	filteredItems() {
		const src = this.tab === 'active' ? this.activeList : this.closedList;
		const q = String(this.filter || '').trim().toLowerCase();
		const filtered = !q ? src.slice() : src.filter((c) => {
			const m = c.metadata || {};
			const hay = [c._host, m.sourceIP, m.destinationIP, c._rule, c._chains, m.network, m.type].join(' ').toLowerCase();
			return hay.indexOf(q) > -1;
		});
		const sort = this.sortBy;
		filtered.sort((a, b) => {
			if (sort === 'speed')
				return ((b._upSpeed + b._downSpeed) - (a._upSpeed + a._downSpeed)) || ((b.download + b.upload) - (a.download + a.upload));
			if (sort === 'traffic')
				return ((b.download || 0) + (b.upload || 0)) - ((a.download || 0) + (a.upload || 0));
			if (sort === 'host')
				return String(a._host).localeCompare(String(b._host));
			return Date.parse(b.start || 0) - Date.parse(a.start || 0);
		});
		return filtered;
	},

	renderList() {
		const s = this.summary || {};
		this.mActive.textContent = String(s.count || 0);
		this.mSpeed.textContent = '↑ ' + cc.bytes(s.upSpeed || 0) + '/s · ↓ ' + cc.bytes(s.downSpeed || 0) + '/s';
		this.mTotal.textContent = '↑ ' + cc.bytes(s.upTotal || 0) + ' · ↓ ' + cc.bytes(s.downTotal || 0);
		this.activeTabBtn.textContent = _('Active') + ' (' + this.activeList.length + ')';
		this.closedTabBtn.textContent = _('Closed') + ' (' + this.closedList.length + ')';

		const items = this.filteredItems();
		const frag = document.createDocumentFragment();
		if (items.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' }, _('No connections')));
			this.listEl.replaceChildren(frag);
			return;
		}
		items.slice(0, 250).forEach((c) => {
			const m = c.metadata || {};
			const proto = ((m.network || '') + (m.type ? ' · ' + m.type : '')).toUpperCase();
			const speedStr = (c._upSpeed > 0 || c._downSpeed > 0)
				? ('↑ ' + cc.bytes(c._upSpeed) + '/s  ↓ ' + cc.bytes(c._downSpeed) + '/s')
				: '';
			const closeBtn = this.tab === 'active' ? E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-negative cc-btn-xs',
				'title': _('Disconnect')
			}, '×') : null;
			if (closeBtn) {
				closeBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					this.closeOne(c.id);
				});
			}
			const row = E('div', { 'class': 'cc-list-row' }, [
				E('div', { 'class': 'cc-list-main' }, [
					E('div', { 'class': 'cc-list-title' }, [
						E('span', { 'class': 'cc-mono-host', 'title': c._host }, c._host),
						E('span', { 'class': 'cc-chip' }, proto || 'TCP'),
						m.sourceIP ? E('span', { 'class': 'cc-chip cc-chip-subtle' }, m.sourceIP) : null
					].filter(Boolean)),
					E('div', { 'class': 'cc-list-sub' }, [
						E('span', { 'class': 'cc-chip cc-chip-primary' }, c._chains),
						E('span', { 'class': 'cc-sub-text', 'title': c._rule }, c._rule),
						E('span', { 'class': 'cc-sub-text' }, formatAge(c.start))
					])
				]),
				E('div', { 'class': 'cc-list-side' }, [
					E('div', { 'class': 'cc-conn-stat' }, [
						speedStr ? E('div', { 'class': 'cc-conn-speed' }, speedStr) : null,
						E('div', { 'class': 'cc-conn-bytes' }, '↑ ' + cc.bytes(c.upload || 0) + ' · ↓ ' + cc.bytes(c.download || 0))
					].filter(Boolean)),
					closeBtn
				].filter(Boolean))
			]);
			row.addEventListener('click', () => this.showDetail(c));
			frag.appendChild(row);
		});
		this.listEl.replaceChildren(frag);
	},

	refresh() {
		if (this.paused)
			return Promise.resolve();
		return cc.api('GET', '/connections').then((d) => {
			if (d) {
				this.ingest(d);
				this.renderList();
			}
		}).catch(() => {});
	},

	render(data) {
		const head = cc.heading(_('Connections'));
		if (data && data.error) {
			return E('div', {}, [
				head,
				E('div', { 'class': 'alert-message warning' },
					cc.httpsBlocked()
						? _('LuCI is open over HTTPS but the core controller is plain HTTP, so the browser blocks it. Open LuCI over HTTP.')
						: _('Cannot reach the core controller (%s). Is Clash Caesar running?').format(data.error))
			]);
		}

		this.tab = 'active';
		this.filter = '';
		this.sortBy = 'time';
		this.paused = false;
		this.activeMap = {};
		this.activeList = [];
		this.closedList = [];
		this.ingest(data || {});

		this.mActive = E('div', { 'class': 'cc-metric-val' }, '0');
		this.mSpeed = E('div', { 'class': 'cc-metric-val' }, '-');
		this.mTotal = E('div', { 'class': 'cc-metric-val' }, '-');

		this.activeTabBtn = E('button', { 'type': 'button', 'class': 'cc-segmented-btn is-active' }, _('Active'));
		this.closedTabBtn = E('button', { 'type': 'button', 'class': 'cc-segmented-btn' }, _('Closed'));
		const setTab = (t) => {
			this.tab = t;
			this.activeTabBtn.classList.toggle('is-active', t === 'active');
			this.closedTabBtn.classList.toggle('is-active', t === 'closed');
			this.renderList();
		};
		this.activeTabBtn.addEventListener('click', () => setTab('active'));
		this.closedTabBtn.addEventListener('click', () => setTab('closed'));

		const filterInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'flex:1;min-width:180px',
			'placeholder': _('Filter by host, IP, rule or proxy…')
		});
		filterInput.addEventListener('input', () => {
			this.filter = filterInput.value;
			this.renderList();
		});

		const sortSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'time' }, _('Newest')),
			E('option', { 'value': 'speed' }, _('Speed')),
			E('option', { 'value': 'traffic' }, _('Traffic')),
			E('option', { 'value': 'host' }, _('Host'))
		]);
		sortSel.addEventListener('change', () => {
			this.sortBy = sortSel.value;
			this.renderList();
		});

		const pauseBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Pause'));
		pauseBtn.addEventListener('click', () => {
			this.paused = !this.paused;
			pauseBtn.textContent = this.paused ? _('Resume') : _('Pause');
			pauseBtn.classList.toggle('cbi-button-positive', this.paused);
		});

		const closeAllBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-negative' }, _('Close all'));
		closeAllBtn.addEventListener('click', () => this.closeAll());

		this.listEl = E('div', { 'class': 'cc-list-box' });
		this.renderList();

		poll.add(() => this.refresh(), 2);

		return E('div', {}, [
			head,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-traffic-grid', 'style': 'margin-top:0' }, [
					E('div', { 'class': 'cc-metric-box' }, [E('div', { 'class': 'cc-metric-label' }, _('Active connections')), this.mActive]),
					E('div', { 'class': 'cc-metric-box' }, [E('div', { 'class': 'cc-metric-label' }, _('Current speed')), this.mSpeed]),
					E('div', { 'class': 'cc-metric-box' }, [E('div', { 'class': 'cc-metric-label' }, _('Total traffic')), this.mTotal])
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-bar-row' }, [
					E('div', { 'class': 'cc-segmented' }, [this.activeTabBtn, this.closedTabBtn]),
					filterInput,
					sortSel,
					pauseBtn,
					closeAllBtn
				]),
				this.listEl
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
