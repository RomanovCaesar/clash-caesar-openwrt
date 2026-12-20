'use strict';
'require view';
'require poll';
'require uci';
'require ui';
'require tools.clash_caesar as cc';

// Historical traffic statistics & rankings (pure SVG, zero external chart libraries).
// Kept free of regex literals and template strings for OpenWrt SDK jsmin.

const SVG_NS = 'http://www.w3.org/2000/svg';
const LIVE_FILE = '/var/run/clash-caesar/traffic.json';
const PERSIST_FILE = '/etc/clash-caesar/traffic.json';

function svgEl(tag, attrs, text) {
	const el = document.createElementNS(SVG_NS, tag);
	if (attrs) {
		Object.keys(attrs).forEach((k) => {
			if (attrs[k] != null)
				el.setAttribute(k, String(attrs[k]));
		});
	}
	if (text != null)
		el.textContent = String(text);
	return el;
}

function pad2(n) {
	return n < 10 ? '0' + n : '' + n;
}

function localDayKey(d) {
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function parseStore(raw) {
	if (!raw)
		return null;
	try {
		const d = JSON.parse(raw);
		if (d && typeof d === 'object' && d.version === 1)
			return d;
	}
	catch (e) {}
	return null;
}

function loadStore() {
	return cc.readFile(LIVE_FILE).then((raw) => {
		const d = parseStore(raw);
		if (d)
			return d;
		return cc.readFile(PERSIST_FILE).then((raw2) => parseStore(raw2));
	}).catch(() => cc.readFile(PERSIST_FILE).then((raw2) => parseStore(raw2)).catch(() => null));
}

function niceMax(v) {
	if (!v || v <= 0)
		return 1024;
	let unit = 1;
	while (v / unit >= 1024 && unit < 1099511627776)
		unit *= 1024;
	const scaled = v / unit;
	const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1024];
	for (let i = 0; i < steps.length; i++) {
		if (scaled <= steps[i])
			return steps[i] * unit;
	}
	return Math.ceil(scaled / 100) * 100 * unit;
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('clash-caesar').catch(() => null),
			loadStore()
		]);
	},

	buildSeries() {
		const st = this.store || {};
		const hours = (st && st.hours) || {};
		const days = (st && st.days) || {};
		const pts = [];

		if (this.range === '24h') {
			const nowHour = Math.floor(Date.now() / 3600000);
			for (let i = 23; i >= 0; i--) {
				const hk = nowHour - i;
				const b = hours[String(hk)] || [0, 0, 0];
				const d = new Date(hk * 3600000);
				pts.push({
					label: pad2(d.getHours()) + ':00',
					fullLabel: pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':00',
					up: +b[0] || 0,
					down: +b[1] || 0,
					conns: +b[2] || 0
				});
			}
		}
		else {
			const span = this.range === '7d' ? 7 : 30;
			const today = new Date();
			today.setHours(0, 0, 0, 0);
			for (let i = span - 1; i >= 0; i--) {
				const d = new Date(today.getTime() - i * 86400000);
				const dk = localDayKey(d);
				const b = days[dk] || [0, 0, 0];
				pts.push({
					label: pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()),
					fullLabel: dk,
					up: +b[0] || 0,
					down: +b[1] || 0,
					conns: +b[2] || 0
				});
			}
		}
		return pts;
	},

	renderChart(pts) {
		const W = 760, H = 224;
		const padL = 68, padR = 16, padT = 16, padB = 30;
		const plotW = W - padL - padR;
		const plotH = H - padT - padB;
		const n = pts.length;

		let maxVal = 0;
		pts.forEach((p) => {
			if (p.up > maxVal) maxVal = p.up;
			if (p.down > maxVal) maxVal = p.down;
		});
		const yMax = niceMax(maxVal);

		const svg = svgEl('svg', {
			'class': 'cc-chart-svg',
			'viewBox': '0 0 ' + W + ' ' + H,
			'preserveAspectRatio': 'xMidYMid meet'
		});

		// Gridlines & Y labels
		const ticks = 4;
		for (let i = 0; i <= ticks; i++) {
			const ratio = i / ticks;
			const y = padT + plotH - ratio * plotH;
			const val = yMax * ratio;
			svg.appendChild(svgEl('line', {
				'x1': padL, 'y1': y.toFixed(1),
				'x2': W - padR, 'y2': y.toFixed(1),
				'class': i === 0 ? 'cc-chart-axis' : 'cc-chart-grid'
			}));
			svg.appendChild(svgEl('text', {
				'x': padL - 8, 'y': (y + 3.5).toFixed(1),
				'text-anchor': 'end',
				'class': 'cc-chart-label'
			}, i === 0 ? '0' : cc.bytes(val)));
		}

		const xAt = (idx) => n <= 1 ? padL + plotW / 2 : padL + (idx / (n - 1)) * plotW;
		const yAt = (val) => padT + plotH - (Math.min(val, yMax) / yMax) * plotH;

		// X axis labels
		const step = n <= 7 ? 1 : (n <= 24 ? 4 : 5);
		for (let i = 0; i < n; i++) {
			if (i === 0 || i === n - 1 || i % step === 0) {
				svg.appendChild(svgEl('text', {
					'x': xAt(i).toFixed(1), 'y': H - 8,
					'text-anchor': i === 0 ? 'start' : (i === n - 1 ? 'end' : 'middle'),
					'class': 'cc-chart-label'
				}, pts[i].label));
			}
		}

		// Area + Line paths for Download (primary) and Upload (success)
		const buildPaths = (key) => {
			let line = '';
			for (let i = 0; i < n; i++) {
				const x = xAt(i).toFixed(1);
				const y = yAt(pts[i][key]).toFixed(1);
				line += (i === 0 ? 'M' : 'L') + x + ' ' + y;
			}
			const baseY = (padT + plotH).toFixed(1);
			const area = line + 'L' + xAt(n - 1).toFixed(1) + ' ' + baseY + 'L' + xAt(0).toFixed(1) + ' ' + baseY + 'Z';
			return { line: line, area: area };
		};

		const downP = buildPaths('down');
		const upP = buildPaths('up');
		svg.appendChild(svgEl('path', { 'd': downP.area, 'class': 'cc-chart-area-down' }));
		svg.appendChild(svgEl('path', { 'd': upP.area, 'class': 'cc-chart-area-up' }));
		svg.appendChild(svgEl('path', { 'd': downP.line, 'class': 'cc-chart-line-down' }));
		svg.appendChild(svgEl('path', { 'd': upP.line, 'class': 'cc-chart-line-up' }));

		// Hover crosshair & dots
		const guide = svgEl('line', {
			'x1': 0, 'y1': padT, 'x2': 0, 'y2': padT + plotH,
			'class': 'cc-chart-guide',
			'style': 'display:none'
		});
		const dotDown = svgEl('circle', { 'r': 4, 'class': 'cc-chart-dot-down', 'style': 'display:none' });
		const dotUp = svgEl('circle', { 'r': 4, 'class': 'cc-chart-dot-up', 'style': 'display:none' });
		svg.appendChild(guide);
		svg.appendChild(dotDown);
		svg.appendChild(dotUp);

		const tip = this.chartTip;
		const showTip = (idx) => {
			const p = pts[idx];
			const x = xAt(idx);
			guide.setAttribute('x1', x.toFixed(1));
			guide.setAttribute('x2', x.toFixed(1));
			guide.style.display = '';
			dotDown.setAttribute('cx', x.toFixed(1));
			dotDown.setAttribute('cy', yAt(p.down).toFixed(1));
			dotDown.style.display = '';
			dotUp.setAttribute('cx', x.toFixed(1));
			dotUp.setAttribute('cy', yAt(p.up).toFixed(1));
			dotUp.style.display = '';

			tip.replaceChildren(
				E('div', { 'class': 'cc-chart-tip-title' }, p.fullLabel),
				E('div', { 'class': 'cc-chart-tip-row' }, [
					E('span', { 'class': 'cc-dot-down' }),
					E('span', {}, _('Download') + ': ' + cc.bytes(p.down))
				]),
				E('div', { 'class': 'cc-chart-tip-row' }, [
					E('span', { 'class': 'cc-dot-up' }),
					E('span', {}, _('Upload') + ': ' + cc.bytes(p.up))
				]),
				E('div', { 'class': 'cc-chart-tip-sub' }, _('%d connections').format(p.conns))
			);
			const pct = (x / W) * 100;
			tip.style.display = 'block';
			if (pct > 62) {
				tip.style.left = 'auto';
				tip.style.right = (100 - pct + 2).toFixed(1) + '%';
			}
			else {
				tip.style.right = 'auto';
				tip.style.left = (pct + 2).toFixed(1) + '%';
			}
		};

		const hideTip = () => {
			guide.style.display = 'none';
			dotDown.style.display = 'none';
			dotUp.style.display = 'none';
			tip.style.display = 'none';
		};

		const colW = n > 1 ? plotW / (n - 1) : plotW;
		for (let i = 0; i < n; i++) {
			const cx = xAt(i);
			const rx = Math.max(padL, cx - colW / 2);
			const rw = Math.min(W - padR, cx + colW / 2) - rx;
			const hit = svgEl('rect', {
				'x': rx.toFixed(1), 'y': padT,
				'width': Math.max(4, rw).toFixed(1), 'height': plotH,
				'fill': 'transparent',
				'style': 'cursor:crosshair'
			});
			hit.addEventListener('mouseenter', () => showTip(i));
			hit.addEventListener('click', () => showTip(i));
			svg.appendChild(hit);
		}
		svg.addEventListener('mouseleave', hideTip);

		this.chartSvgWrap.replaceChildren(svg);
		hideTip();
	},

	renderRankings() {
		const st = this.store || {};
		const bucket = this.scope === 'today'
			? ((st.today && st.today.ranks) || {})
			: (st.total || {});
		const map = bucket[this.dim] || {};
		const q = String(this.rankFilter || '').trim().toLowerCase();

		const items = Object.keys(map).map((name) => {
			const v = map[name] || [0, 0, 0];
			const up = +v[0] || 0;
			const down = +v[1] || 0;
			return { name: name, up: up, down: down, total: up + down, conns: +v[2] || 0 };
		}).filter((it) => !q || it.name.toLowerCase().indexOf(q) > -1)
			.sort((a, b) => b.total - a.total || b.conns - a.conns);

		const frag = document.createDocumentFragment();
		if (items.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' }, _('No traffic recorded yet.')));
			this.rankList.replaceChildren(frag);
			return;
		}

		const topMax = items[0].total || 1;
		const mono = this.dim === 'host' || this.dim === 'device';
		items.slice(0, 60).forEach((it, idx) => {
			const pct = Math.max(1.5, Math.min(100, (it.total / topMax) * 100));
			frag.appendChild(E('div', { 'class': 'cc-rank-row' }, [
				E('div', { 'class': 'cc-rank-head' }, [
					E('div', { 'class': 'cc-rank-name-wrap' }, [
						E('span', { 'class': 'cc-rank-idx' }, '#' + (idx + 1)),
						E('span', { 'class': mono ? 'cc-mono-host' : 'cc-rank-name', 'title': it.name }, it.name),
						E('span', { 'class': 'cc-chip cc-chip-subtle' }, _('%d conn').format(it.conns))
					]),
					E('div', { 'class': 'cc-rank-stats' }, [
						E('span', { 'class': 'cc-sub-text' }, '↑ ' + cc.bytes(it.up) + ' · ↓ ' + cc.bytes(it.down)),
						E('span', { 'class': 'cc-rank-total' }, cc.bytes(it.total))
					])
				]),
				E('div', { 'class': 'cc-rank-bar' }, [
					E('div', { 'class': 'cc-rank-fill', 'style': 'width:' + pct.toFixed(1) + '%' })
				])
			]));
		});
		this.rankList.replaceChildren(frag);
	},

	renderAll() {
		const pts = this.buildSeries();
		let sumUp = 0, sumDown = 0, sumConns = 0;
		pts.forEach((p) => {
			sumUp += p.up;
			sumDown += p.down;
			sumConns += p.conns;
		});
		this.mUp.textContent = '↑ ' + cc.bytes(sumUp);
		this.mDown.textContent = '↓ ' + cc.bytes(sumDown);
		this.mTotal.textContent = cc.bytes(sumUp + sumDown);
		this.mConns.textContent = String(sumConns);
		this.updatedEl.textContent = (this.store && this.store.updated)
			? _('Updated: %s').format(cc.date(this.store.updated))
			: _('No statistics yet');

		this.renderChart(pts);
		this.renderRankings();
	},

	refresh() {
		return loadStore().then((d) => {
			this.store = d;
			this.renderAll();
		}).catch(() => {});
	},

	confirmClear() {
		ui.showModal(_('Clear traffic statistics'), [
			E('p', {}, _('This will erase all saved hourly, daily and ranking traffic data.')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', {
					'class': 'cbi-button cbi-button-negative',
					'click': () => {
						ui.hideModal();
						cc.notify(cc.exec(['traffic_clear']).then(() => this.refresh()), _('Traffic statistics cleared'));
					}
				}, _('Clear'))
			])
		]);
	},

	render(data) {
		const head = cc.heading(_('Traffic statistics'));
		this.store = data[1] || null;
		this.range = '24h';
		this.scope = 'today';
		this.dim = 'host';
		this.rankFilter = '';

		const statsEnabled = uci.get('clash-caesar', 'main', 'traffic_stats') !== '0';
		const disabledWarn = !statsEnabled ? E('div', { 'class': 'alert-message warning', 'style': 'margin-bottom:14px' },
			_('Traffic statistics collection is disabled in Settings. Enable it to record historical traffic.')) : null;

		// Range segmented buttons
		const rangeBtns = {};
		const rangeLabels = [['24h', _('24 hours')], ['7d', _('7 days')], ['30d', _('30 days')]];
		const rangeSeg = E('div', { 'class': 'cc-segmented' }, rangeLabels.map((item) => {
			const b = E('button', {
				'type': 'button',
				'class': 'cc-segmented-btn' + (item[0] === this.range ? ' is-active' : '')
			}, item[1]);
			b.addEventListener('click', () => {
				this.range = item[0];
				Object.keys(rangeBtns).forEach((k) => rangeBtns[k].classList.toggle('is-active', k === item[0]));
				this.renderAll();
			});
			rangeBtns[item[0]] = b;
			return b;
		}));

		this.updatedEl = E('span', { 'class': 'cc-sub-text' }, '');
		const refreshBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Refresh'));
		refreshBtn.addEventListener('click', ui.createHandlerFn(this, () => this.refresh()));
		const clearBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-negative' }, _('Clear'));
		clearBtn.addEventListener('click', () => this.confirmClear());

		this.mUp = E('div', { 'class': 'cc-metric-val' }, '-');
		this.mDown = E('div', { 'class': 'cc-metric-val' }, '-');
		this.mTotal = E('div', { 'class': 'cc-metric-val' }, '-');
		this.mConns = E('div', { 'class': 'cc-metric-val' }, '-');

		this.chartSvgWrap = E('div', { 'class': 'cc-chart-svg-wrap' });
		this.chartTip = E('div', { 'class': 'cc-chart-tip', 'style': 'display:none' });

		// Ranking controls
		const scopeBtns = {};
		const scopeSeg = E('div', { 'class': 'cc-segmented' }, [
			['today', _('Today')],
			['total', _('All time')]
		].map((item) => {
			const b = E('button', {
				'type': 'button',
				'class': 'cc-segmented-btn' + (item[0] === this.scope ? ' is-active' : '')
			}, item[1]);
			b.addEventListener('click', () => {
				this.scope = item[0];
				Object.keys(scopeBtns).forEach((k) => scopeBtns[k].classList.toggle('is-active', k === item[0]));
				this.renderRankings();
			});
			scopeBtns[item[0]] = b;
			return b;
		}));

		const dimBtns = {};
		const dimSeg = E('div', { 'class': 'cc-segmented' }, [
			['host', _('Host')],
			['proxy', _('Proxy')],
			['rule', _('Rule')],
			['device', _('Device')]
		].map((item) => {
			const b = E('button', {
				'type': 'button',
				'class': 'cc-segmented-btn' + (item[0] === this.dim ? ' is-active' : '')
			}, item[1]);
			b.addEventListener('click', () => {
				this.dim = item[0];
				Object.keys(dimBtns).forEach((k) => dimBtns[k].classList.toggle('is-active', k === item[0]));
				this.renderRankings();
			});
			dimBtns[item[0]] = b;
			return b;
		}));

		const rankInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'flex:1;min-width:160px',
			'placeholder': _('Filter rankings…')
		});
		rankInput.addEventListener('input', () => {
			this.rankFilter = rankInput.value;
			this.renderRankings();
		});
		this.rankList = E('div', { 'class': 'cc-list-box' });

		this.renderAll();
		poll.add(() => this.refresh(), 10);

		return E('div', {}, [
			head,
			disabledWarn,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-bar-row' }, [
					rangeSeg,
					E('div', { 'style': 'margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
						this.updatedEl, refreshBtn, clearBtn
					])
				]),
				E('div', { 'class': 'cc-traffic-grid', 'style': 'margin-top:0' }, [
					E('div', { 'class': 'cc-metric-box' }, [E('div', { 'class': 'cc-metric-label' }, _('Download')), this.mDown]),
					E('div', { 'class': 'cc-metric-box' }, [E('div', { 'class': 'cc-metric-label' }, _('Upload')), this.mUp]),
					E('div', { 'class': 'cc-metric-box' }, [E('div', { 'class': 'cc-metric-label' }, _('Total traffic')), this.mTotal]),
					E('div', { 'class': 'cc-metric-box' }, [E('div', { 'class': 'cc-metric-label' }, _('Connections')), this.mConns])
				]),
				E('div', { 'class': 'cc-chart-head' }, [
					E('h3', { 'style': 'margin:0 !important' }, _('Traffic trend')),
					E('div', { 'class': 'cc-chart-legend' }, [
						E('span', { 'class': 'cc-legend-item' }, [E('span', { 'class': 'cc-dot-down' }), _('Download')]),
						E('span', { 'class': 'cc-legend-item' }, [E('span', { 'class': 'cc-dot-up' }), _('Upload')])
					])
				]),
				E('div', { 'class': 'cc-chart-wrap' }, [this.chartSvgWrap, this.chartTip])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-sec-head' }, [
					E('h3', {}, _('Traffic rankings')),
					scopeSeg
				]),
				E('div', { 'class': 'cc-bar-row' }, [dimSeg, rankInput]),
				this.rankList
			])
		].filter(Boolean));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
