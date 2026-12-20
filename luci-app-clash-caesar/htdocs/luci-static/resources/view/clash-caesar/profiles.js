'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require tools.clash_caesar as cc';
'require tools.clash_caesar_template as tpl';

const UPLOAD = '/tmp/clash-caesar-upload.yaml';
const TPL_UPLOAD = '/tmp/clash-caesar-template.yaml';
const TPL_RAW = '/var/run/clash-caesar/template.raw';
// Not a /.../ literal: the SDK's jsmin reads the // in it as a comment after =>.
const HTTP_URL = new RegExp('^https?://');

function stripExt(name) {
	return String(name || '').replace('.yaml', '').replace('.yml', '');
}

return view.extend({
	load() {
		return Promise.all([uci.load('clash-caesar'), cc.status().catch(() => ({}))]);
	},

	fileInfo(kind, sid) {
		const f = this.st[kind] && this.st[kind][sid];
		if (!f)
			return _('Not downloaded');
		const u = cc.userinfo(f.userinfo);
		return '%s · %s%s'.format(cc.date(f.mtime), cc.bytes(f.size), u ? ' · ' + u : '');
	},

	setCell(sid, text) {
		const cell = document.querySelector('.cbi-section-table-row[data-sid="%s"] [data-name="_info"]'.format(sid));
		if (cell)
			cell.textContent = text;
	},

	afterJob(kind, sid) {
		return cc.status().then((st) => {
			this.st = st;
			this.setCell(sid, this.fileInfo(kind, sid));
			if (kind === 'profiles') {
				const btn = document.querySelector('.cbi-section-table-row[data-sid="%s"] .cc-edit-profile-btn'.format(sid));
				if (btn)
					btn.disabled = !(this.st.profiles && this.st.profiles[sid]);
			}
		});
	},

	fail(e) {
		ui.addNotification(null, E('p', e.message), 'danger');
	},

	// Store a template on the router: an existing section, or 'new' with a name (and URL).
	storeTemplate(sid, content, name, url) {
		const args = sid === 'new' ? ['save_template', 'new', name].concat(url ? [url] : []) : ['save_template', sid];
		return cc.writeFile(TPL_UPLOAD, content).then(() => cc.exec(args));
	},

	// Import dialog, as in the desktop app: show what cleaning removed, ask for a name, save.
	importDialog(load, name, url) {
		const nameEl = E('input', { 'class': 'cbi-input-text', 'style': 'width:100%', 'value': name || '', 'maxlength': tpl.MAX_NAME });
		const info = E('p', {}, E('em', { 'class': 'spinning' }, _('Reading the template…')));
		const save = E('button', { 'class': 'btn cbi-button-action', 'disabled': true }, _('Save template'));
		let cleaned = null;
		ui.showModal(_('Import subscription template'), [
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Name')),
				E('div', { 'class': 'cbi-value-field' }, nameEl)
			]),
			info,
			E('div', { 'class': 'right' }, [E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ', save])
		]);
		save.addEventListener('click', ui.createHandlerFn(this, () => {
			let n;
			try {
				n = tpl.cleanName(nameEl.value);
			}
			catch (e) {
				return this.fail(e);
			}
			return this.storeTemplate('new', cleaned.content, n, url).then(() => {
				ui.hideModal();
				window.location.reload();
			}, (e) => this.fail(e));
		}));
		return Promise.resolve().then(load).then((raw) => tpl.clean(raw)).then((r) => {
			cleaned = r;
			info.textContent = tpl.statsText(r.stats);
			save.disabled = false;
		}, (e) => {
			info.replaceChildren(E('span', { 'style': 'color:var(--cc-danger)' }, _('Import failed: %s').format(e.message)));
		});
	},

	fromUrl(url) {
		url = (url || '').trim();
		if (!HTTP_URL.test(url))
			return this.fail(new Error(_('Must start with http:// or https://')));
		let base = '';
		try {
			base = decodeURIComponent(url.split('?')[0].split('#')[0].split('/').pop() || '');
		}
		catch (e) {}
		return this.importDialog(() => cc.job('template', ['fetch_template', url]).then(() => cc.readFile(TPL_RAW)),
			stripExt(base) || _('Template'), url);
	},

	fromFile() {
		const input = E('input', { 'type': 'file', 'accept': '.yaml,.yml,.txt', 'style': 'display:none' });
		input.addEventListener('change', () => {
			const file = input.files[0];
			input.remove();
			if (file)
				this.importDialog(() => file.text(), stripExt(file.name));
		});
		document.body.appendChild(input);
		input.click();
	},

	fromProfile() {
		const have = uci.sections('clash-caesar', 'profile').filter((p) => this.st.profiles && this.st.profiles[p['.name']]);
		if (!have.length)
			return this.fail(new Error(_('No subscription has been downloaded yet')));
		const sel = E('select', { 'class': 'cbi-input-select' }, have.map((p) => E('option', { 'value': p['.name'] }, p.name || p['.name'])));
		ui.showModal(_('Generate a template from a subscription'), [
			E('p', _('The nodes are removed; the groups and rules become the template.')),
			sel,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', { 'class': 'btn cbi-button-action', 'click': () => {
					const sid = sel.value;
					this.importDialog(() => cc.readFile('/etc/clash-caesar/profiles/' + sid + '.yaml'),
						uci.get('clash-caesar', sid, 'name') || sid);
				} }, _('Next'))
			])
		]);
	},

	// Download a template that came from a URL again, cleaned like an import.
	updateTemplate(sid) {
		const url = uci.get('clash-caesar', sid, 'url');
		return cc.job('template', ['fetch_template', url])
			.then(() => cc.readFile(TPL_RAW))
			.then((raw) => tpl.clean(raw))
			.then((r) => this.storeTemplate(sid, r.content).then(() => {
				ui.addNotification(null, E('p', [_('Template updated'), E('br'), tpl.statsText(r.stats)]), 'info');
			}))
			.catch((e) => this.fail(e))
			.then(() => this.afterJob('templates', sid));
	},

	// View the built-in template, or edit an imported one (saved as written, after checking).
	contentDialog(sid, variant) {
		const builtin = sid === 'builtin';
		const path = builtin ? '/usr/share/clash-caesar/templates/' + variant + '.yaml' : '/etc/clash-caesar/templates/' + sid + '.yaml';
		const title = builtin ? _('View template: %s').format(_('Built-in template') + ' (' + variant + ')')
			: _('Edit template: %s').format(uci.get('clash-caesar', sid, 'name') || sid);
		const area = E('textarea', {
			'class': 'cbi-input-textarea', 'spellcheck': 'false', 'wrap': 'off', 'readonly': builtin ? true : null,
			'style': 'width:100%;height:60vh;font-family:monospace;font-size:12px'
		});
		const buttons = [E('button', { 'class': 'btn', 'click': ui.hideModal }, builtin ? _('Close') : _('Cancel'))];
		if (!builtin)
			buttons.push(' ', E('button', {
				'class': 'btn cbi-button-action',
				'click': ui.createHandlerFn(this, () => tpl.check(area.value).then((c) => this.storeTemplate(sid, c)).then(() => {
					ui.hideModal();
					ui.addNotification(null, E('p', _('Template saved')), 'info');
					return this.afterJob('templates', sid);
				}, (e) => this.fail(e)))
			}, _('Save')));
		ui.showModal(title, [area, E('div', { 'class': 'right' }, buttons)]);
		return cc.readFile(path).then((t) => { area.value = t; }, (e) => { area.value = '# ' + e.message; });
	},

	// Edit a downloaded subscription YAML directly on the router (preserves traffic/expire info).
	editProfileDialog(sid) {
		const name = uci.get('clash-caesar', sid, 'name') || sid;
		const path = '/etc/clash-caesar/profiles/' + sid + '.yaml';
		const area = E('textarea', {
			'class': 'cbi-input-textarea', 'spellcheck': 'false', 'wrap': 'off',
			'style': 'width:100%;height:60vh;font-family:monospace;font-size:12px'
		});
		const saveBtn = E('button', {
			'class': 'btn cbi-button-action',
			'click': ui.createHandlerFn(this, () => tpl.lib().then(() => {
				tpl.decode(area.value);
				return cc.writeFile(UPLOAD, area.value).then(() => cc.exec(['save_profile', sid]));
			}).then(() => {
				ui.hideModal();
				ui.addNotification(null, E('p', _('Profile saved')), 'info');
				return this.afterJob('profiles', sid);
			}, (e) => this.fail(e)))
		}, _('Save'));
		ui.showModal(_('Edit subscription: %s').format(name), [
			area,
			E('div', { 'class': 'right' }, [E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ', saveBtn])
		]);
		return cc.readFile(path).then((t) => { area.value = t; }, (e) => { area.value = '# ' + e.message; });
	},

	render(data) {
		this.st = data[1] || {};
		const view = this;
		const m = new form.Map('clash-caesar', _('Profiles'),
			_('Subscriptions are downloaded as Clash YAML. A template replaces proxy-groups, rules, rule-providers and sub-rules, like the Clash Caesar desktop app. Save & Apply a new entry before updating it.'));

		let s = m.section(form.NamedSection, 'main', 'caesar', _('Active profile'));
		let o = s.option(form.ListValue, 'profile', _('Profile'));
		o.value('', _('-- none --'));
		uci.sections('clash-caesar', 'profile').forEach((p) => o.value(p['.name'], p.name || p['.name']));

		o = s.option(form.Flag, 'template_enabled', _('Enable subscription templates'),
			_('Replace the proxy groups and rules of a subscription with those of a template, keeping its nodes. The subscription file is never changed: turn this off to run it as written.'));

		const tplOpt = o = s.option(form.ListValue, 'template', _('Default template'),
			_('Used by every subscription that has no template of its own. A subscription can pick another template, or none, in its settings.'));
		cc.templateChoices(o);
		o.default = 'builtin';
		o.depends('template_enabled', '1');
		o.retain = true;

		const variantOpt = o = s.option(form.ListValue, 'template_variant', _('Built-in template region'));
		cc.VARIANTS.forEach((v) => o.value(v[0], v[1]));
		o.default = 'cn';
		o.depends('template_enabled', '1');
		o.retain = true;

		o = s.option(form.Button, '_view_builtin', _('Built-in template'));
		o.inputtitle = _('View');
		o.inputstyle = 'neutral';
		o.depends('template_enabled', '1');
		o.onclick = () => this.contentDialog('builtin', variantOpt.formvalue('main') || 'cn');

		o = s.option(form.Flag, 'template_override', _('Template overrides other settings'),
			_('Take every setting from the template, keeping only proxies and proxy-providers from the subscription. Ports, DNS and the controller are always set by this plugin.'));
		o.depends('template_enabled', '1');
		o.retain = true;

		s = m.section(form.GridSection, 'profile', _('Subscriptions'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.nodescriptions = true;

		s.renderRowActions = function(sid) {
			const td = form.GridSection.prototype.renderRowActions.call(this, sid);
			const box = td.querySelector('div') || td;
			const hasFile = Boolean(view.st.profiles && view.st.profiles[sid]);
			const editBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral cc-edit-profile-btn',
				'disabled': hasFile ? null : true,
				'click': ui.createHandlerFn(view, 'editProfileDialog', sid)
			}, _('Edit content'));
			box.insertBefore(editBtn, box.firstChild);
			return td;
		};

		o = s.option(form.Value, 'name', _('Name'));
		o.rmempty = false;

		o = s.option(form.ListValue, 'type', _('Type'));
		o.value('url', _('Subscription URL'));
		o.value('file', _('Uploaded file'));
		o.default = 'url';
		o.textvalue = (sid) => uci.get('clash-caesar', sid, 'type') === 'file' ? _('Uploaded file') : _('Subscription URL');

		o = s.option(form.Value, 'url', _('URL'));
		o.depends('type', 'url');
		o.modalonly = true;
		o.validate = (sid, v) => !v || HTTP_URL.test(v) || _('Must start with http:// or https://');

		o = s.option(form.ListValue, 'template', _('Template'), _('Only used while subscription templates are enabled.'));
		o.value('', _('Default'));
		cc.templateChoices(o);
		o.textvalue = (sid) => cc.templateLabel(uci.get('clash-caesar', sid, 'template'));

		o = s.option(form.Value, 'auto_update', _('Auto update (hours)'), _('0 turns it off.'));
		o.datatype = 'uinteger';
		o.default = '24';
		o.depends('type', 'url');
		o.modalonly = true;

		o = s.option(form.Flag, 'via_proxy', _('Update through the proxy'));
		o.depends('type', 'url');
		o.modalonly = true;

		o = s.option(form.DummyValue, '_info', _('Status'));
		o.modalonly = false;
		o.cfgvalue = (sid) => this.fileInfo('profiles', sid);

		o = s.option(form.Button, '_update', _('Download'));
		o.modalonly = false;
		o.editable = true;
		o.inputtitle = (sid) => uci.get('clash-caesar', sid, 'type') === 'file' ? _('Upload') : _('Update');
		o.inputstyle = 'action';
		o.onclick = (ev, sid) => {
			const p = uci.get('clash-caesar', sid, 'type') === 'file'
				? ui.uploadFile(UPLOAD).then(() => cc.exec(['import_profile', sid]))
				: cc.job('profile', ['update_profile', sid], (log) => this.setCell(sid, log.split('\n').pop() || '…'));
			return cc.notify(p, _('Profile updated')).then(() => this.afterJob('profiles', sid), () => this.afterJob('profiles', sid));
		};

		s = m.section(form.GridSection, 'template', _('Custom templates'),
			_('A template is a Clash YAML with proxy-groups and rules. Importing removes the nodes and comments, and marks the groups that receive nodes with include-all-proxies.'));
		s.addremove = true;
		s.anonymous = true;
		s.nodescriptions = true;

		// Imports replace the plain Add button: a template needs content before it exists.
		s.renderSectionAdd = () => {
			const urlEl = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': _('Template URL'), 'style': 'min-width:18em' });
			return E('div', { 'class': 'cbi-section-create', 'style': 'display:flex;flex-wrap:wrap;gap:.5em;align-items:center' }, [
				urlEl,
				E('button', { 'class': 'cbi-button cbi-button-add', 'click': ui.createHandlerFn(this, () => this.fromUrl(urlEl.value)) }, _('Import')),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'click': () => this.fromFile() }, _('Import from file')),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'click': () => this.fromProfile() }, _('Generate from subscription'))
			]);
		};

		// A deleted default template falls back to the built-in one, as in the desktop app.
		s.handleRemove = function(sid, ev) {
			if (uci.get('clash-caesar', 'main', 'template') === sid)
				uci.set('clash-caesar', 'main', 'template', 'builtin');
			return form.GridSection.prototype.handleRemove.call(this, sid, ev);
		};

		s.renderRowActions = function(sid) {
			// The section's own dialog edits name and URL: "Rename", as in the desktop app's menu.
			const td = form.TableSection.prototype.renderRowActions.call(this, sid, _('Rename'));
			const box = td.querySelector('div') || td;
			const btns = [];
			if (uci.get('clash-caesar', sid, 'url'))
				btns.push(E('button', { 'class': 'btn cbi-button cbi-button-action', 'click': ui.createHandlerFn(view, 'updateTemplate', sid) }, _('Update')));
			btns.push(E('button', { 'class': 'btn cbi-button cbi-button-neutral', 'click': ui.createHandlerFn(view, 'contentDialog', sid) }, _('Edit content')));
			btns.push(E('button', {
				'class': 'btn cbi-button cbi-button-neutral',
				'title': _('Use it for every subscription that has no template of its own'),
				'click': () => {
					const w = tplOpt.getUIElement('main');
					if (w)
						w.setValue(sid);
					ui.addNotification(null, E('p', _('Set as the default template. Save & Apply to use it.')), 'info');
				}
			}, _('Set as default')));
			btns.reverse().forEach((b) => box.insertBefore(b, box.firstChild));
			return td;
		};

		o = s.option(form.Value, 'name', _('Name'));
		o.rmempty = false;
		o.validate = (sid, v) => {
			try {
				tpl.cleanName(v);
				return true;
			}
			catch (e) {
				return e.message;
			}
		};

		o = s.option(form.Value, 'url', _('Source'), _('Optional. A template imported from a URL can be downloaded again with Update.'));
		o.validate = (sid, v) => !v || HTTP_URL.test(v) || _('Must start with http:// or https://');
		o.textvalue = (sid) => {
			const u = uci.get('clash-caesar', sid, 'url');
			return u ? (u.split('/')[2] || u) : _('Local');
		};

		o = s.option(form.DummyValue, '_info', _('Status'));
		o.modalonly = false;
		o.cfgvalue = (sid) => this.fileInfo('templates', sid);

		return m.render().then((n) => cc.branded(n));
	}
});
