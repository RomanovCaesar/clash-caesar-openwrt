'use strict';
'require view';
'require form';
'require ui';
'require uci';
'require tools.clash_caesar as cc';

return view.extend({
	load() {
		return Promise.all([uci.load('clash-caesar'), cc.status().catch(() => ({}))]);
	},

	coreWidget(st) {
		const out = E('div', { 'style': 'margin-top:.5em;white-space:pre-wrap' });
		const show = (t) => { out.textContent = t; };
		const label = st.core_exists ? (st.core_version || _('installed (unknown version)')) : _('Not installed');
		const check = E('button', { 'class': 'cbi-button' }, _('Check for updates'));
		const install = E('button', { 'class': 'cbi-button cbi-button-action' }, st.core_exists ? _('Update core') : _('Install core'));
		const upload = E('button', { 'class': 'cbi-button' }, _('Upload core file'));

		check.addEventListener('click', ui.createHandlerFn(this, () => {
			show(_('Checking…'));
			return cc.execJSON(['core_latest']).then((r) => show(r.tag === r.current
				? _('%s is the latest release.').format(r.tag)
				: _('Latest release: %s (installed: %s)').format(r.tag, r.current || '-')), (e) => show(e.message));
		}));
		install.addEventListener('click', ui.createHandlerFn(this, () => {
			if (!st.asset) {
				show(_('No Concord build is published for %s. Build one yourself and set the core path.').format(st.arch));
				return;
			}
			show(_('Downloading…'));
			return cc.job('core', ['core_update'], (log) => show(log))
				.then(() => { show(_('Installed. Reload the page to see the new version.')); },
					(e) => show(e.message));
		}));

		upload.addEventListener('click', ui.createHandlerFn(this, () =>
			ui.uploadFile('/tmp/clash-caesar-core').then(() => {
				show(_('Installing…'));
				return cc.exec(['core_install']);
			}).then(() => show(_('Installed. Reload the page to see the new version.')), (e) => show(e.message))));

		return E('div', {}, [
			E('div', {}, _('Installed: %s · Router: %s').format(label, st.arch || '?')),
			E('div', { 'style': 'margin-top:.5em' }, [check, ' ', install, ' ', upload]),
			out
		]);
	},

	geoWidget(st) {
		const out = E('div', { 'style': 'margin-top:.5em;white-space:pre-wrap' });
		const files = Object.keys(st.geo || {});
		const list = files.length
			? files.map((f) => '%s · %s · %s'.format(f, cc.date(st.geo[f].mtime), cc.bytes(st.geo[f].size))).join('\n')
			: _('Not downloaded yet: the profile\'s first start fetches what it needs.');
		const update = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Update geodata'));
		update.addEventListener('click', ui.createHandlerFn(this, () => {
			out.textContent = _('Downloading…');
			return cc.job('geo', ['geo_update'], (log) => { out.textContent = log; })
				.then((log) => { out.textContent = (log || '').trim() || _('Done'); },
					(e) => { out.textContent = e.message; });
		}));
		return E('div', {}, [
			E('div', { 'style': 'white-space:pre-wrap' }, list),
			E('div', { 'style': 'margin-top:.5em' }, [update]),
			out
		]);
	},

	tunWidget(st) {
		const out = E('div', { 'style': 'margin-top:.5em;white-space:pre-wrap' });
		if (st.tun_ready)
			return E('div', {}, _('kmod-tun is installed.'));
		const install = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Install kmod-tun'));
		install.addEventListener('click', ui.createHandlerFn(this, () => {
			out.textContent = _('Installing…');
			return cc.job('tun', ['install_tun'], (log) => { out.textContent = log; })
				.then(() => { out.textContent = _('kmod-tun is installed. Save & Apply to use TUN.'); },
					(e) => { out.textContent = e.message; });
		}));
		return E('div', {}, [
			E('div', {}, _('TUN needs the kernel module kmod-tun (about 64 KB), which is not installed.')),
			E('div', { 'style': 'margin-top:.5em' }, [install]),
			out
		]);
	},

	render(data) {
		const st = data[1] || {};
		const m = new form.Map('clash-caesar', _('Settings'));

		let s = m.section(form.NamedSection, 'main', 'caesar');
		s.tab('basic', _('Basic'));
		s.tab('ports', _('Ports'));
		s.tab('core', _('Core'));
		s.tab('geo', _('Location & privacy'));

		let o = s.taboption('basic', form.Flag, 'enabled', _('Enable'));
		o = s.taboption('basic', form.ListValue, 'mode', _('Mode'));
		o.value('rule', _('Rule'));
		o.value('global', _('Global'));
		o.value('direct', _('Direct'));
		o = s.taboption('basic', form.ListValue, 'log_level', _('Log level'));
		['silent', 'error', 'warning', 'info', 'debug'].forEach((l) => o.value(l));
		o.default = 'warning';
		s.taboption('basic', form.Flag, 'ipv6', _('IPv6'), _('Proxy IPv6 traffic and answer AAAA queries.'));
		o = s.taboption('basic', form.Flag, 'auto_close_connection', _('Auto-close connections on switch'),
			_('Automatically close active connections when switching proxy nodes so new traffic uses the selected node immediately.'));
		o.default = '1';
		o = s.taboption('basic', form.Value, 'delay_test_url', _('Latency test URL'),
			_('URL requested when testing proxy node latency.'));
		o.placeholder = 'https://www.gstatic.com/generate_204';
		o = s.taboption('basic', form.Value, 'delay_test_timeout', _('Latency test timeout (ms)'),
			_('Timeout in milliseconds for latency tests (500–60000).'));
		o.datatype = 'uinteger';
		o.placeholder = '5000';
		o = s.taboption('basic', form.Flag, 'traffic_stats', _('Collect traffic statistics'),
			_('Record hourly/daily traffic trends and host, proxy, rule and device rankings in the background.'));
		o.default = '1';
		o = s.taboption('basic', form.Value, 'memory_limit', _('Memory limit (MiB)'), _('Turns on the core\'s memory watchdog. Empty: off.'));
		o.datatype = 'uinteger';

		s.taboption('ports', form.Value, 'mixed_port', _('Mixed port'), _('HTTP and SOCKS5 for LAN devices.')).datatype = 'port';
		s.taboption('ports', form.Value, 'tproxy_port', _('TPROXY port')).datatype = 'port';
		s.taboption('ports', form.Value, 'dns_port', _('DNS port')).datatype = 'port';
		s.taboption('ports', form.Value, 'controller_port', _('Controller port'), _('Clash REST API, also usable by dashboards such as zashboard or metacubexd.')).datatype = 'port';
		o = s.taboption('ports', form.Value, 'secret', _('Controller secret'));
		o.password = true;

		o = s.taboption('core', form.DummyValue, '_core', _('Concord core'));
		o.render = () => E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Concord core')),
			E('div', { 'class': 'cbi-value-field' }, this.coreWidget(st))
		]);
		s.taboption('core', form.Value, 'core_path', _('Core path'), _('Put it on USB storage if flash is small; the core is about 30 MB.'));
		s.taboption('core', form.Value, 'core_repo', _('Release repository'), _('GitHub repository the core is downloaded from (owner/name).'));
		o = s.taboption('core', form.Value, 'download_proxy', _('Download proxy'),
			_('HTTP proxy for downloads while the core is stopped, e.g. http://192.168.1.2:7890. Needs curl. Use it, or upload the core file, when GitHub is blocked.'));
		o.placeholder = 'http://host:port';
		s.taboption('core', form.Value, 'home_dir', _('Data directory'), _('Geodata, provider caches and saved selections.'));

		o = s.taboption('core', form.DummyValue, '_geo', _('Geodata'));
		o.render = () => E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('Geodata')),
			E('div', { 'class': 'cbi-value-field' }, [
				this.geoWidget(st),
				E('div', { 'class': 'cbi-value-description' },
					_('GeoSite / GeoIP / ASN databases the profile uses, from MetaCubeX/meta-rules-dat: GitHub first, the jsDelivr mirror when GitHub fails.'))
			])
		]);
		o = s.taboption('core', form.Value, 'geo_update', _('Geodata update interval (days)'), _('0 turns automatic updates off.'));
		o.datatype = 'uinteger';
		o.placeholder = '7';

		o = s.taboption('geo', form.Flag, 'node_geo', _('Look up node exit locations'),
			_('Query ipinfo.io over HTTP through each node (and myip.ipip.net for mainland China provinces) to group nodes by country and mark them on the map. Selected nodes are never changed; results are cached for 24 hours.'));
		o.default = '1';
		o = s.taboption('geo', form.Flag, 'hide_exit_ip', _('Hide exit IP'),
			_('Only show the first two parts of exit IPs, e.g. 68.77.*.*, which is safer for screenshots.'));
		o.default = '1';
		o = s.taboption('geo', form.Value, 'ipinfo_token', _('ipinfo token'),
			_('Optional. Free token from ipinfo.io for a higher lookup quota when you have many nodes.'));
		o.password = true;
		o.placeholder = _('Optional');

		s = m.section(form.NamedSection, 'proxy', 'proxy', _('Transparent proxy'));
		s.tab('basic', _('Basic'));
		s.tab('advanced', _('Advanced'));
		s.taboption('basic', form.Flag, 'transparent', _('Enable'), _('nftables sends LAN traffic to the core, and dnsmasq forwards queries to the core.'));
		o = s.taboption('basic', form.ListValue, 'method', _('Method'),
			_('TPROXY: the kernel hands connections to the core, lightest on the CPU. TUN: traffic is routed through the core\'s virtual network card, for kernels without TPROXY or when UDP does not work well over TPROXY. Mixed: TCP by TPROXY, UDP by TUN.'));
		o.value('tproxy', 'TPROXY');
		o.value('tun', 'TUN');
		o.value('mixed', _('Mixed (TCP TPROXY, UDP TUN)'));
		o.default = 'tproxy';
		o = s.taboption('basic', form.DummyValue, '_tun', _('TUN module'));
		o.depends('method', 'tun');
		o.depends('method', 'mixed');
		o.cfgvalue = () => '';
		o.renderWidget = () => this.tunWidget(st);
		s.taboption('basic', form.Flag, 'udp', _('Proxy UDP'));
		s.taboption('basic', form.Flag, 'router_proxy', _('Proxy the router itself'));
		s.taboption('basic', form.Flag, 'dns_hijack', _('Hijack LAN DNS'), _('Redirect DNS sent to other servers back to dnsmasq.'));
		o = s.taboption('basic', form.DynamicList, 'lan_iface', _('LAN interfaces'));
		o.placeholder = 'br-lan';
		o = s.taboption('basic', form.DynamicList, 'bypass_src', _('Bypass source addresses'), _('Devices or subnets that skip the proxy.'));
		o.datatype = 'or(ipaddr,cidr)';
		o = s.taboption('basic', form.DynamicList, 'bypass_mac', _('Bypass MAC addresses'));
		o.datatype = 'macaddr';
		s.taboption('advanced', form.Value, 'fwmark', _('TPROXY mark')).placeholder = '0x162';
		s.taboption('advanced', form.Value, 'route_table', _('Route table')).datatype = 'uinteger';
		s.taboption('advanced', form.Value, 'routing_mark', _('Core outbound mark')).placeholder = '0x163';
		o = s.taboption('advanced', form.Value, 'tun_fwmark', _('TUN mark'));
		o.placeholder = '0x164';
		o.depends('method', 'tun');
		o.depends('method', 'mixed');
		o = s.taboption('advanced', form.Value, 'tun_table', _('TUN route table'));
		o.datatype = 'uinteger';
		o.placeholder = '164';
		o.depends('method', 'tun');
		o.depends('method', 'mixed');

		s = m.section(form.NamedSection, 'dns', 'dns', _('DNS'));
		o = s.option(form.ListValue, 'mode', _('Mode'));
		o.value('fake-ip', 'fake-ip');
		o.value('redir-host', 'redir-host');
		o = s.option(form.Value, 'fake_ip_range', _('Fake-IP range'));
		o.datatype = 'cidr4';
		o.depends('mode', 'fake-ip');
		s.option(form.Flag, 'respect_rules', _('Respect rules'), _('Send queries through the rules. Turn on when the nameservers are outside your country.'));
		s.option(form.DynamicList, 'default_nameserver', _('Bootstrap nameservers'), _('Plain IP servers used to resolve the names of the servers below.'));
		s.option(form.DynamicList, 'nameserver', _('Nameservers'));
		s.option(form.DynamicList, 'fallback', _('Fallback nameservers'));
		s.option(form.DynamicList, 'proxy_server_nameserver', _('Proxy server nameservers'));
		s.option(form.DynamicList, 'direct_nameserver', _('Direct nameservers'));
		o = s.option(form.DynamicList, 'fake_ip_filter', _('Fake-IP filter'));
		o.depends('mode', 'fake-ip');

		s = m.section(form.NamedSection, 'sniffer', 'sniffer', _('Domain sniffing'),
			_('Recover real domains from HTTP, TLS and QUIC traffic. Useful in redir-host mode or for direct IP connections.'));
		o = s.option(form.Flag, 'enable', _('Enable domain sniffing'));
		o.default = '0';
		o = s.option(form.Flag, 'override_destination', _('Override destination'),
			_('Replace the target IP with the sniffed domain for routing and outbound connections.'));
		o.default = '1';
		o.depends('enable', '1');
		o = s.option(form.Flag, 'force_dns_mapping', _('Force DNS mapping'),
			_('Enable sniffing for traffic matched by DNS mapping.'));
		o.default = '1';
		o.depends('enable', '1');
		o = s.option(form.Flag, 'parse_pure_ip', _('Parse pure IP'),
			_('Enable sniffing for connections initiated directly by IP address.'));
		o.default = '1';
		o.depends('enable', '1');
		o = s.option(form.Value, 'http_ports', _('HTTP ports'), _('Comma-separated ports or ranges, e.g. 80, 8080-8880. Leave empty to disable HTTP sniffing.'));
		o.placeholder = '80, 8080-8880';
		o.depends('enable', '1');
		o = s.option(form.Value, 'tls_ports', _('TLS ports'), _('Comma-separated ports or ranges, e.g. 443, 8443.'));
		o.placeholder = '443, 8443';
		o.depends('enable', '1');
		o = s.option(form.Value, 'quic_ports', _('QUIC ports'), _('Comma-separated ports or ranges, e.g. 443, 8443.'));
		o.placeholder = '443, 8443';
		o.depends('enable', '1');
		o = s.option(form.DynamicList, 'force_domain', _('Force sniff domains'), _('Domains always subject to sniffing.'));
		o.placeholder = '+.v2ex.com';
		o.depends('enable', '1');
		o = s.option(form.DynamicList, 'skip_domain', _('Skip sniff domains'), _('Domains excluded from sniffing.'));
		o.placeholder = 'Mijia Cloud';
		o.depends('enable', '1');
		o = s.option(form.DynamicList, 'skip_src_address', _('Skip source addresses'), _('Source IPs or subnets excluded from sniffing.'));
		o.datatype = 'or(ipaddr,cidr)';
		o.depends('enable', '1');
		o = s.option(form.DynamicList, 'skip_dst_address', _('Skip destination addresses'), _('Destination IPs or subnets excluded from sniffing.'));
		o.datatype = 'or(ipaddr,cidr)';
		o.depends('enable', '1');

		return m.render().then((n) => cc.branded(n));
	}
});
