'use strict';
'require view';
'require poll';
'require ui';
'require tools.clash_caesar as cc';

// Upgraded Log viewer: Core live WebSocket stream + OpenWrt system log (logread),
// level filter, keyword search, pause/resume, clear and copy.
// Kept free of regex literals and template strings for OpenWrt SDK jsmin.

const MAX_LOGS = 600;

function pad2(n) {
	return n < 10 ? '0' + n : '' + n;
}

function nowTime() {
	const d = new Date();
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function normLevel(lv) {
	const s = String(lv || '').toLowerCase();
	if (s === 'error' || s === 'err' || s === 'fatal' || s === 'panic')
		return 'error';
	if (s === 'warning' || s === 'warn')
		return 'warning';
	if (s === 'debug' || s === 'trace')
		return 'debug';
	return 'info';
}

function parseSysLine(line) {
	const low = line.toLowerCase();
	let level = 'info';
	if (low.indexOf('err') > -1 || low.indexOf('error') > -1 || low.indexOf('fail') > -1 || low.indexOf('fatal') > -1)
		level = 'error';
	else if (low.indexOf('warn') > -1)
		level = 'warning';
	else if (low.indexOf('debug') > -1)
		level = 'debug';

	let time = '';
	let msg = line;
	// OpenWrt logread lines start with e.g. "Sun Dec 20 14:22:01 2026 ..."
	const parts = line.split(' ');
	if (parts.length >= 6 && parts[3] && parts[3].indexOf(':') > -1) {
		time = parts[3];
		msg = parts.slice(5).join(' ');
	}
	return { time: time, level: level, payload: msg, raw: line };
}

function copyText(text) {
	if (navigator.clipboard && navigator.clipboard.writeText)
		return navigator.clipboard.writeText(text);
	return new Promise((resolve, reject) => {
		try {
			const ta = E('textarea', { 'style': 'position:fixed;left:-9999px;top:-9999px' }, text);
			document.body.appendChild(ta);
			ta.select();
			document.execCommand('copy');
			document.body.removeChild(ta);
			resolve();
		}
		catch (e) {
			reject(e);
		}
	});
}

return view.extend({
	load() {
		return Promise.all([
			cc.controller().catch(() => null),
			cc.exec(['log', '300']).catch(() => '')
		]);
	},

	setStatus(text, state) {
		if (!this.statusEl)
			return;
		this.statusEl.className = 'cc-status-badge ' + (state === 'up' ? 'is-up' : (state === 'down' ? 'is-down' : 'is-neutral'));
		this.statusEl.replaceChildren(E('span', { 'class': 'cc-status-dot' }), text);
	},

	closeSocket() {
		if (this.reconnectTimer) {
			window.clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		if (this.ws) {
			try {
				this.ws.onopen = null;
				this.ws.onmessage = null;
				this.ws.onerror = null;
				this.ws.onclose = null;
				this.ws.close();
			}
			catch (e) {}
			this.ws = null;
		}
	},

	connectSocket() {
		this.closeSocket();
		if (this.source !== 'live')
			return;
		if (cc.httpsBlocked()) {
			this.setStatus(_('Blocked by HTTPS'), 'down');
			return;
		}
		if (!this.ctrl || !this.ctrl.base) {
			this.setStatus(_('Disconnected'), 'down');
			return;
		}

		const wsLevel = this.level === 'debug' ? 'debug' : 'info';
		const wsBase = this.ctrl.base.replace('http://', 'ws://').replace('https://', 'wss://');
		const url = wsBase + '/logs?level=' + encodeURIComponent(wsLevel) +
			(this.ctrl.secret ? '&token=' + encodeURIComponent(this.ctrl.secret) : '');

		this.setStatus(_('Connecting…'), 'neutral');
		let ws;
		try {
			ws = new WebSocket(url);
		}
		catch (e) {
			this.setStatus(_('Disconnected'), 'down');
			return;
		}
		this.ws = ws;
		this.wsLevel = wsLevel;

		ws.onopen = () => {
			this.setStatus(_('Connected'), 'up');
		};
		ws.onmessage = (ev) => {
			if (this.paused)
				return;
			let entry = null;
			try {
				const d = JSON.parse(ev.data);
				if (d && typeof d === 'object') {
					entry = {
						time: nowTime(),
						level: normLevel(d.type),
						payload: String(d.payload || ''),
						raw: '[' + normLevel(d.type).toUpperCase() + '] ' + String(d.payload || '')
					};
				}
			}
			catch (e) {
				entry = { time: nowTime(), level: 'info', payload: String(ev.data || ''), raw: String(ev.data || '') };
			}
			if (entry) {
				this.liveLogs.push(entry);
				if (this.liveLogs.length > MAX_LOGS)
					this.liveLogs.splice(0, this.liveLogs.length - MAX_LOGS);
				this.renderLogs(true);
			}
		};
		ws.onerror = () => {
			this.setStatus(_('Disconnected'), 'down');
		};
		ws.onclose = () => {
			if (this.ws === ws)
				this.ws = null;
			if (this.source === 'live') {
				this.setStatus(_('Disconnected'), 'down');
				this.reconnectTimer = window.setTimeout(() => this.connectSocket(), 3500);
			}
		};
	},

	filteredEntries() {
		const list = this.source === 'live' ? this.liveLogs : this.sysLogs;
		const lv = this.level;
		const q = String(this.filter || '').trim().toLowerCase();
		return list.filter((it) => {
			if (lv !== 'all' && it.level !== lv)
				return false;
			if (q && (it.payload.toLowerCase().indexOf(q) === -1 && it.time.toLowerCase().indexOf(q) === -1))
				return false;
			return true;
		});
	},

	renderLogs(autoScroll) {
		const box = this.logBox;
		const wasNearEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
		const items = this.filteredEntries();

		const frag = document.createDocumentFragment();
		if (items.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' },
				this.source === 'live' ? _('Waiting for core log entries…') : _('No log entries yet.')));
			box.replaceChildren(frag);
			return;
		}
		items.forEach((it) => {
			frag.appendChild(E('div', { 'class': 'cc-log-row' }, [
				it.time ? E('span', { 'class': 'cc-log-time' }, it.time) : null,
				E('span', { 'class': 'cc-log-badge is-' + it.level }, it.level.toUpperCase()),
				E('span', { 'class': 'cc-log-msg' }, it.payload)
			].filter(Boolean)));
		});
		box.replaceChildren(frag);
		if (autoScroll && !this.paused && wasNearEnd)
			box.scrollTop = box.scrollHeight;
	},

	setSysText(text) {
		const lines = String(text || '').split('\n').filter((l) => l.trim().length > 0);
		this.sysLogs = lines.map(parseSysLine);
	},

	render(data) {
		const head = cc.heading(_('Log'));
		this.ctrl = data[0] || null;
		this.source = cc.httpsBlocked() ? 'system' : 'live';
		this.level = 'all';
		this.filter = '';
		this.paused = false;
		this.liveLogs = [];
		this.sysLogs = [];
		this.setSysText(data[1] || '');

		this.statusEl = E('span', { 'class': 'cc-status-badge is-neutral' }, '');

		const liveBtn = E('button', {
			'type': 'button',
			'class': 'cc-segmented-btn' + (this.source === 'live' ? ' is-active' : '')
		}, _('Core live'));
		const sysBtn = E('button', {
			'type': 'button',
			'class': 'cc-segmented-btn' + (this.source === 'system' ? ' is-active' : '')
		}, _('System log'));

		const httpsWarn = E('div', {
			'class': 'alert-message warning',
			'style': 'margin-bottom:12px;display:' + (cc.httpsBlocked() && this.source === 'live' ? 'block' : 'none')
		}, _('LuCI is open over HTTPS so browser WebSocket to the plain HTTP core controller is blocked. Use System log or open LuCI over HTTP.'));

		const switchSource = (src) => {
			this.source = src;
			liveBtn.classList.toggle('is-active', src === 'live');
			sysBtn.classList.toggle('is-active', src === 'system');
			httpsWarn.style.display = (cc.httpsBlocked() && src === 'live') ? 'block' : 'none';
			if (src === 'live') {
				this.connectSocket();
			}
			else {
				this.closeSocket();
				this.setStatus(_('System log'), 'neutral');
				cc.exec(['log', '300']).then((t) => {
					this.setSysText(t);
					this.renderLogs(true);
				}).catch(() => {});
			}
			this.renderLogs(false);
			window.setTimeout(() => { this.logBox.scrollTop = this.logBox.scrollHeight; }, 0);
		};
		liveBtn.addEventListener('click', () => switchSource('live'));
		sysBtn.addEventListener('click', () => switchSource('system'));

		const levelSel = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': 'all' }, _('All levels')),
			E('option', { 'value': 'error' }, 'Error'),
			E('option', { 'value': 'warning' }, 'Warning'),
			E('option', { 'value': 'info' }, 'Info'),
			E('option', { 'value': 'debug' }, 'Debug')
		]);
		levelSel.addEventListener('change', () => {
			this.level = levelSel.value;
			if (this.source === 'live') {
				const wantWsLevel = this.level === 'debug' ? 'debug' : 'info';
				if (this.wsLevel !== wantWsLevel)
					this.connectSocket();
			}
			this.renderLogs(false);
		});

		const filterInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'flex:1;min-width:160px',
			'placeholder': _('Filter log entries…')
		});
		filterInput.addEventListener('input', () => {
			this.filter = filterInput.value;
			this.renderLogs(false);
		});

		const pauseBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Pause'));
		pauseBtn.addEventListener('click', () => {
			this.paused = !this.paused;
			pauseBtn.textContent = this.paused ? _('Resume') : _('Pause');
			pauseBtn.classList.toggle('cbi-button-positive', this.paused);
		});

		const clearBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Clear'));
		clearBtn.addEventListener('click', () => {
			if (this.source === 'live')
				this.liveLogs = [];
			else
				this.sysLogs = [];
			this.renderLogs(false);
		});

		const copyBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Copy'));
		copyBtn.addEventListener('click', () => {
			const text = this.filteredEntries().map((it) => (it.time ? it.time + ' ' : '') + '[' + it.level.toUpperCase() + '] ' + it.payload).join('\n');
			copyText(text).then(
				() => ui.addNotification(null, E('p', _('Copied to clipboard')), 'info'),
				() => ui.addNotification(null, E('p', _('Copy failed')), 'danger')
			);
		});

		this.logBox = E('div', { 'class': 'cc-log-list' });
		this.renderLogs(false);

		if (this.source === 'live')
			this.connectSocket();
		else
			this.setStatus(_('System log'), 'neutral');

		poll.add(() => {
			if (this.source !== 'system' || this.paused)
				return Promise.resolve();
			return cc.exec(['log', '300']).then((t) => {
				this.setSysText(t);
				this.renderLogs(true);
			}).catch(() => {});
		}, 5);

		window.addEventListener('beforeunload', () => this.closeSocket());
		window.setTimeout(() => { this.logBox.scrollTop = this.logBox.scrollHeight; }, 0);

		return E('div', {}, [
			head,
			httpsWarn,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-bar-row' }, [
					E('div', { 'class': 'cc-segmented' }, [liveBtn, sysBtn]),
					this.statusEl,
					levelSel,
					filterInput,
					pauseBtn,
					clearBtn,
					copyBtn
				]),
				this.logBox
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
