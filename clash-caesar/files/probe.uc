// Node exit-IP location probe for Clash Caesar on OpenWrt.
//
// Driven through four hidden select groups (__caesar_probe_0..3) bound to 127.0.0.1 mixed
// listeners in the generated Concord config, matching the desktop app's approach without
// touching the user's selected nodes. Queries run concurrently over plain HTTP (ipinfo.io,
// plus myip.ipip.net for mainland China provinces) through ucode's uclient + uloop modules.
//
// Usage: ucode probe.uc <ctl_port> <secret> "<p0> <p1> ..." <force:0|1> [ipinfo_token]

import * as fs from 'fs';
import * as uclient from 'uclient';
import * as uloop from 'uloop';

const PERSIST_CACHE = '/etc/clash-caesar/node-geo.json';
const LIVE_CACHE = '/var/run/clash-caesar/node-geo.json';
const PROBE_PREFIX = '__caesar_probe_';
const CACHE_VERSION = 2;
const CACHE_TTL = 24 * 60 * 60 * 1000;
const FAILURE_RETRY = 60 * 60 * 1000;
const REQUEST_TIMEOUT = 10000;
const IPIP_TIMEOUT = 5000;
const MAX_BODY = 65536;

const NON_NODE_TYPES = [
	'Direct', 'Reject', 'RejectDrop', 'Compatible', 'Pass', 'PassRule', 'Dns',
	'Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay'
];

const PROVINCES = [
	'北京', '天津', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江',
	'上海', '江苏', '浙江', '安徽', '福建', '江西', '山东', '河南',
	'湖北', '湖南', '广东', '广西', '海南', '重庆', '四川', '贵州',
	'云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆'
];
const SUFFIXES = ['壮族自治区', '回族自治区', '维吾尔自治区', '自治区', '省', '市'];

let ctl_port = int(ARGV[0] || '9090');
let secret = ARGV[1] || '';
let port_strs = split(trim(ARGV[2] || ''), /[ \t]+/);
let force = ARGV[3] == '1';
let token = trim(ARGV[4] || '');

let channels = [];
for (let i = 0; i < length(port_strs); i++) {
	let p = int(port_strs[i]);
	if (p > 0)
		push(channels, {
			group: PROBE_PREFIX + i,
			port: p,
			busy: false
		});
}
if (length(channels) == 0)
	exit(0);

uloop.init();

function mono_ms() {
	let c = clock(true);
	return c[0] * 1000 + int(c[1] / 1000000);
}

function wall_ms() {
	let c = clock();
	return c[0] * 1000 + int(c[1] / 1000000);
}

function is_probe_group(name) {
	return type(name) == 'string' && substr(name, 0, length(PROBE_PREFIX)) == PROBE_PREFIX;
}

function urlencode(s) {
	let out = [];
	for (let i = 0; i < length(s); i++) {
		let b = ord(s, i);
		if ((b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) ||
			b == 45 || b == 46 || b == 95 || b == 126)
			push(out, chr(b));
		else
			push(out, sprintf('%%%02X', b));
	}
	return join('', out);
}

function parse_ipinfo(text) {
	let data = null;
	try { data = json(text); } catch (e) { data = null; }
	if (type(data) != 'object' || data == null)
		return { error: 'Invalid ipinfo response' };
	if (type(data.ip) != 'string' || length(data.ip) == 0) {
		let msg = type(data.error) == 'object' && data.error ? data.error.message : null;
		return { error: msg ? 'ipinfo: ' + msg : 'Invalid ipinfo response' };
	}
	let c = type(data.country) == 'string' && match(data.country, /^[A-Za-z][A-Za-z]$/) ? uc(data.country) : '';
	let res = { ip: data.ip, country: c };
	if (type(data.org) == 'string' && length(data.org) > 0)
		res.org = data.org;
	return res;
}

function parse_ipip_province(text) {
	if (type(text) != 'string')
		return null;
	let pos = index(text, '来自于：');
	let skip = length('来自于：');
	if (pos < 0) {
		pos = index(text, '来自于:');
		skip = length('来自于:');
	}
	if (pos < 0)
		return null;
	let rest = trim(substr(text, pos + skip));
	let parts = split(rest, /[ \t\r\n]+/);
	if (length(parts) < 2 || parts[0] != '中国')
		return null;
	let prov = parts[1];
	for (let i = 0; i < length(SUFFIXES); i++) {
		let sfx = SUFFIXES[i];
		let sl = length(sfx);
		if (length(prov) > sl && substr(prov, length(prov) - sl) == sfx) {
			prov = substr(prov, 0, length(prov) - sl);
			break;
		}
	}
	return index(PROVINCES, prov) >= 0 ? prov : null;
}

function load_cache() {
	for (let i = 0; i < 2; i++) {
		let p = i == 0 ? LIVE_CACHE : PERSIST_CACHE;
		let raw = fs.readfile(p);
		if (!raw)
			continue;
		let parsed = null;
		try { parsed = json(raw); } catch (e) { parsed = null; }
		if (type(parsed) == 'object' && parsed && parsed.version == CACHE_VERSION && type(parsed.nodes) == 'object' && parsed.nodes)
			return parsed.nodes;
	}
	return {};
}

function write_json(path, obj) {
	let tmp = path + '.tmp';
	if (fs.writefile(tmp, sprintf('%J', obj)) != null)
		fs.rename(tmp, path);
}

function is_fresh(geo, server, now) {
	if (type(geo) != 'object' || !geo || geo.server != server)
		return false;
	let updated = geo.updated || 0;
	if (updated > now + 300000)
		return false;
	let ttl = geo.error ? FAILURE_RETRY : CACHE_TTL;
	return (now - updated) < ttl;
}

function add_proxy_item(seen, list, p) {
	if (type(p) != 'object' || !p || type(p.name) != 'string' || length(p.name) == 0)
		return;
	if (exists(p, 'all') || is_probe_group(p.name) || index(NON_NODE_TYPES, p.type) >= 0)
		return;
	let srv = (type(p.server) == 'string' ? p.server : '') + (p.port ? ':' + p.port : '');
	if (exists(seen, p.name)) {
		if (length(srv) > 0 && length(seen[p.name].server) == 0)
			seen[p.name].server = srv;
		return;
	}
	let item = { name: p.name, server: srv };
	seen[p.name] = item;
	push(list, item);
}

// Asynchronous HTTP helper on uclient + uloop.
// Pass proxy_port > 0 to send dest_url through 127.0.0.1:proxy_port.
function http_async(method, dest_url, opts, cb_done) {
	let proxy_port = opts.proxy_port || 0;
	let timeout_ms = opts.timeout || 5000;
	let headers = opts.headers || {};
	let body = opts.body;
	let settled = false;
	let chunks = [];
	let total_len = 0;
	let http_code = 0;
	let u;

	let finish = function(res) {
		if (settled)
			return;
		settled = true;
		cb_done(res);
	};

	let connect_url = proxy_port > 0 ? sprintf('http://127.0.0.1:%d/', proxy_port) : dest_url;
	u = uclient.new(connect_url, null, {
		header_done: () => {
			let st = u.status();
			http_code = (type(st) == 'object' && st) ? (st.status || 0) : 0;
		},
		data_read: () => {
			let c;
			while ((c = u.read()) != null && length(c) > 0) {
				total_len += length(c);
				if (total_len <= MAX_BODY)
					push(chunks, c);
			}
		},
		data_eof: () => {
			u.disconnect();
			if (total_len > MAX_BODY)
				finish({ error: 'Response too large' });
			else
				finish({ status: http_code, body: join('', chunks) });
		},
		error: (cb_obj, code) => {
			finish({ error: 'uclient error ' + code, code: code });
		}
	});

	if (!u) {
		finish({ refused: true, error: 'Cannot create uclient' });
		return;
	}
	if (proxy_port > 0)
		u.set_proxy_url(dest_url, null);
	u.set_timeout(timeout_ms);
	if (!u.connect()) {
		finish({ refused: true, error: 'Connection refused' });
		return;
	}
	let req_opts = { headers: headers };
	if (body != null)
		req_opts.post_data = body;
	if (!u.request(method, req_opts)) {
		u.disconnect();
		finish({ error: 'Request failed' });
	}
}

// Synchronous wrapper for initial node discovery before starting the 4 parallel workers.
function ctl_sync(method, path, body) {
	let out = null;
	let hdrs = {};
	if (length(secret) > 0)
		hdrs['Authorization'] = 'Bearer ' + secret;
	if (body != null)
		hdrs['Content-Type'] = 'application/json';
	http_async(method, sprintf('http://127.0.0.1:%d%s', ctl_port, path), {
		timeout: 5000,
		headers: hdrs,
		body: body
	}, (res) => {
		out = res;
		uloop.end();
	});
	if (out == null)
		uloop.run();
	return out;
}

function list_nodes() {
	let seen = {}, list = [], allowed = null;
	let r2 = ctl_sync('GET', '/proxies', null);
	let proxies_map = null;
	if (r2 && r2.status == 200) {
		let d = null;
		try { d = json(r2.body); } catch (e) { d = null; }
		if (type(d) == 'object' && d && type(d.proxies) == 'object') {
			proxies_map = d.proxies;
			let pg = proxies_map[PROBE_PREFIX + '0'];
			if (type(pg) == 'object' && pg && type(pg.all) == 'array') {
				allowed = {};
				for (let i = 0; i < length(pg.all); i++)
					allowed[pg.all[i]] = true;
			}
		}
	}
	let r1 = ctl_sync('GET', '/providers/proxies', null);
	if (r1 && r1.status == 200) {
		let d = null;
		try { d = json(r1.body); } catch (e) { d = null; }
		if (type(d) == 'object' && d && type(d.providers) == 'object') {
			let pnames = keys(d.providers);
			for (let i = 0; i < length(pnames); i++) {
				let prov = d.providers[pnames[i]];
				let arr = type(prov) == 'object' && prov ? prov.proxies : null;
				if (type(arr) == 'array')
					for (let j = 0; j < length(arr); j++) {
						let p = arr[j];
						if (!allowed || (type(p) == 'object' && p && exists(allowed, p.name)))
							add_proxy_item(seen, list, p);
					}
			}
		}
	}
	if (proxies_map) {
		let pnames = keys(proxies_map);
		for (let i = 0; i < length(pnames); i++) {
			let p = proxies_map[pnames[i]];
			if (!allowed || exists(allowed, pnames[i]))
				add_proxy_item(seen, list, p);
		}
	}
	return list;
}

let cache = load_cache();
let now = wall_ms();
let nodes = list_nodes();
let todo = [];
for (let i = 0; i < length(nodes); i++) {
	let n = nodes[i];
	if (force || !is_fresh(cache[n.name], n.server, now))
		push(todo, n);
}

let total = length(todo);
let done = 0;
let dirty = false;
let channel_down = false;
let next_idx = 0;
let active_workers = 0;
let last_live_write = 0;

function save_live(running, immediate) {
	let t = mono_ms();
	if (!immediate && (t - last_live_write) < 500)
		return;
	last_live_write = t;
	write_json(LIVE_CACHE, {
		version: CACHE_VERSION,
		running: running,
		done: done,
		total: total,
		nodes: cache
	});
}

if (total == 0) {
	save_live(false, true);
	exit(0);
}

save_live(true, true);

function record_failure(node, msg) {
	cache[node.name] = {
		server: node.server,
		country: '',
		updated: wall_ms(),
		error: msg
	};
	dirty = true;
	done++;
	save_live(true, false);
}

function record_success(node, info, region) {
	let entry = {
		server: node.server,
		ip: info.ip,
		country: info.country,
		updated: wall_ms()
	};
	if (info.org)
		entry.org = info.org;
	if (region)
		entry.region = region;
	cache[node.name] = entry;
	dirty = true;
	done++;
	save_live(true, false);
}

let step_worker;

function check_all_done() {
	if (active_workers <= 0)
		uloop.end();
}

step_worker = function(ch) {
	if (next_idx >= total || channel_down) {
		ch.busy = false;
		active_workers--;
		check_all_done();
		return;
	}

	let node = todo[next_idx++];
	let ctl_hdrs = { 'Content-Type': 'application/json' };
	if (length(secret) > 0)
		ctl_hdrs['Authorization'] = 'Bearer ' + secret;

	http_async('PUT', sprintf('http://127.0.0.1:%d/proxies/%s', ctl_port, ch.group), {
		timeout: 3000,
		headers: ctl_hdrs,
		body: sprintf('{"name":%J}', node.name)
	}, (sw) => {
		if (!sw || sw.refused || sw.status == 404) {
			channel_down = true;
			ch.busy = false;
			active_workers--;
			check_all_done();
			return;
		}
		if (sw.status != 204 && sw.status != 200) {
			done++;
			save_live(true, false);
			step_worker(ch);
			return;
		}

		let q = length(token) > 0 ? '?token=' + urlencode(token) : '';
		http_async('GET', 'http://ipinfo.io/json' + q, {
			proxy_port: ch.port,
			timeout: REQUEST_TIMEOUT,
			headers: { 'User-Agent': 'curl/8.0', 'Accept': 'application/json' }
		}, (res) => {
			if (!res || res.refused) {
				channel_down = true;
				ch.busy = false;
				active_workers--;
				check_all_done();
				return;
			}
			if (res.error) {
				record_failure(node, res.error);
				step_worker(ch);
				return;
			}
			if (res.status == 429) {
				record_failure(node, 'ipinfo rate limited');
				step_worker(ch);
				return;
			}
			if (res.status != 200) {
				record_failure(node, 'ipinfo HTTP ' + res.status);
				step_worker(ch);
				return;
			}
			let info = parse_ipinfo(res.body);
			if (info.error) {
				record_failure(node, info.error);
				step_worker(ch);
				return;
			}
			if (info.country != 'CN') {
				record_success(node, info, null);
				step_worker(ch);
				return;
			}

			http_async('GET', 'http://myip.ipip.net/', {
				proxy_port: ch.port,
				timeout: IPIP_TIMEOUT,
				headers: { 'User-Agent': 'curl/8.0', 'Accept': 'text/plain, */*' }
			}, (ipip) => {
				let region = (ipip && ipip.status == 200) ? parse_ipip_province(ipip.body) : null;
				record_success(node, info, region);
				step_worker(ch);
			});
		});
	});
};

for (let i = 0; i < length(channels) && next_idx < total; i++) {
	channels[i].busy = true;
	active_workers++;
	step_worker(channels[i]);
}

if (active_workers > 0)
	uloop.run();

save_live(false, true);
if (dirty) {
	write_json(PERSIST_CACHE, {
		version: CACHE_VERSION,
		running: false,
		done: done,
		total: total,
		nodes: cache
	});
}
