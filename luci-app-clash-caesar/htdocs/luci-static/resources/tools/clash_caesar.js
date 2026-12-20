'use strict';
'require baseclass';
'require fs';
'require uci';
'require ui';
'require request';

const HELPER = '/usr/share/clash-caesar/caesar.sh';

return baseclass.extend({
	exec(args) {
		return fs.exec(HELPER, args).then((res) => {
			if (res.code !== 0)
				throw new Error((res.stderr || res.stdout || '').trim() || _('Command failed (%d)').format(res.code));
			return res.stdout || '';
		});
	},

	execJSON(args) {
		return this.exec(args).then((out) => JSON.parse(out));
	},

	status() {
		return this.execJSON(['status']);
	},

	// Long work (downloads) runs in the background on the router; this polls until it ends.
	job(name, args, onLog) {
		return this.exec(['job', name].concat(args)).then(() => new Promise((resolve, reject) => {
			const tick = () => this.execJSON(['job_status', name]).then((st) => {
				if (onLog)
					onLog(st.log || '');
				if (st.running)
					return window.setTimeout(tick, 1500);
				if (st.rc === 0)
					resolve(st.log || '');
				else
					reject(new Error((st.log || '').trim().split('\n').pop() || _('Failed')));
			}).catch(reject);
			window.setTimeout(tick, 1000);
		}));
	},

	notify(promise, done) {
		return promise.then((out) => {
			ui.addNotification(null, E('p', done || _('Done')), 'info');
			return out;
		}, (err) => {
			ui.addNotification(null, E('p', err.message), 'danger');
			throw err;
		});
	},

	theme(wide) {
		if (!document.getElementById('cc-md3-css')) {
			document.head.appendChild(E('link', {
				'id': 'cc-md3-css',
				'rel': 'stylesheet',
				'href': L.resource('clash-caesar/caesar.css')
			}));
		}
		document.body.classList.add('cc-md3-page');
		document.body.classList.toggle('cc-md3-wide', Boolean(wide));
	},

	// Page heading with the Clash Caesar logo in front.
	heading(text, wide) {
		this.theme(wide);
		return this.brand(E('h2', {}, text));
	},

	brand(h) {
		if (h && !h.querySelector('.cc-logo')) {
			h.style.display = 'flex';
			h.style.alignItems = 'center';
			h.style.gap = '.45em';
			h.insertBefore(E('img', {
				'class': 'cc-logo', 'src': L.resource('clash-caesar/logo.png'), 'alt': '',
				'width': 30, 'height': 30, 'style': 'flex:none;border-radius:7px'
			}), h.firstChild);
		}
		return h;
	},

	// For form.Map pages, whose heading the Map renders.
	branded(node) {
		this.theme(false);
		this.brand(node.querySelector('h2'));
		return node;
	},

	// The core's REST controller, reached straight from the browser.
	controller() {
		return uci.load('clash-caesar').then(() => ({
			base: 'http://%s:%s'.format(window.location.hostname, uci.get('clash-caesar', 'main', 'controller_port') || '9090'),
			secret: uci.get('clash-caesar', 'main', 'secret') || ''
		}));
	},

	httpsBlocked() {
		return window.location.protocol === 'https:';
	},

	api(method, path, body) {
		return this.controller().then((c) => fetch(c.base + path, {
			method: method,
			headers: Object.assign({ 'Authorization': 'Bearer ' + c.secret },
				body ? { 'Content-Type': 'application/json' } : {}),
			body: body ? JSON.stringify(body) : null
		})).then((res) => {
			if (!res.ok)
				return res.text().then((t) => { throw new Error(t || res.statusText); });
			return res.status === 204 ? null : res.json().catch(() => null);
		});
	},

	VARIANTS: [['cn', _('China mainland')], ['ru', _('Russia')], ['ir', _('Iran')]],

	// Choices of a template select: the built-in template, imported ones, none.
	templateChoices(o) {
		o.value('builtin', _('Built-in template'));
		uci.sections('clash-caesar', 'template').forEach((t) => o.value(t['.name'], t.name || t['.name']));
		o.value('none', _('No template'));
	},

	// Readable name of a template value ('' = follow the default).
	templateLabel(v) {
		if (!v)
			return _('Default');
		if (v === 'none')
			return _('No template');
		if (v === 'builtin') {
			const r = this.VARIANTS.filter((x) => x[0] === (uci.get('clash-caesar', 'main', 'template_variant') || 'cn'))[0];
			return _('Built-in template') + (r ? ' (' + r[1] + ')' : '');
		}
		if (v === 'cn' || v === 'ru' || v === 'ir')
			return _('Built-in template') + ' (' + v + ')';
		return uci.get('clash-caesar', v, 'name') || v;
	},

	// Whole file from the router, past the ubus message size limit.
	readFile(path) {
		return fs.read_direct(path).then((t) => t == null ? '' : String(t));
	},

	// Text to a file on the router (the ACL names the paths).
	writeFile(path, text) {
		const data = new FormData();
		data.append('sessionid', L.env.sessionid);
		data.append('filename', path);
		data.append('filedata', new Blob([text], { type: 'application/octet-stream' }));
		return request.post(L.env.cgi_base + '/cgi-upload', data).then((res) => {
			const reply = res.json();
			if (L.isObject(reply) && reply.failure)
				throw new Error(_('Upload request failed: %s').format(reply.message));
		});
	},

	bytes(n) {
		const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
		let i = 0;
		n = +n || 0;
		while (n >= 1024 && i < u.length - 1) {
			n /= 1024;
			i++;
		}
		return (i ? n.toFixed(1) : n) + ' ' + u[i];
	},

	date(ts) {
		return ts ? new Date(ts * 1000).toLocaleString() : '-';
	},

	// "upload=1; download=2; total=3; expire=4" from the Subscription-Userinfo header.
	userinfo(s) {
		const r = {};
		(s || '').split(';').forEach((kv) => {
			const m = kv.trim().match(/^(\w+)=(\d+)/);
			if (m)
				r[m[1]] = +m[2];
		});
		if (r.total == null)
			return '';
		let t = _('%s of %s').format(this.bytes((r.upload || 0) + (r.download || 0)), this.bytes(r.total));
		if (r.expire)
			t += ' · ' + _('expires %s').format(new Date(r.expire * 1000).toLocaleDateString());
		return t;
	}
});
