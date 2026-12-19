'use strict';
'require view';
'require poll';
'require tools.clash_caesar as cc';

return view.extend({
	load() {
		return cc.exec(['log', '300']).catch((e) => e.message);
	},

	render(text) {
		const box = E('textarea', {
			'readonly': '',
			'wrap': 'off',
			'style': 'width:100%;height:36em;font-family:monospace;font-size:12px'
		}, text || _('No log entries yet.'));
		poll.add(() => cc.exec(['log', '300']).then((t) => {
			const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
			box.value = t || _('No log entries yet.');
			if (atEnd)
				box.scrollTop = box.scrollHeight;
		}).catch(() => {}), 5);
		window.setTimeout(() => { box.scrollTop = box.scrollHeight; }, 0);
		return E('div', {}, [cc.heading(_('Log')), box]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
