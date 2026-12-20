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
			'class': 'cbi-input-textarea cc-log-area',
			'readonly': '',
			'wrap': 'off'
		}, text || _('No log entries yet.'));
		poll.add(() => cc.exec(['log', '300']).then((t) => {
			const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
			box.value = t || _('No log entries yet.');
			if (atEnd)
				box.scrollTop = box.scrollHeight;
		}).catch(() => {}), 5);
		window.setTimeout(() => { box.scrollTop = box.scrollHeight; }, 0);
		return E('div', {}, [
			cc.heading(_('Log')),
			E('div', { 'class': 'cbi-section' }, [box])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
