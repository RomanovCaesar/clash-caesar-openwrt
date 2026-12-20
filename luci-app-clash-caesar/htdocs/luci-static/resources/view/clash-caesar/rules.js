'use strict';
'require view';
'require ui';
'require tools.clash_caesar as cc';

// Routing rules viewer & live enable/disable toggle, modeled on Clash Caesar desktop.
// Kept free of regex literals and template strings for OpenWrt SDK jsmin.

const PAGE_STEP = 200;

function formatRelTime(iso) {
	if (!iso)
		return _('Never');
	const t = Date.parse(iso);
	if (!t || t <= 0 || isNaN(t))
		return _('Never');
	const diff = Math.max(0, Math.floor((Date.now() - t) / 1000));
	if (diff < 60)
		return _('just now');
	if (diff < 3600)
		return _('%d min ago').format(Math.floor(diff / 60));
	if (diff < 86400)
		return _('%d hr ago').format(Math.floor(diff / 3600));
	return _('%d d ago').format(Math.floor(diff / 86400));
}

return view.extend({
	load() {
		return cc.api('GET', '/rules').catch((e) => ({ error: e.message }));
	},

	toggleRule(rule, enabled, inputEl, cardEl) {
		const idx = rule.index;
		const body = {};
		body[String(idx)] = !enabled;
		cardEl.classList.toggle('is-disabled', !enabled);
		return cc.api('PATCH', '/rules/disable', body).then(() => {
			if (!rule.extra)
				rule.extra = {};
			rule.extra.disabled = !enabled;
		}, (e) => {
			inputEl.checked = !enabled;
			cardEl.classList.toggle('is-disabled', enabled);
			ui.addNotification(null, E('p', e.message), 'danger');
		});
	},

	renderRules() {
		const q = String(this.filter || '').trim().toLowerCase();
		const filtered = !q ? this.rules : this.rules.filter((r) => {
			const hay = [r.type, r.payload, r.proxy].join(' ').toLowerCase();
			return hay.indexOf(q) > -1;
		});

		this.countEl.textContent = _('%d rules').format(filtered.length);
		const frag = document.createDocumentFragment();
		if (filtered.length === 0) {
			frag.appendChild(E('div', { 'class': 'cc-empty' }, _('No matching rules')));
			this.listEl.replaceChildren(frag);
			this.moreWrap.style.display = 'none';
			return;
		}

		const slice = filtered.slice(0, this.limit);
		slice.forEach((r) => {
			const ex = r.extra;
			const disabled = Boolean(ex && ex.disabled);
			const hit = ex ? (+ex.hitCount || 0) : 0;
			const miss = ex ? (+ex.missCount || 0) : 0;
			const total = hit + miss;
			const rate = total > 0 ? ((hit / total) * 100).toFixed(1) + '%' : '';

			const card = E('div', { 'class': 'cc-list-row' + (disabled ? ' is-disabled' : '') });
			const toggle = ex ? E('input', {
				'type': 'checkbox',
				'class': 'cc-switch-input',
				'title': _('Enable / disable rule')
			}) : null;
			if (toggle) {
				toggle.checked = !disabled;
				toggle.addEventListener('change', () => this.toggleRule(r, toggle.checked, toggle, card));
			}

			const rightItems = [];
			if (ex) {
				rightItems.push(E('span', { 'class': 'cc-sub-text' }, formatRelTime(ex.hitAt || ex.missAt)));
				rightItems.push(E('span', { 'class': 'cc-chip cc-chip-subtle' }, hit + '/' + total));
				if (rate)
					rightItems.push(E('span', { 'class': 'cc-chip cc-chip-primary' }, rate));
			}
			if (r.size && r.size > 0)
				rightItems.push(E('span', { 'class': 'cc-chip' }, _('%d entries').format(r.size)));
			if (toggle)
				rightItems.push(E('label', { 'class': 'cc-switch' }, [toggle, E('span', { 'class': 'cc-switch-track' })]));

			card.appendChild(E('div', { 'class': 'cc-list-main' }, [
				E('div', { 'class': 'cc-list-title' }, [
					E('span', { 'class': 'cc-mono-host', 'title': r.payload || r.type }, r.payload || r.type)
				]),
				E('div', { 'class': 'cc-list-sub' }, [
					E('span', { 'class': 'cc-chip' }, r.type || '-'),
					E('span', { 'class': 'cc-chip cc-chip-primary' }, r.proxy || '-')
				])
			]));
			card.appendChild(E('div', { 'class': 'cc-list-side' }, rightItems));
			frag.appendChild(card);
		});

		this.listEl.replaceChildren(frag);
		if (filtered.length > this.limit) {
			this.moreBtn.textContent = _('Show more (%d remaining)').format(filtered.length - this.limit);
			this.moreWrap.style.display = '';
		}
		else {
			this.moreWrap.style.display = 'none';
		}
	},

	reload() {
		return cc.api('GET', '/rules').then((d) => {
			this.rules = (d && Array.isArray(d.rules)) ? d.rules.map((r, i) => Object.assign({ index: i }, r)) : [];
			this.renderRules();
		}).catch((e) => ui.addNotification(null, E('p', e.message), 'danger'));
	},

	render(data) {
		const head = cc.heading(_('Rules'));
		if (data && data.error) {
			return E('div', {}, [
				head,
				E('div', { 'class': 'alert-message warning' },
					cc.httpsBlocked()
						? _('LuCI is open over HTTPS but the core controller is plain HTTP, so the browser blocks it. Open LuCI over HTTP.')
						: _('Cannot reach the core controller (%s). Is Clash Caesar running?').format(data.error))
			]);
		}

		this.rules = (data && Array.isArray(data.rules)) ? data.rules.map((r, i) => Object.assign({ index: i }, r)) : [];
		this.filter = '';
		this.limit = PAGE_STEP;

		const filterInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'flex:1;min-width:200px',
			'placeholder': _('Filter by domain, type or target group…')
		});
		filterInput.addEventListener('input', () => {
			this.filter = filterInput.value;
			this.limit = PAGE_STEP;
			this.renderRules();
		});

		this.countEl = E('span', { 'class': 'cc-chip cc-chip-subtle' }, '');
		const refreshBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Refresh'));
		refreshBtn.addEventListener('click', ui.createHandlerFn(this, () => this.reload()));

		this.listEl = E('div', { 'class': 'cc-list-box' });
		this.moreBtn = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('Show more'));
		this.moreBtn.addEventListener('click', () => {
			this.limit += PAGE_STEP;
			this.renderRules();
		});
		this.moreWrap = E('div', { 'style': 'text-align:center;margin-top:12px;display:none' }, [this.moreBtn]);

		this.renderRules();

		return E('div', {}, [
			head,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cc-bar-row' }, [filterInput, this.countEl, refreshBtn]),
				this.listEl,
				this.moreWrap
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
