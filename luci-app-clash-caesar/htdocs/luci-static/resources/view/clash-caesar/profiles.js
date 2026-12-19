'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require tools.clash_caesar as cc';

const UPLOAD = '/tmp/clash-caesar-upload.yaml';
// Not a /.../ literal: the SDK's jsmin reads the // in it as a comment after =>.
const HTTP_URL = new RegExp('^https?://');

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
		});
	},

	render(data) {
		this.st = data[1] || {};
		const m = new form.Map('clash-caesar', _('Profiles'),
			_('Subscriptions are downloaded as Clash YAML. A template replaces proxy-groups, rules, rule-providers and sub-rules, like the Clash Caesar desktop app. Save & Apply a new entry before updating it.'));

		let s = m.section(form.NamedSection, 'main', 'caesar', _('Active profile'));
		let o = s.option(form.ListValue, 'profile', _('Profile'));
		o.value('', _('-- none --'));
		uci.sections('clash-caesar', 'profile').forEach((p) => o.value(p['.name'], p.name || p['.name']));

		o = s.option(form.ListValue, 'template', _('Default template'));
		cc.templateChoices(o);
		o.default = 'cn';

		o = s.option(form.Flag, 'template_override', _('Template overrides other settings'),
			_('Take every setting from the template, keeping only proxies and proxy-providers from the subscription. Ports, DNS and the controller are always set by this plugin.'));

		s = m.section(form.GridSection, 'profile', _('Subscriptions'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.nodescriptions = true;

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

		o = s.option(form.ListValue, 'template', _('Template'));
		o.value('', _('Default'));
		cc.templateChoices(o);
		o.textvalue = (sid) => { const v = uci.get('clash-caesar', sid, 'template') || ''; return v ? (o.keylist.indexOf(v) > -1 ? o.vallist[o.keylist.indexOf(v)] : v) : _('Default'); };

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
			_('A template is a Clash YAML with proxy-groups and rules. Groups marked include-all or include-all-proxies receive every node.'));
		s.addremove = true;
		s.anonymous = true;
		s.nodescriptions = true;

		o = s.option(form.Value, 'name', _('Name'));
		o.rmempty = false;
		o = s.option(form.Value, 'url', _('URL'));
		o.rmempty = false;
		o.validate = (sid, v) => HTTP_URL.test(v || '') || _('Must start with http:// or https://');
		o.modalonly = true;

		o = s.option(form.DummyValue, '_info', _('Status'));
		o.modalonly = false;
		o.cfgvalue = (sid) => this.fileInfo('templates', sid);

		o = s.option(form.Button, '_update', _('Download'));
		o.modalonly = false;
		o.editable = true;
		o.inputtitle = _('Update');
		o.inputstyle = 'action';
		o.onclick = (ev, sid) => cc.notify(cc.job('template', ['update_template', sid]), _('Template updated'))
			.then(() => this.afterJob('templates', sid), () => this.afterJob('templates', sid));

		return m.render().then((n) => cc.branded(n));
	}
});
