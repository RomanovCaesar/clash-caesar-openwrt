'use strict';
'require view';
'require poll';
'require ui';
'require uci';
'require tools.clash_caesar as cc';
'require tools.clash_caesar_geo as geo';
'require tools.clash_caesar_globe as globe';

// Proxy Groups & Node Map view, modeled on the Clash Caesar desktop app.
// Avoids regex literals and template strings for the OpenWrt SDK's jsmin.

const TEST_URL = 'https://www.gstatic.com/generate_204';
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAP_MIN_WIDTH = 780;
const MIN_LIST_PX = 275;
const MIN_MAP_PX = 320;
const DEFAULT_RATIO = 0.25;
const GLOBE_START = [105, 30];
const GLOBE_MAX_ZOOM = 8;

const KEY_PREFS = 'cc_proxy_prefs';
const KEY_GROUP_OPEN = 'cc_proxy_group_open';
const KEY_REGION_OPEN = 'cc_proxy_region_open';
const KEY_RATIO = 'cc_proxy_list_ratio';
const KEY_MAP_GROUP = 'cc_proxy_map_group';

const PROTO_FLAGS = ['tfo', 'udp', 'xudp', 'mptcp', 'smux'];

function S(tag, attrs, children) {
	const el = document.createElementNS(SVG_NS, tag);
	if (attrs) {
		Object.keys(attrs).forEach((k) => {
			if (attrs[k] != null)
				el.setAttribute(k, String(attrs[k]));
		});
	}
	if (children != null) {
		(Array.isArray(children) ? children : [children]).forEach((c) => {
			if (c == null)
				return;
			el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
		});
	}
	return el;
}

function iconSvg(paths, viewBox) {
	return S('svg', {
		'viewBox': viewBox || '0 0 24 24',
		'fill': 'none',
		'stroke': 'currentColor',
		'stroke-width': '2',
		'stroke-linecap': 'round',
		'stroke-linejoin': 'round'
	}, paths.map((d) => S('path', { 'd': d })));
}

function iconFillSvg(paths, viewBox) {
	return S('svg', { 'viewBox': viewBox || '0 0 24 24', 'fill': 'currentColor' },
		paths.map((d) => S('path', { 'd': d })));
}

const ICONS = {
	settings: () => iconSvg(['M4 6h16', 'M7 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0', 'M4 12h16', 'M13 12a2 2 0 1 0 4 0a2 2 0 1 0 -4 0', 'M4 18h16', 'M6 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0']),
	search: () => iconSvg(['M11 19a8 8 0 1 0 0 -16a8 8 0 0 0 0 16z', 'M21 21l-4.35 -4.35']),
	locate: () => iconSvg(['M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0 -8z', 'M12 2v3', 'M12 19v3', 'M2 12h3', 'M19 12h3']),
	speed: () => iconSvg(['M12 14l3.5 -3.5', 'M4.5 18.5a9 9 0 1 1 15 0']),
	spinner: () => S('svg', { 'viewBox': '0 0 24 24', 'fill': 'none', 'stroke': 'currentColor', 'stroke-width': '2.4', 'class': 'cc-spin' }, [
		S('path', { 'd': 'M12 3a9 9 0 1 0 9 9', 'stroke-linecap': 'round' })
	]),
	chevronLeft: () => iconSvg(['M15 18l-6 -6l6 -6']),
	chevronDown: () => iconSvg(['M6 9l6 6l6 -6']),
	globe: () => iconSvg(['M12 21a9 9 0 1 0 0 -18a9 9 0 0 0 0 18z', 'M3.6 9h16.8', 'M3.6 15h16.8', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18']),
	refresh: () => iconSvg(['M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4', 'M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4']),
	eye: () => iconSvg(['M2 12s3.5 -7 10 -7s10 7 10 7s-3.5 7 -10 7s-10 -7 -10 -7z', 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0 -6z']),
	eyeOff: () => iconSvg(['M17.94 17.94A10.07 10.07 0 0 1 12 19c-6.5 0 -10 -7 -10 -7a18.45 18.45 0 0 1 5.06 -5.94', 'M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1 -2.16 3.19', 'M1 1l22 22']),
	pin: () => iconFillSvg(['M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z']),
	check: () => iconSvg(['M5 12l5 5L20 7']),
	filter: () => iconSvg(['M4 5h16l-6.5 7.5V19l-3 1.5v-8L4 5z']),
	hide: () => iconSvg(['M3 3l18 18', 'M10.6 10.6a2 2 0 0 0 2.8 2.8', 'M9.9 5.1A9.8 9.8 0 0 1 12 5c6 0 9.5 7 9.5 7a16.8 16.8 0 0 1 -2.7 3.7', 'M6.2 6.2A16.6 16.6 0 0 0 2.5 12s3.5 7 9.5 7a9.8 9.8 0 0 0 4.9 -1.3']),
	map: () => iconSvg(['M3 6l6 -3l6 3l6 -3v15l-6 3l-6 -3l-6 3V6z', 'M9 3v15', 'M15 6v15']),
	sortDef: () => iconSvg(['M4 7h16', 'M4 12h11', 'M4 17h7']),
	sortName: () => iconSvg(['M4 17l4 -10l4 10', 'M5.3 14h5.4', 'M16 7h4l-4 10h4']),
	simple: () => iconSvg(['M4 9h16', 'M4 15h10']),
	detail: () => iconSvg(['M4 6h16', 'M4 12h16', 'M4 18h11']),
	direct: () => iconSvg(['M6 17l5 -5l-5 -5', 'M13 17l5 -5l-5 -5'])
};

function readStorageJSON(key, fallback) {
	try {
		const raw = window.localStorage.getItem(key);
		if (!raw)
			return fallback;
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? parsed : fallback;
	}
	catch (e) {
		return fallback;
	}
}

function writeStorage(key, val) {
	try {
		window.localStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val));
	}
	catch (e) {}
}

function clamp(v, lo, hi) {
	return Math.min(Math.max(v, lo), hi);
}

function autoCols(width) {
	if (width >= 1290)
		return 5;
	if (width >= 1030)
		return 4;
	if (width >= 770)
		return 3;
	if (width >= 380)
		return 2;
	return 1;
}

function groupIconSrc(icon) {
	const s = String(icon || '').trim();
	if (!s)
		return '';
	if (s.indexOf('<svg') === 0)
		return 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
	return s;
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('clash-caesar'),
			this.fetchAllProxies().catch((e) => ({ error: e.message })),
			cc.api('GET', '/configs').catch(() => null),
			geo.loadNodeGeo().catch(() => ({ running: false, done: 0, total: 0, nodes: {} })),
			geo.loadWorld().catch(() => null)
		]);
	},

	fetchAllProxies() {
		return cc.api('GET', '/proxies').then((data) => {
			const map = (data && data.proxies) || {};
			let needProviders = false;
			Object.keys(map).forEach((k) => {
				const g = map[k];
				if (g && Array.isArray(g.all)) {
					g.all.forEach((m) => {
						if (!map[m] && !geo.isProbeGroup(m))
							needProviders = true;
					});
				}
			});
			if (!needProviders)
				return { proxies: map };
			return cc.api('GET', '/providers/proxies').then((pdata) => {
				const provs = (pdata && pdata.providers) || {};
				Object.keys(provs).forEach((pname) => {
					const arr = (provs[pname] && provs[pname].proxies) || [];
					arr.forEach((p) => {
						if (p && p.name && !map[p.name])
							map[p.name] = Object.assign({}, p, pname !== 'default' ? { 'provider-name': pname } : {});
					});
				});
				return { proxies: map };
			}, () => ({ proxies: map }));
		});
	},

	initState(data) {
		const savedPrefs = readStorageJSON(KEY_PREFS, {});
		this.prefs = {
			showHidden: Boolean(savedPrefs.showHidden),
			hideUnavailable: Boolean(savedPrefs.hideUnavailable),
			order: savedPrefs.order || 'default',
			displayMode: savedPrefs.displayMode || 'simple',
			showMap: savedPrefs.showMap !== false,
			map3d: Boolean(savedPrefs.map3d),
			groupByCountry: savedPrefs.groupByCountry !== false
		};
		this.groupOpen = readStorageJSON(KEY_GROUP_OPEN, null);
		this.regionOpen = readStorageJSON(KEY_REGION_OPEN, {});
		const r = parseFloat(window.localStorage && window.localStorage.getItem(KEY_RATIO));
		this.listRatio = (r > 0.1 && r < 0.85) ? r : DEFAULT_RATIO;
		this.mapGroupName = (window.localStorage && window.localStorage.getItem(KEY_MAP_GROUP)) || '';

		this.proxies = (data[1] && data[1].proxies) || {};
		this.coreMode = (data[2] && data[2].mode) || uci.get('clash-caesar', 'main', 'mode') || 'rule';
		this.autoCloseConnection = uci.get('clash-caesar', 'main', 'auto_close_connection') !== '0';
		this.delayTestUrl = String(uci.get('clash-caesar', 'main', 'delay_test_url') || '').trim();
		const dt = parseInt(uci.get('clash-caesar', 'main', 'delay_test_timeout'), 10);
		this.delayTestTimeout = (dt >= 500 && dt <= 60000) ? dt : 5000;
		this.geoState = data[3] || { running: false, done: 0, total: 0, nodes: {} };
		this.world = data[4] || null;

		this.searchMap = {};
		this.testingGroups = {};
		this.testingNodes = {};
		this.groupCards = {};
		this.revealIp = false;
		this.resizing = false;
		this.pageWidth = 0;
		this.listWidth = 0;
		this.cols = 1;
		this.zoom = { k: 1, x: 0, y: 0 };
		this.countryPaths = {};
		this.globeView = null;
		this.globeShape = null;
		this.highlighted = {};
		this.currentPt = null;
	},

	savePrefs() {
		writeStorage(KEY_PREFS, this.prefs);
	},

	orderedGroups() {
		const all = this.proxies || {};
		const rawOrder = (all.GLOBAL && Array.isArray(all.GLOBAL.all)) ? all.GLOBAL.all : Object.keys(all);
		const seen = {};
		const names = [];
		const pushIfGroup = (n) => {
			if (!n || seen[n] || geo.isProbeGroup(n))
				return;
			const g = all[n];
			if (!g || !Array.isArray(g.all))
				return;
			if (g.hidden && !this.prefs.showHidden)
				return;
			seen[n] = true;
			names.push(n);
		};
		rawOrder.forEach((n) => {
			if (n !== 'GLOBAL')
				pushIfGroup(n);
		});
		Object.keys(all).forEach((n) => {
			if (n !== 'GLOBAL')
				pushIfGroup(n);
		});
		if (all.GLOBAL && (this.coreMode === 'global' || !all.GLOBAL.hidden || this.prefs.showHidden)) {
			if (this.coreMode === 'global')
				names.unshift('GLOBAL');
			else
				names.push('GLOBAL');
		}
		if (!this.groupOpen) {
			this.groupOpen = {};
			const first = names.filter((n) => n !== 'GLOBAL' && all[n].type === 'Selector')[0] || names[0];
			if (first)
				this.groupOpen[first] = true;
			writeStorage(KEY_GROUP_OPEN, this.groupOpen);
		}
		return names.map((n) => {
			const g = all[n];
			const members = (g.all || [])
				.filter((m) => !geo.isProbeGroup(m) && all[m])
				.map((m) => all[m]);
			return Object.assign({}, g, { name: n, members: members });
		});
	},

	lastDelay(proxy, depth) {
		if (!proxy || (depth || 0) > 8)
			return -1;
		const h = proxy.history;
		if (Array.isArray(h) && h.length > 0)
			return h[h.length - 1].delay;
		if (Array.isArray(proxy.all) && proxy.now && this.proxies[proxy.now])
			return this.lastDelay(this.proxies[proxy.now], (depth || 0) + 1);
		return -1;
	},

	filterAndSort(group) {
		const q = String(this.searchMap[group.name] || '').trim().toLowerCase();
		const hideDead = this.prefs.hideUnavailable;
		const filtered = group.members.filter((p) => {
			if (q && String(p.name || '').toLowerCase().indexOf(q) === -1)
				return false;
			if (hideDead && !Array.isArray(p.all)) {
				const h = p.history;
				if (Array.isArray(h) && h.length > 0 && h[h.length - 1].delay === 0)
					return false;
			}
			return true;
		});
		const order = this.prefs.order;
		if (order === 'delay') {
			return filtered.slice().sort((a, b) => {
				const da = this.lastDelay(a);
				const db = this.lastDelay(b);
				const wa = da > 0 ? da : da === -1 ? 1e8 : 2e8;
				const wb = db > 0 ? db : db === -1 ? 1e8 : 2e8;
				return wa - wb;
			});
		}
		if (order === 'name')
			return filtered.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
		return filtered;
	},

	isRegionOpen(group, region, isCurrent) {
		if (String(this.searchMap[group.name] || '').trim() !== '')
			return true;
		const gmap = this.regionOpen[group.name];
		if (gmap && typeof gmap[region] === 'boolean')
			return gmap[region];
		return Boolean(isCurrent);
	},

	setRegionOpen(groupName, region, open) {
		if (!this.regionOpen[groupName])
			this.regionOpen[groupName] = {};
		this.regionOpen[groupName][region] = open;
		writeStorage(KEY_REGION_OPEN, this.regionOpen);
	},

	setGroupOpen(groupName, open) {
		if (!this.groupOpen)
			this.groupOpen = {};
		this.groupOpen[groupName] = open;
		writeStorage(KEY_GROUP_OPEN, this.groupOpen);
	},

	selectProxy(groupName, proxyName) {
		const g = this.proxies[groupName];
		if (!g)
			return Promise.resolve();
		const selectable = g.type === 'Selector' || g.type === 'URLTest' || g.type === 'Fallback' || g.fixed !== undefined;
		if (!selectable)
			return Promise.resolve();
		return cc.api('PUT', '/proxies/' + encodeURIComponent(groupName), { name: proxyName }).then(() => {
			if (this.proxies[groupName]) {
				this.proxies[groupName].now = proxyName;
				if (g.type !== 'Selector')
					this.proxies[groupName].fixed = proxyName;
			}
			this.refreshUI();
			const closeP = this.autoCloseConnection ? cc.api('DELETE', '/connections').catch(() => null) : Promise.resolve();
			return closeP.then(() => this.reloadProxies());
		}).catch((e) => ui.addNotification(null, E('p', e.message), 'danger'));
	},

	unpinProxy(groupName) {
		return cc.api('DELETE', '/proxies/' + encodeURIComponent(groupName)).then(() => {
			if (this.proxies[groupName])
				delete this.proxies[groupName].fixed;
			this.refreshUI();
			return this.reloadProxies();
		}).catch((e) => ui.addNotification(null, E('p', e.message), 'danger'));
	},

	testSingleProxy(proxy, testUrl) {
		const key = proxy.name;
		if (this.testingNodes[key])
			return Promise.resolve();
		this.testingNodes[key] = true;
		this.refreshGroups();
		const prov = proxy['provider-name'];
		const url = encodeURIComponent(this.delayTestUrl || testUrl || TEST_URL);
		const timeout = this.delayTestTimeout || 5000;
		const path = prov
			? '/providers/proxies/' + encodeURIComponent(prov) + '/' + encodeURIComponent(proxy.name) + '/healthcheck?url=' + url + '&timeout=' + timeout
			: '/proxies/' + encodeURIComponent(proxy.name) + '/delay?url=' + url + '&timeout=' + timeout;
		return cc.api('GET', path).then((res) => {
			const d = (res && typeof res.delay === 'number') ? res.delay : 0;
			if (this.proxies[proxy.name]) {
				const h = Array.isArray(this.proxies[proxy.name].history) ? this.proxies[proxy.name].history.slice() : [];
				h.push({ time: new Date().toISOString(), delay: d });
				this.proxies[proxy.name].history = h;
			}
		}, () => {
			if (this.proxies[proxy.name]) {
				const h = Array.isArray(this.proxies[proxy.name].history) ? this.proxies[proxy.name].history.slice() : [];
				h.push({ time: new Date().toISOString(), delay: 0 });
				this.proxies[proxy.name].history = h;
			}
		}).finally(() => {
			delete this.testingNodes[key];
			this.refreshUI();
		});
	},

	testGroupDelay(group) {
		const name = group.name;
		if (this.testingGroups[name])
			return Promise.resolve();
		if (!this.groupOpen[name])
			this.setGroupOpen(name, true);
		this.testingGroups[name] = true;
		this.refreshGroups();
		const q = '?url=' + encodeURIComponent(this.delayTestUrl || group.testUrl || TEST_URL) + '&timeout=' + (this.delayTestTimeout || 5000);
		return cc.api('GET', '/group/' + encodeURIComponent(name) + '/delay' + q)
			.catch(() => null)
			.then(() => this.reloadProxies())
			.finally(() => {
				delete this.testingGroups[name];
				this.refreshUI();
			});
	},

	locateCurrent(group) {
		const now = group.now;
		if (!now)
			return;
		this.setGroupOpen(group.name, true);
		const nowProxy = this.proxies[now];
		if (nowProxy && geo.isNodeMember(nowProxy)) {
			const reg = geo.regionKeyOfNode(this.geoState.nodes, nowProxy);
			this.setRegionOpen(group.name, reg, true);
		}
		this.refreshGroups();
		window.requestAnimationFrame(() => {
			const holder = this.groupCards[group.name];
			if (!holder)
				return;
			const cards = holder.body.querySelectorAll('[data-proxy]');
			for (let i = 0; i < cards.length; i++) {
				if (cards[i].getAttribute('data-proxy') === now) {
					cards[i].scrollIntoView({ behavior: 'smooth', block: 'center' });
					break;
				}
			}
		});
	},

	revealRegion(groupName, regionKey) {
		this.setGroupOpen(groupName, true);
		this.setRegionOpen(groupName, regionKey, true);
		this.refreshGroups();
		window.requestAnimationFrame(() => {
			const holder = this.groupCards[groupName];
			if (!holder)
				return;
			const regs = holder.body.querySelectorAll('[data-region]');
			for (let i = 0; i < regs.length; i++) {
				if (regs[i].getAttribute('data-region') === regionKey) {
					regs[i].scrollIntoView({ behavior: 'smooth', block: 'start' });
					break;
				}
			}
		});
	},

	renderDelayButton(proxy, group) {
		const testing = Boolean(this.testingNodes[proxy.name] || this.testingGroups[group.name]);
		if (testing) {
			const b = E('button', { 'class': 'cc-delay-btn is-untested', 'type': 'button', 'title': proxy.type || '' }, [
				E('span', { 'style': 'display:inline-flex;width:14px;height:14px;vertical-align:middle' }, [ICONS.spinner()])
			]);
			b.addEventListener('click', (e) => e.stopPropagation());
			return b;
		}
		const d = this.lastDelay(proxy);
		let text = _('Test');
		let cls = 'is-untested';
		if (d === 0) {
			text = _('Timeout');
			cls = 'is-timeout';
		}
		else if (d > 0) {
			text = String(d);
			cls = d < 500 ? 'is-fast' : 'is-warn';
		}
		const btn = E('button', {
			'class': 'cc-delay-btn ' + cls,
			'type': 'button',
			'title': proxy.type || _('Test')
		}, text);
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			btn.blur();
			this.testSingleProxy(proxy, group.testUrl);
		});
		return btn;
	},

	renderProxyCard(proxy, group) {
		const selected = proxy.name === group.now;
		const fixed = Boolean(group.fixed && group.fixed === proxy.name);
		const selectable = group.type === 'Selector' || group.type === 'URLTest' || group.type === 'Fallback' || group.fixed !== undefined;
		const cls = ['cc-node-card'];
		if (fixed)
			cls.push('is-fixed');
		else if (selected)
			cls.push('is-selected');
		if (!selectable)
			cls.push('is-readonly');

		const pinBtn = fixed ? E('button', {
			'class': 'cc-pin-btn',
			'type': 'button',
			'title': _('Unpin')
		}, [ICONS.pin()]) : null;
		if (pinBtn) {
			pinBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.unpinProxy(group.name);
			});
		}

		const delayBtn = this.renderDelayButton(proxy, group);
		const nameNode = E('div', { 'class': 'cc-node-name', 'title': proxy.name }, geo.textWithFlags(proxy.name));

		let content;
		if (this.prefs.displayMode === 'full') {
			const tags = [E('span', { 'class': 'cc-node-tag' }, proxy.type || 'Proxy')];
			PROTO_FLAGS.forEach((f) => {
				if (proxy[f])
					tags.push(E('span', { 'class': 'cc-node-tag' }, f));
			});
			content = [
				E('div', { 'class': 'cc-node-row' }, [nameNode, pinBtn].filter(Boolean)),
				E('div', { 'class': 'cc-node-meta' }, [
					E('div', { 'class': 'cc-node-tags' }, tags),
					E('div', { 'class': 'cc-node-end' }, [delayBtn])
				])
			];
		}
		else {
			content = [
				E('div', { 'class': 'cc-node-row' }, [
					nameNode,
					E('div', { 'class': 'cc-node-end' }, [pinBtn, delayBtn].filter(Boolean))
				])
			];
		}

		const card = E('div', {
			'class': cls.join(' '),
			'data-proxy': proxy.name
		}, content);
		if (selectable)
			card.addEventListener('click', () => this.selectProxy(group.name, proxy.name));
		return card;
	},

	renderNodeGrid(items, group) {
		const grid = E('div', {
			'class': 'cc-node-grid',
			'style': '--cc-cols:' + this.cols
		});
		items.forEach((p) => grid.appendChild(this.renderProxyCard(p, group)));
		return grid;
	},

	populateGroupBody(bodyEl, group, items) {
		if (!this.groupOpen[group.name]) {
			if (bodyEl.firstChild)
				bodyEl.replaceChildren();
			bodyEl.style.display = 'none';
			return;
		}
		bodyEl.style.display = '';

		const frag = document.createDocumentFragment();
		const nonNodes = items.filter((p) => !geo.isNodeMember(p));
		const nodes = items.filter((p) => geo.isNodeMember(p));
		const byRegion = {};
		const regionOrder = [];
		nodes.forEach((p) => {
			const k = geo.regionKeyOfNode(this.geoState.nodes, p);
			if (!byRegion[k]) {
				byRegion[k] = [];
				regionOrder.push(k);
			}
			byRegion[k].push(p);
		});

		const onlyUnknown = regionOrder.length === 1 && regionOrder[0] === geo.UNKNOWN_REGION;
		if (!this.prefs.groupByCountry || regionOrder.length === 0 || onlyUnknown) {
			if (items.length)
				frag.appendChild(this.renderNodeGrid(items, group));
			bodyEl.replaceChildren(frag);
			return;
		}

		if (nonNodes.length)
			frag.appendChild(this.renderNodeGrid(nonNodes, group));

		regionOrder.sort((a, b) => Number(a === geo.UNKNOWN_REGION) - Number(b === geo.UNKNOWN_REGION));
		regionOrder.forEach((reg) => {
			const list = byRegion[reg];
			const isCurrent = list.some((p) => p.name === group.now);
			const open = this.isRegionOpen(group, reg, isCurrent);
			const icon = reg === geo.UNKNOWN_REGION
				? E('span', { 'class': 'cc-region-globe' }, [ICONS.globe()])
				: (geo.flagEl(geo.countryOfRegion(reg)) || E('span', { 'class': 'cc-region-globe' }, [ICONS.globe()]));
			const arrow = E('span', { 'class': 'cc-region-arrow' + (open ? ' is-open' : '') }, [ICONS.chevronDown()]);
			const header = E('button', {
				'class': 'cc-region-btn',
				'type': 'button',
				'data-region': reg
			}, [
				icon,
				E('span', { 'class': 'cc-region-name' }, geo.regionLabel(reg, _('Other'))),
				E('span', { 'class': 'cc-region-count' }, String(list.length)),
				isCurrent ? E('span', { 'class': 'cc-region-dot' }) : null,
				arrow
			].filter(Boolean));
			header.addEventListener('click', () => {
				header.blur();
				this.setRegionOpen(group.name, reg, !open);
				this.refreshGroups();
			});
			frag.appendChild(header);
			if (open)
				frag.appendChild(this.renderNodeGrid(list, group));
		});
		bodyEl.replaceChildren(frag);
	},

	ensureGroupCard(group) {
		let entry = this.groupCards[group.name];
		if (entry)
			return entry;

		const avatar = group.icon ? E('img', {
			'class': 'cc-group-avatar',
			'src': groupIconSrc(group.icon),
			'alt': ''
		}) : null;
		const titleEl = E('div', { 'class': 'cc-group-name', 'title': group.name }, geo.textWithFlags(group.name));
		const subEl = E('div', { 'class': 'cc-group-sub' });
		const chipEl = E('span', { 'class': 'cc-count-chip', 'style': 'display:none' });

		let composing = false;
		const searchInput = E('input', {
			'type': 'text',
			'class': 'cc-search-input',
			'placeholder': _('Search proxies'),
			'value': this.searchMap[group.name] || ''
		});
		const searchBtn = E('button', {
			'type': 'button',
			'class': 'cc-icon-btn',
			'title': _('Search proxies')
		}, [ICONS.search()]);
		const searchWrap = E('div', {
			'class': 'cc-search-wrap' + (this.searchMap[group.name] ? ' is-open' : '')
		}, [searchInput, searchBtn]);

		const applySearch = (val) => {
			this.searchMap[group.name] = val;
			searchWrap.classList.toggle('is-open', Boolean(val) || document.activeElement === searchInput);
			if (val && !this.groupOpen[group.name])
				this.setGroupOpen(group.name, true);
			this.refreshGroups();
		};
		searchInput.addEventListener('compositionstart', () => { composing = true; });
		searchInput.addEventListener('compositionend', () => {
			composing = false;
			applySearch(searchInput.value);
		});
		searchInput.addEventListener('input', () => {
			if (!composing)
				applySearch(searchInput.value);
		});
		searchInput.addEventListener('focus', () => searchWrap.classList.add('is-open'));
		searchInput.addEventListener('blur', () => {
			if (!searchInput.value)
				searchWrap.classList.remove('is-open');
		});
		searchInput.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') {
				searchInput.value = '';
				applySearch('');
				searchInput.blur();
			}
		});
		searchBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			searchWrap.classList.add('is-open');
			searchInput.focus();
		});

		const locateBtn = E('button', {
			'type': 'button',
			'class': 'cc-icon-btn',
			'title': _('Locate current proxy')
		}, [ICONS.locate()]);
		locateBtn.addEventListener('click', () => {
			const latest = this.orderedGroups().filter((g) => g.name === group.name)[0];
			if (latest)
				this.locateCurrent(latest);
		});

		const speedBtn = E('button', {
			'type': 'button',
			'class': 'cc-icon-btn',
			'title': _('Test latency')
		}, [ICONS.speed()]);
		speedBtn.addEventListener('click', () => {
			const latest = this.orderedGroups().filter((g) => g.name === group.name)[0];
			if (latest)
				this.testGroupDelay(latest);
		});

		const actionsBox = E('div', { 'class': 'cc-group-actions' }, [
			chipEl, searchWrap, locateBtn, speedBtn
		]);
		['click', 'pointerdown', 'keydown'].forEach((ev) => {
			actionsBox.addEventListener(ev, (e) => e.stopPropagation());
		});

		const chevron = E('span', { 'class': 'cc-chevron' }, [ICONS.chevronLeft()]);
		const card = E('div', { 'class': 'cc-group-card' }, [
			E('div', { 'class': 'cc-group-info' }, [
				avatar,
				E('div', { 'class': 'cc-group-titles' }, [titleEl, subEl])
			].filter(Boolean)),
			E('div', { 'style': 'display:flex;align-items:center' }, [actionsBox, chevron])
		]);
		card.addEventListener('click', () => {
			this.setGroupOpen(group.name, !this.groupOpen[group.name]);
			this.refreshGroups();
		});

		const body = E('div', { 'class': 'cc-group-body', 'style': 'display:none' });
		const root = E('div', { 'class': 'cc-group-block' }, [card, body]);

		entry = {
			root: root,
			subEl: subEl,
			chipEl: chipEl,
			speedBtn: speedBtn,
			chevron: chevron,
			body: body,
			wasTesting: false
		};
		this.groupCards[group.name] = entry;
		return entry;
	},

	refreshGroups() {
		if (!this.listEl)
			return;
		const savedListTop = this.listEl.scrollTop;
		const mainScroller = document.querySelector('.main');
		const savedMainTop = mainScroller ? mainScroller.scrollTop : 0;
		const savedWinY = window.scrollY || 0;

		const groups = this.orderedGroups();
		const activeNames = {};
		groups.forEach((g, idx) => {
			activeNames[g.name] = true;
			const entry = this.ensureGroupCard(g);
			const open = Boolean(this.groupOpen[g.name]);
			const items = open ? this.filterAndSort(g) : [];

			entry.subEl.replaceChildren(
				E('span', {}, g.type),
				g.now ? E('span', { 'style': 'margin-left:5px', 'title': g.now }, geo.textWithFlags(g.now)) : ''
			);

			if (this.prefs.displayMode === 'full') {
				const count = (this.searchMap[g.name] && open) ? items.length : g.members.length;
				entry.chipEl.textContent = String(count);
				entry.chipEl.style.display = '';
			}
			else {
				entry.chipEl.style.display = 'none';
			}

			const testing = Boolean(this.testingGroups[g.name]);
			if (testing !== entry.wasTesting) {
				entry.wasTesting = testing;
				entry.speedBtn.replaceChildren(testing ? ICONS.spinner() : ICONS.speed());
				entry.speedBtn.disabled = testing;
			}
			entry.chevron.classList.toggle('is-open', open);

			this.populateGroupBody(entry.body, g, items);

			if (this.listEl.children[idx] !== entry.root)
				this.listEl.insertBefore(entry.root, this.listEl.children[idx] || null);
		});

		Object.keys(this.groupCards).forEach((name) => {
			if (!activeNames[name]) {
				this.groupCards[name].root.remove();
				delete this.groupCards[name];
			}
		});

		this.listEl.scrollTop = savedListTop;
		if (mainScroller && mainScroller.scrollTop !== savedMainTop)
			mainScroller.scrollTop = savedMainTop;
		if ((window.scrollY || 0) !== savedWinY)
			window.scrollTo(window.scrollX || 0, savedWinY);
	},

	// ---- Right Pane: World Map ----

	mapSelectorGroups(groups) {
		const sels = groups.filter((g) => g.type === 'Selector' && g.name !== 'GLOBAL');
		if (sels.length > 0)
			return sels;
		return groups.filter((g) => g.type === 'Selector');
	},

	resolveNow(groups, group) {
		let now = group ? group.now : '';
		for (let d = 0; d < 8; d++) {
			const next = groups.filter((g) => g.name === now)[0] ||
				(this.proxies[now] && Array.isArray(this.proxies[now].all) ? this.proxies[now] : null);
			if (!next || !next.now || next.now === now)
				break;
			now = next.now;
		}
		return now || '';
	},

	buildMapPane() {
		this.mapSelect = E('select', { 'class': 'cc-map-select', 'aria-label': _('Group controlled by the map') });
		this.mapSelect.addEventListener('change', () => {
			this.mapGroupName = this.mapSelect.value;
			writeStorage(KEY_MAP_GROUP, this.mapGroupName);
			this.refreshMap();
		});

		this.mapRefreshBtn = E('button', {
			'type': 'button',
			'class': 'cc-icon-btn',
			'title': _('Look up the exit location of every node again')
		}, [ICONS.refresh()]);
		this.mapRefreshBtn.addEventListener('click', () => this.triggerGeoRefresh());

		this.map3dBtn = E('button', {
			'type': 'button',
			'class': 'cc-icon-btn cc-map-3d-btn',
			'style': globe.supported(this.world) ? null : 'display:none'
		}, '3D');
		this.map3dBtn.addEventListener('click', () => {
			this.prefs.map3d = !this.prefs.map3d;
			this.savePrefs();
			this.globeView = null;
			this.refreshMap();
		});

		this.exitHeadEl = E('div', { 'class': 'cc-exit-head' });
		this.exitSubEl = E('div', { 'class': 'cc-exit-sub' });
		this.exitCardEl = E('div', { 'class': 'cc-exit-card' }, [this.exitHeadEl, this.exitSubEl]);

		this.landGroup = S('g', {});
		this.markerGroup = S('g', {});
		this.countryPaths = {};
		if (this.world && Array.isArray(this.world.countries)) {
			this.world.countries.forEach((pair) => {
				const id = String(pair[0]);
				const p = S('path', { 'class': 'cc-map-country', 'd': pair[1] });
				this.countryPaths[id] = p;
				this.landGroup.appendChild(p);
			});
		}

		this.globeEls = {
			ocean: S('circle', { 'fill': 'url(#cc-globe-ocean)' }),
			grid: S('path', { 'class': 'cc-globe-grid' }),
			land: S('path', { 'class': 'cc-globe-land' }),
			active: S('path', { 'class': 'cc-globe-active' }),
			border: S('path', { 'class': 'cc-globe-border' }),
			shade: S('circle', { 'fill': 'url(#cc-globe-shade)' })
		};
		const ge = this.globeEls;
		this.globeGroup = S('g', { 'style': 'display:none' }, [
			S('defs', {}, [
				S('radialGradient', { 'id': 'cc-globe-ocean', 'cx': '0.36', 'cy': '0.3', 'r': '0.75' }, [
					S('stop', { 'class': 'cc-globe-ocean-lit', 'offset': '0' }),
					S('stop', { 'class': 'cc-globe-ocean-dim', 'offset': '1' })
				]),
				S('radialGradient', { 'id': 'cc-globe-shade', 'cx': '0.4', 'cy': '0.36', 'r': '0.66' }, [
					S('stop', { 'class': 'cc-globe-shade-in', 'offset': '0.55' }),
					S('stop', { 'class': 'cc-globe-shade-out', 'offset': '1' })
				])
			]),
			ge.ocean, ge.grid, ge.land, ge.active, ge.border, ge.shade
		]);

		this.mapSvg = S('svg', { 'class': 'cc-map-svg' }, [this.landGroup, this.globeGroup, this.markerGroup]);
		this.probePill = E('div', { 'class': 'cc-map-pill cc-map-pill-left', 'style': 'display:none' });
		this.unknownPill = E('div', { 'class': 'cc-map-pill cc-map-pill-right', 'style': 'display:none' });
		this.mapStage = E('div', { 'class': 'cc-map-stage' }, [this.mapSvg, this.probePill, this.unknownPill]);

		this.bindMapZoomPan();

		this.mapPane = E('div', { 'class': 'cc-map-pane' }, [
			E('div', { 'class': 'cc-map-top' }, [this.mapSelect, this.map3dBtn, this.mapRefreshBtn]),
			this.exitCardEl,
			this.mapStage
		]);
		return this.mapPane;
	},

	bindMapZoomPan() {
		const svg = this.mapSvg;
		svg.addEventListener('wheel', (e) => {
			if (!this.world)
				return;
			e.preventDefault();
			if (this.is3d()) {
				this.stopGlobeTurn();
				const gv = this.globeView;
				gv.k = clamp(gv.k * Math.pow(1.002, -e.deltaY), 1, GLOBE_MAX_ZOOM);
				this.scheduleGlobe();
				return;
			}
			const rect = this.mapStage.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0)
				return;
			const cx = e.clientX - rect.left;
			const cy = e.clientY - rect.top;
			const oldK = this.zoom.k;
			const nextK = clamp(oldK * Math.pow(1.002, -e.deltaY), 1, 8);
			this.zoom = {
				k: nextK,
				x: clamp(cx - (cx - this.zoom.x) * (nextK / oldK), rect.width * (1 - nextK), 0),
				y: clamp(cy - (cy - this.zoom.y) * (nextK / oldK), rect.height * (1 - nextK), 0)
			};
			this.applyMapTransform();
		}, { passive: false });

		let drag = null;
		svg.addEventListener('pointerdown', (e) => {
			if (e.button !== 0)
				return;
			const on3d = this.is3d();
			this.stopGlobeTurn();
			drag = {
				id: e.pointerId,
				sx: e.clientX,
				sy: e.clientY,
				on3d: on3d,
				ox: on3d ? this.globeView.lon : this.zoom.x,
				oy: on3d ? this.globeView.lat : this.zoom.y,
				moved: false
			};
		});
		window.addEventListener('pointermove', (e) => {
			if (!drag || e.pointerId !== drag.id)
				return;
			const dx = e.clientX - drag.sx;
			const dy = e.clientY - drag.sy;
			if (!drag.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
				drag.moved = true;
				svg.classList.add('is-panning');
			}
			if (!drag.moved)
				return;
			if (drag.on3d) {
				if (!this.is3d())
					return;
				const deg = 180 / (Math.PI * this.globeFrame().r);
				this.globeView.lon = drag.ox - dx * deg;
				this.globeView.lat = clamp(drag.oy + dy * deg, -85, 85);
				this.scheduleGlobe();
				return;
			}
			const rect = this.mapStage.getBoundingClientRect();
			const k = this.zoom.k;
			this.zoom.x = clamp(drag.ox + dx, rect.width * (1 - k), 0);
			this.zoom.y = clamp(drag.oy + dy, rect.height * (1 - k), 0);
			this.applyMapTransform();
		});
		const endDrag = (e) => {
			if (!drag || (e && e.pointerId !== drag.id))
				return;
			if (drag.moved) {
				this.suppressMarkerClick = true;
				window.setTimeout(() => { this.suppressMarkerClick = false; }, 50);
			}
			drag = null;
			svg.classList.remove('is-panning');
		};
		window.addEventListener('pointerup', endDrag);
		window.addEventListener('pointercancel', endDrag);

		svg.addEventListener('dblclick', () => {
			if (this.is3d()) {
				this.turnGlobe(this.currentPt, 1);
				return;
			}
			this.zoom = { k: 1, x: 0, y: 0 };
			this.applyMapTransform();
		});
	},

	regionCoords(key) {
		if (!key || !this.world)
			return null;
		const parts = String(key).split('-');
		if (parts[1] && this.world.provinces && this.world.provinces[parts[1]])
			return this.world.provinces[parts[1]];
		const pt = this.world.points && this.world.points[parts[0]];
		return pt ? [pt[0], pt[1]] : null;
	},

	countryNumId(code) {
		const pt = this.world && this.world.points && this.world.points[code];
		return pt ? String(pt[2] || '') : '';
	},

	is3d() {
		return Boolean(this.prefs.map3d && this.globeView);
	},

	globeFrame() {
		const w = this.mapStage.clientWidth || 1;
		const h = this.mapStage.clientHeight || 1;
		return {
			cx: w / 2,
			cy: h / 2,
			r: Math.max(40, Math.min(w, h) / 2 - 18) * (this.globeView ? this.globeView.k : 1)
		};
	},

	// Where the globe has to face for a map point to be in the middle.
	globeTarget(pt) {
		const ll = pt ? globe.lonLat(this.world, pt) : GLOBE_START;
		return { lon: ll[0], lat: clamp(ll[1], -50, 50) };
	},

	drawGlobe() {
		if (!this.is3d() || !this.mapStage)
			return;
		if (!this.globeShape)
			this.globeShape = globe.build(this.world);
		const v = this.globeView;
		const f = this.globeFrame();
		const d = globe.paths(this.globeShape, v, f.cx, f.cy, f.r, this.highlighted);
		const ge = this.globeEls;
		[ge.ocean, ge.shade].forEach((c) => {
			c.setAttribute('cx', f.cx);
			c.setAttribute('cy', f.cy);
			c.setAttribute('r', f.r);
		});
		['grid', 'land', 'active', 'border'].forEach((k) => ge[k].setAttribute('d', d[k]));
		(this.activeMarkers || []).forEach((m) => {
			if (!m.ll)
				m.ll = globe.lonLat(this.world, m.pt);
			const p = globe.locate(m.ll, v, f.cx, f.cy, f.r);
			m.el.style.display = p[2] > 0.03 ? '' : 'none';
			m.el.setAttribute('transform', 'translate(' + p[0].toFixed(1) + ',' + p[1].toFixed(1) + ')');
		});
	},

	scheduleGlobe() {
		if (this.globeRaf)
			return;
		this.globeRaf = window.requestAnimationFrame(() => {
			this.globeRaf = 0;
			this.drawGlobe();
		});
	},

	stopGlobeTurn() {
		if (this.globeTurn)
			window.cancelAnimationFrame(this.globeTurn);
		this.globeTurn = 0;
	},

	// Turns the globe the short way round to a map point.
	turnGlobe(pt, zoom) {
		this.stopGlobeTurn();
		const v = this.globeView;
		const to = this.globeTarget(pt);
		const from = { lon: v.lon, lat: v.lat, k: v.k };
		let dLon = (to.lon - from.lon) % 360;
		if (dLon > 180)
			dLon -= 360;
		else if (dLon < -180)
			dLon += 360;
		const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const start = window.performance.now();
		const step = (now) => {
			const t = still ? 1 : clamp((now - start) / 600, 0, 1);
			const e = 1 - Math.pow(1 - t, 3);
			v.lon = from.lon + dLon * e;
			v.lat = from.lat + (to.lat - from.lat) * e;
			v.k = from.k + (zoom - from.k) * e;
			this.globeTurn = t < 1 ? window.requestAnimationFrame(step) : 0;
			this.drawGlobe();
		};
		this.globeTurn = window.requestAnimationFrame(step);
	},

	// Shows the flat map or the globe. The globe opens facing the current exit, and turns to
	// a new one only when that is on the far side.
	syncMapMode(region) {
		const want = Boolean(this.prefs.map3d && globe.supported(this.world));
		this.landGroup.style.display = want ? 'none' : '';
		this.globeGroup.style.display = want ? '' : 'none';
		this.map3dBtn.classList.toggle('is-on', want);
		this.map3dBtn.setAttribute('aria-pressed', want ? 'true' : 'false');
		this.map3dBtn.title = want ? _('Switch to the flat map') : _('Switch to the 3D globe');
		const moved = region !== this.globeRegion;
		this.globeRegion = region;
		if (!want) {
			this.stopGlobeTurn();
			this.globeView = null;
		}
		else if (!this.globeView) {
			this.stopGlobeTurn();
			this.globeView = Object.assign({ k: 1 }, this.globeTarget(this.currentPt));
		}
		else if (moved && this.currentPt &&
			globe.locate(globe.lonLat(this.world, this.currentPt), this.globeView, 0, 0, 1)[2] < 0.2) {
			this.turnGlobe(this.currentPt, this.globeView.k);
		}
	},

	applyMapTransform() {
		if (!this.world || !this.mapStage)
			return;
		if (this.is3d()) {
			this.drawGlobe();
			return;
		}
		const cw = this.mapStage.clientWidth || 1;
		const ch = this.mapStage.clientHeight || 1;
		const ww = this.world.w || 1000;
		const wh = this.world.h || 520;
		const base = Math.min(cw / ww, ch / wh);
		const bx = (cw - ww * base) / 2;
		const by = (ch - wh * base) / 2;
		const k = this.zoom.k;
		const tx = clamp(this.zoom.x, cw * (1 - k), 0);
		const ty = clamp(this.zoom.y, ch * (1 - k), 0);
		this.zoom.x = tx;
		this.zoom.y = ty;

		const s = k * base;
		const ox = tx + k * bx;
		const oy = ty + k * by;
		this.landGroup.setAttribute('transform', 'translate(' + ox.toFixed(2) + ',' + oy.toFixed(2) + ') scale(' + s.toFixed(4) + ')');

		if (this.activeMarkers) {
			this.activeMarkers.forEach((m) => {
				const sx = ox + s * m.pt[0];
				const sy = oy + s * m.pt[1];
				m.el.setAttribute('transform', 'translate(' + sx.toFixed(1) + ',' + sy.toFixed(1) + ')');
			});
		}
	},

	triggerGeoRefresh() {
		if (uci.get('clash-caesar', 'main', 'node_geo') === '0') {
			ui.addNotification(null, E('p', _('Exit location lookup is turned off in Settings.')), 'info');
			return;
		}
		this.geoState.running = true;
		this.refreshMap();
		cc.exec(['probe_force']).then(() => {
			this.watchProbe();
		}).catch((e) => {
			this.geoState.running = false;
			this.refreshMap();
			ui.addNotification(null, E('p', e.message), 'danger');
		});
	},

	watchProbe() {
		if (this.probeTimer)
			return;
		const step = () => {
			geo.loadNodeGeo().then((st) => {
				this.geoState = st;
				this.refreshUI();
				if (st.running) {
					this.probeTimer = window.setTimeout(step, 1200);
				}
				else {
					this.probeTimer = null;
				}
			}).catch(() => {
				this.probeTimer = null;
			});
		};
		this.probeTimer = window.setTimeout(step, 800);
	},

	refreshMap() {
		if (!this.mapPane)
			return;
		const show = this.isMapVisible();
		this.mapPane.style.display = show ? '' : 'none';
		this.splitterEl.style.display = show ? '' : 'none';
		this.updateSplitSizes();
		if (!show)
			return;

		const groups = this.orderedGroups();
		const selGroups = this.mapSelectorGroups(groups);
		const target = selGroups.filter((g) => g.name === this.mapGroupName)[0] || selGroups[0] || null;
		if (target && this.mapGroupName !== target.name)
			this.mapGroupName = target.name;

		while (this.mapSelect.firstChild)
			this.mapSelect.removeChild(this.mapSelect.firstChild);
		selGroups.forEach((g) => {
			this.mapSelect.appendChild(E('option', {
				'value': g.name,
				'selected': (target && g.name === target.name) ? '' : null
			}, g.name));
		});

		const st = this.geoState;
		const probingText = _('Looking up node exit locations %d/%d').format(st.done || 0, st.total || 0);
		this.mapRefreshBtn.disabled = Boolean(st.running);
		this.mapRefreshBtn.title = st.running ? probingText : _('Look up the exit location of every node again');
		this.mapRefreshBtn.replaceChildren(st.running ? ICONS.spinner() : ICONS.refresh());

		const regions = {};
		if (target) {
			target.members.forEach((p) => {
				if (!geo.isNodeMember(p))
					return;
				const k = geo.regionKeyOfNode(st.nodes, p);
				if (!regions[k])
					regions[k] = [];
				regions[k].push(p.name);
			});
		}

		const nowName = target ? this.resolveNow(groups, target) : '';
		const nowProxy = nowName ? this.proxies[nowName] : null;
		const nowDown = geo.isNodeDown(nowProxy);
		const nowGeo = (!nowDown && nowName && st.nodes) ? st.nodes[nowName] : null;
		const nowRegion = nowProxy ? geo.regionKeyOfNode(st.nodes, nowProxy) : '';

		if (target) {
			this.exitCardEl.style.display = '';
			const flag = nowRegion ? geo.flagEl(geo.countryOfRegion(nowRegion)) : null;
			this.exitHeadEl.replaceChildren(
				flag || '',
				E('span', { 'style': 'flex-shrink:0' }, geo.regionLabel(nowRegion, _('Other'))),
				E('span', { 'class': 'cc-exit-sep' }, '»'),
				E('span', { 'class': 'cc-exit-node', 'title': nowName }, geo.textWithFlags(nowName || '-'))
			);

			const hideIp = uci.get('clash-caesar', 'main', 'hide_exit_ip') !== '0';
			const rawIp = (nowGeo && nowGeo.ip) || '';
			const shownIp = rawIp ? (hideIp && !this.revealIp ? geo.maskIp(rawIp) : rawIp) : '—';
			let eyeBtn = null;
			if (rawIp && hideIp) {
				eyeBtn = E('button', {
					'type': 'button',
					'class': 'cc-eye-btn',
					'title': _('Hide exit IP')
				}, [this.revealIp ? ICONS.eye() : ICONS.eyeOff()]);
				eyeBtn.addEventListener('click', () => {
					this.revealIp = !this.revealIp;
					this.refreshMap();
				});
			}
			this.exitSubEl.replaceChildren(
				E('span', { 'style': 'flex-shrink:0' }, _('Exit IP')),
				E('span', { 'class': 'cc-exit-ip' }, shownIp),
				eyeBtn || '',
				(nowGeo && nowGeo.org) ? E('span', { 'class': 'cc-exit-org', 'title': nowGeo.org }, nowGeo.org) : ''
			);
		}
		else {
			this.exitCardEl.style.display = 'none';
		}

		const hi = {};
		Object.keys(regions).forEach((k) => {
			if (!k)
				return;
			const id = this.countryNumId(geo.countryOfRegion(k));
			if (id)
				hi[id] = true;
		});
		this.highlighted = hi;
		Object.keys(this.countryPaths).forEach((id) => {
			this.countryPaths[id].classList.toggle('is-highlighted', Boolean(hi[id]));
		});

		while (this.markerGroup.firstChild)
			this.markerGroup.removeChild(this.markerGroup.firstChild);
		const markers = [];
		Object.keys(regions).forEach((k) => {
			const pt = this.regionCoords(k);
			if (!pt)
				return;
			markers.push({ key: k, pt: pt, names: regions[k] });
		});
		markers.sort((a, b) => Number(a.key === nowRegion) - Number(b.key === nowRegion));
		this.activeMarkers = markers.map((m) => {
			const current = m.key === nowRegion;
			const label = geo.regionLabel(m.key, _('Other'));
			const g = S('g', {
				'class': 'cc-map-marker' + (current ? ' is-current' : '')
			}, [
				S('title', {}, label + ' · ' + m.names.length),
				S('path', { 'class': 'cc-map-pin', 'd': 'M -6 -11 L 6 -11 L 0 0 Z' }),
				m.names.length > 1 ? S('text', { 'class': 'cc-map-count', 'x': '8', 'y': '-3' }, String(m.names.length)) : null
			]);
			g.addEventListener('click', (e) => {
				e.stopPropagation();
				if (this.suppressMarkerClick || !target)
					return;
				if (m.names.length === 1)
					this.selectProxy(target.name, m.names[0]);
				else
					this.revealRegion(target.name, m.key);
			});
			this.markerGroup.appendChild(g);
			return { pt: m.pt, el: g };
		});

		this.currentPt = this.regionCoords(nowRegion);
		this.syncMapMode(nowRegion);
		this.applyMapTransform();

		if (st.running) {
			this.probePill.textContent = probingText;
			this.probePill.style.display = '';
		}
		else {
			this.probePill.style.display = 'none';
		}

		const unknownCount = (regions[geo.UNKNOWN_REGION] || []).length;
		if (unknownCount > 0 && !st.running) {
			this.unknownPill.textContent = _('%d nodes with unknown location').format(unknownCount);
			this.unknownPill.style.display = '';
		}
		else {
			this.unknownPill.style.display = 'none';
		}
	},

	// ---- Display Settings Menu ----

	buildSettingsMenu() {
		const wrap = E('div', { 'class': 'cc-menu-wrap' });
		const trigger = E('button', {
			'type': 'button',
			'class': 'cc-icon-btn',
			'title': _('Display settings')
		}, [ICONS.settings()]);
		const menu = E('div', { 'class': 'cc-dropdown', 'style': 'display:none' });

		const item = (iconFn, label, checked, onClick) => {
			const b = E('button', { 'type': 'button', 'class': 'cc-dropdown-item' }, [
				E('span', { 'class': 'cc-dd-icon' }, [iconFn()]),
				E('span', { 'class': 'cc-dd-label' }, label),
				checked ? E('span', { 'class': 'cc-dd-check' }, [ICONS.check()]) : E('span', { 'class': 'cc-dd-check' })
			]);
			b.addEventListener('click', (e) => {
				e.stopPropagation();
				onClick();
				this.savePrefs();
				rebuildMenu();
				this.refreshUI();
			});
			return b;
		};

		const section = (title, items) => E('div', { 'class': 'cc-dropdown-sec' },
			[E('div', { 'class': 'cc-dropdown-title' }, title)].concat(items));

		const rebuildMenu = () => {
			const p = this.prefs;
			menu.replaceChildren(
				section(_('Visibility'), [
					item(ICONS.filter, _('Show hidden proxy groups'), p.showHidden, () => { p.showHidden = !p.showHidden; }),
					item(ICONS.hide, _('Hide unavailable proxies'), p.hideUnavailable, () => { p.hideUnavailable = !p.hideUnavailable; })
				]),
				section(_('Order'), [
					item(ICONS.sortDef, _('Default'), p.order === 'default', () => { p.order = 'default'; }),
					item(ICONS.speed, _('Delay'), p.order === 'delay', () => { p.order = 'delay'; }),
					item(ICONS.sortName, _('Name'), p.order === 'name', () => { p.order = 'name'; })
				]),
				section(_('Node map'), [
					item(ICONS.map, _('Show node map'), p.showMap, () => { p.showMap = !p.showMap; }),
					item(ICONS.globe, _('Group nodes by exit country'), p.groupByCountry, () => { p.groupByCountry = !p.groupByCountry; })
				]),
				section(_('Information mode'), [
					item(ICONS.simple, _('Simple info'), p.displayMode === 'simple', () => { p.displayMode = 'simple'; }),
					item(ICONS.detail, _('Detailed info'), p.displayMode === 'full', () => { p.displayMode = 'full'; })
				])
			);
		};

		trigger.addEventListener('click', (e) => {
			e.stopPropagation();
			const open = menu.style.display === 'none';
			if (open)
				rebuildMenu();
			menu.style.display = open ? '' : 'none';
		});
		document.addEventListener('click', () => {
			menu.style.display = 'none';
		});

		wrap.appendChild(trigger);
		wrap.appendChild(menu);
		return wrap;
	},

	// ---- Split & Layout Management ----

	isMapVisible() {
		return Boolean(this.prefs.showMap && this.world && this.pageWidth >= MAP_MIN_WIDTH);
	},

	clampRatio(ratio) {
		if (this.pageWidth <= 0)
			return ratio;
		const lo = MIN_LIST_PX / this.pageWidth;
		const hi = 1 - MIN_MAP_PX / this.pageWidth;
		return clamp(ratio, lo, Math.max(lo, hi));
	},

	updateSplitSizes() {
		if (!this.listEl)
			return;
		if (this.isMapVisible()) {
			const r = this.clampRatio(this.listRatio);
			this.listEl.style.width = (r * 100).toFixed(2) + '%';
			this.listEl.style.flex = 'none';
		}
		else {
			this.listEl.style.width = '';
			this.listEl.style.flex = '1';
		}
	},

	buildSplitter() {
		const bar = E('div', { 'class': 'cc-splitter-bar' });
		const sp = E('div', {
			'class': 'cc-splitter',
			'role': 'separator',
			'title': _('Drag to resize the list and map; double-click to reset')
		}, [bar]);

		sp.addEventListener('pointerdown', (e) => {
			if (!this.splitEl)
				return;
			e.preventDefault();
			const rect = this.splitEl.getBoundingClientRect();
			let latest = this.listRatio;
			sp.classList.add('is-dragging');
			if (this.mapPane)
				this.mapPane.classList.add('is-resizing');
			const onMove = (ev) => {
				if (rect.width <= 0)
					return;
				latest = this.clampRatio((ev.clientX - rect.left) / rect.width);
				this.listRatio = latest;
				this.updateSplitSizes();
			};
			const onUp = () => {
				window.removeEventListener('pointermove', onMove);
				window.removeEventListener('pointerup', onUp);
				sp.classList.remove('is-dragging');
				if (this.mapPane)
					this.mapPane.classList.remove('is-resizing');
				writeStorage(KEY_RATIO, String(latest));
				this.applyMapTransform();
			};
			window.addEventListener('pointermove', onMove);
			window.addEventListener('pointerup', onUp);
		});

		sp.addEventListener('dblclick', () => {
			this.listRatio = DEFAULT_RATIO;
			writeStorage(KEY_RATIO, String(DEFAULT_RATIO));
			this.updateSplitSizes();
			this.applyMapTransform();
		});

		this.splitterEl = sp;
		return sp;
	},

	reloadProxies(fromPoll) {
		return Promise.all([
			this.fetchAllProxies(),
			cc.api('GET', '/configs').catch(() => null),
			geo.loadNodeGeo().catch(() => null)
		]).then((res) => {
			const nextProxies = (res[0] && res[0].proxies) || this.proxies;
			const nextMode = (res[1] && res[1].mode) || this.coreMode;
			const nextGeo = res[2] || this.geoState;
			const sig = JSON.stringify([nextMode, nextProxies, nextGeo]);
			if (fromPoll && sig === this.lastPollSig)
				return;
			this.lastPollSig = sig;
			this.proxies = nextProxies;
			this.coreMode = nextMode;
			this.geoState = nextGeo;
			this.refreshUI();
		}).catch(() => {});
	},

	refreshUI() {
		if (!this.bodyWrap)
			return;
		const isDirect = this.coreMode === 'direct';
		this.directEl.style.display = isDirect ? '' : 'none';
		this.splitEl.style.display = isDirect ? 'none' : '';
		if (isDirect)
			return;
		this.refreshGroups();
		this.refreshMap();
	},

	render(data) {
		const head = cc.heading(_('Proxy groups'), true, true);
		const pRes = data[1] || {};
		if (pRes.error) {
			return E('div', {}, [
				E('div', { 'class': 'cc-proxies-toolbar' }, [head, cc.themeButton ? cc.themeButton() : null].filter(Boolean)),
				E('div', { 'class': 'alert-message warning' },
					cc.httpsBlocked()
						? _('LuCI is open over HTTPS but the core controller is plain HTTP, so the browser blocks it. Open LuCI over HTTP.')
						: _('Cannot reach the core controller (%s). Is Clash Caesar running?').format(pRes.error))
			]);
		}

		this.initState(data);

		const toolbar = E('div', { 'class': 'cc-proxies-toolbar' }, [
			head,
			E('div', { 'class': 'cc-proxies-toolbar-end' }, [
				cc.themeButton ? cc.themeButton() : null,
				this.buildSettingsMenu()
			].filter(Boolean))
		]);

		const switchRuleBtn = E('button', { 'type': 'button', 'class': 'cc-btn cc-btn-primary' }, _('Switch to Rule mode'));
		switchRuleBtn.addEventListener('click', () => {
			cc.api('PATCH', '/configs', { mode: 'rule' })
				.then(() => cc.exec(['set_mode', 'rule']))
				.then(() => {
					this.coreMode = 'rule';
					this.refreshUI();
				})
				.catch((e) => ui.addNotification(null, E('p', e.message), 'danger'));
		});
		this.directEl = E('div', { 'class': 'cc-direct-box', 'style': 'display:none' }, [
			ICONS.direct(),
			E('div', { 'class': 'cc-direct-title' }, _('Direct mode')),
			switchRuleBtn
		]);

		this.listEl = E('div', { 'class': 'cc-proxies-list' });
		const splitter = this.buildSplitter();
		const mapPane = this.buildMapPane();
		this.splitEl = E('div', { 'class': 'cc-proxies-split' }, [this.listEl, splitter, mapPane]);

		this.bodyWrap = E('div', {}, [toolbar, this.directEl, this.splitEl]);

		if (typeof ResizeObserver !== 'undefined') {
			const ro = new ResizeObserver((entries) => {
				let mapChanged = false;
				let colsChanged = false;
				entries.forEach((en) => {
					if (en.target === this.splitEl) {
						const w = en.contentRect.width;
						if (w > 0 && w !== this.pageWidth) {
							const wasVis = this.isMapVisible();
							this.pageWidth = w;
							if (wasVis !== this.isMapVisible())
								mapChanged = true;
							else
								this.updateSplitSizes();
						}
					}
					else if (en.target === this.listEl) {
						const lw = en.contentRect.width;
						if (lw > 0 && lw !== this.listWidth) {
							this.listWidth = lw;
							const nextCols = autoCols(lw);
							if (nextCols !== this.cols) {
								this.cols = nextCols;
								colsChanged = true;
							}
						}
					}
					else if (en.target === this.mapStage) {
						this.applyMapTransform();
					}
				});
				if (colsChanged) {
					this.listEl.querySelectorAll('.cc-node-grid').forEach((g) => {
						g.style.setProperty('--cc-cols', String(this.cols));
					});
				}
				if (mapChanged)
					this.refreshMap();
			});
			ro.observe(this.splitEl);
			ro.observe(this.listEl);
			ro.observe(this.mapStage);
		}

		this.refreshUI();
		if (this.geoState.running)
			this.watchProbe();

		poll.add(() => {
			if (Object.keys(this.testingGroups).length > 0)
				return Promise.resolve();
			return this.reloadProxies(true);
		}, 4);

		window.requestAnimationFrame(() => {
			this.pageWidth = this.splitEl.clientWidth || 1024;
			this.listWidth = this.listEl.clientWidth || 280;
			this.cols = autoCols(this.listWidth);
			this.refreshUI();
		});

		return this.bodyWrap;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
