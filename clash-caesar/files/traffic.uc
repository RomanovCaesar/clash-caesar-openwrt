// Lightweight traffic statistics collector for Clash Caesar on OpenWrt.
//
// Polls Concord's /connections every 5 seconds via uclient + uloop, tracks per-connection
// byte deltas, and aggregates hourly (24h) / daily (30d) trends plus rankings by host,
// proxy, rule and LAN source IP. Live state is written to tmpfs (/var/run/clash-caesar/traffic.json)
// every 10s; flash persistence (/etc/clash-caesar/traffic.json) happens every 15 minutes and on SIGTERM.
//
// Usage: ucode traffic.uc <ctl_port> <secret>

import * as fs from 'fs';
import * as uclient from 'uclient';
import * as uloop from 'uloop';

const PERSIST_FILE = '/etc/clash-caesar/traffic.json';
const LIVE_FILE = '/var/run/clash-caesar/traffic.json';
const PROBE_PREFIX = '__caesar_probe_';
const POLL_MS = 5000;
const LIVE_FLUSH_MS = 10000;
const PERSIST_FLUSH_MS = 900000;
const MAX_HOURS = 48;
const MAX_DAYS = 30;
const MAX_TODAY_RANK = 80;
const MAX_TOTAL_RANK = 120;

let ctl_port = int(ARGV[0] || '9090');
let secret = ARGV[1] || '';

uloop.init();

function mono_ms() {
	let c = clock(true);
	return c[0] * 1000 + int(c[1] / 1000000);
}

function now_sec() {
	return clock()[0];
}

function day_key(sec) {
	let t = localtime(sec);
	return sprintf('%04d-%02d-%02d', t.year, t.mon, t.mday);
}

function empty_ranks() {
	return { host: {}, proxy: {}, rule: {}, device: {} };
}

function default_store() {
	return {
		version: 1,
		updated: now_sec(),
		hours: {},
		days: {},
		today: { day: day_key(now_sec()), ranks: empty_ranks() },
		total: empty_ranks()
	};
}

function load_store() {
	for (let i = 0; i < 2; i++) {
		let p = i == 0 ? LIVE_FILE : PERSIST_FILE;
		let raw = fs.readfile(p);
		if (!raw)
			continue;
		let d = null;
		try { d = json(raw); } catch (e) { d = null; }
		if (type(d) == 'object' && d && d.version == 1 && type(d.hours) == 'object' && type(d.days) == 'object') {
			if (type(d.today) != 'object' || !d.today || type(d.today.ranks) != 'object')
				d.today = { day: day_key(now_sec()), ranks: empty_ranks() };
			if (type(d.total) != 'object' || !d.total)
				d.total = empty_ranks();
			return d;
		}
	}
	return default_store();
}

function write_json(path, obj) {
	let tmp = path + '.tmp';
	if (fs.writefile(tmp, sprintf('%J', obj)) != null)
		fs.rename(tmp, path);
}

function prune_rank_map(m, limit) {
	if (type(m) != 'object' || !m)
		return {};
	let ks = keys(m);
	if (length(ks) <= limit)
		return m;
	sort(ks, (a, b) => ((m[b][0] + m[b][1]) - (m[a][0] + m[a][1])));
	let out = {};
	for (let i = 0; i < limit; i++)
		out[ks[i]] = m[ks[i]];
	return out;
}

function prune_store(st) {
	let hkeys = keys(st.hours);
	if (length(hkeys) > MAX_HOURS) {
		sort(hkeys, (a, b) => int(a) - int(b));
		let drop = length(hkeys) - MAX_HOURS;
		for (let i = 0; i < drop; i++)
			delete st.hours[hkeys[i]];
	}
	let dkeys = keys(st.days);
	if (length(dkeys) > MAX_DAYS) {
		sort(dkeys);
		let drop = length(dkeys) - MAX_DAYS;
		for (let i = 0; i < drop; i++)
			delete st.days[dkeys[i]];
	}
	let dims = ['host', 'proxy', 'rule', 'device'];
	for (let i = 0; i < length(dims); i++) {
		let k = dims[i];
		st.today.ranks[k] = prune_rank_map(st.today.ranks[k], MAX_TODAY_RANK);
		st.total[k] = prune_rank_map(st.total[k], MAX_TOTAL_RANK);
	}
}

function add_bucket(map, key, du, dd, dc) {
	let cur = map[key];
	if (!cur)
		map[key] = [du, dd, dc];
	else {
		cur[0] += du;
		cur[1] += dd;
		cur[2] += dc;
	}
}

function add_ranks(ranks, host, proxy, rule, device, du, dd, dc) {
	if (length(host) > 0)
		add_bucket(ranks.host, host, du, dd, dc);
	if (length(proxy) > 0)
		add_bucket(ranks.proxy, proxy, du, dd, dc);
	if (length(rule) > 0)
		add_bucket(ranks.rule, rule, du, dd, dc);
	if (length(device) > 0)
		add_bucket(ranks.device, device, du, dd, dc);
}

let store = load_store();
let seen_conns = {};
let dirty_live = false;
let dirty_persist = false;
let last_live = mono_ms();
let last_persist = mono_ms();
let in_flight = false;
let timer = null;

function flush(persist_now) {
	let t = mono_ms();
	if (dirty_live && (persist_now || (t - last_live) >= LIVE_FLUSH_MS)) {
		store.updated = now_sec();
		prune_store(store);
		write_json(LIVE_FILE, store);
		dirty_live = false;
		last_live = t;
	}
	if (dirty_persist && (persist_now || (t - last_persist) >= PERSIST_FLUSH_MS)) {
		store.updated = now_sec();
		prune_store(store);
		write_json(PERSIST_FILE, store);
		dirty_persist = false;
		last_persist = t;
	}
}

function process_snapshot(data) {
	if (type(data) != 'object' || !data || type(data.connections) != 'array')
		return;
	let sec = now_sec();
	let hkey = '' + int(sec / 3600);
	let dkey = day_key(sec);
	if (store.today.day != dkey)
		store.today = { day: dkey, ranks: empty_ranks() };

	let next_seen = {};
	let list = data.connections;
	for (let i = 0; i < length(list); i++) {
		let c = list[i];
		if (type(c) != 'object' || !c || !c.id)
			continue;
		let meta = type(c.metadata) == 'object' && c.metadata ? c.metadata : {};
		let inb = type(meta.inboundName) == 'string' ? meta.inboundName : '';
		if (substr(inb, 0, length(PROBE_PREFIX)) == PROBE_PREFIX)
			continue;

		let id = '' + c.id;
		let up = int(c.upload || 0);
		let down = int(c.download || 0);
		let prev = seen_conns[id];
		let du = 0, dd = 0, dc = 0;
		if (prev) {
			du = up >= prev[0] ? (up - prev[0]) : up;
			dd = down >= prev[1] ? (down - prev[1]) : down;
		}
		else {
			du = up;
			dd = down;
			dc = 1;
		}
		next_seen[id] = [up, down];

		if (du == 0 && dd == 0 && dc == 0)
			continue;

		let host = (type(meta.host) == 'string' && length(meta.host) > 0)
			? meta.host
			: ((type(meta.sniffHost) == 'string' && length(meta.sniffHost) > 0)
				? meta.sniffHost
				: (type(meta.destinationIP) == 'string' ? meta.destinationIP : ''));
		let chains = type(c.chains) == 'array' ? c.chains : [];
		let proxy = length(chains) > 0 ? '' + chains[0] : '';
		let rule = type(c.rule) == 'string' ? c.rule : '';
		if (type(c.rulePayload) == 'string' && length(c.rulePayload) > 0)
			rule = rule + (length(rule) > 0 ? ': ' : '') + c.rulePayload;
		let device = type(meta.sourceIP) == 'string' ? meta.sourceIP : '';

		add_bucket(store.hours, hkey, du, dd, dc);
		add_bucket(store.days, dkey, du, dd, dc);
		add_ranks(store.today.ranks, host, proxy, rule, device, du, dd, dc);
		add_ranks(store.total, host, proxy, rule, device, du, dd, dc);
		dirty_live = true;
		dirty_persist = true;
	}
	seen_conns = next_seen;
	flush(false);
}

function poll_once() {
	if (in_flight)
		return;
	in_flight = true;
	let chunks = [];
	let st_code = 0;
	let u;
	let hdrs = {};
	if (length(secret) > 0)
		hdrs['Authorization'] = 'Bearer ' + secret;

	u = uclient.new(sprintf('http://127.0.0.1:%d/connections', ctl_port), null, {
		header_done: () => {
			let s = u.status();
			st_code = (type(s) == 'object' && s) ? (s.status || 0) : 0;
		},
		data_read: () => {
			let chunk;
			while ((chunk = u.read()) != null && length(chunk) > 0)
				push(chunks, chunk);
		},
		data_eof: () => {
			u.disconnect();
			in_flight = false;
			if (st_code == 200) {
				let parsed = null;
				try { parsed = json(join('', chunks)); } catch (e) { parsed = null; }
				if (parsed)
					process_snapshot(parsed);
			}
		},
		error: () => {
			in_flight = false;
		}
	});
	if (!u) {
		in_flight = false;
		return;
	}
	u.set_timeout(3000);
	if (!u.connect()) {
		in_flight = false;
		return;
	}
	if (!u.request('GET', { headers: hdrs })) {
		u.disconnect();
		in_flight = false;
	}
}

// Seed live file immediately so the Traffic view never sees ENOENT.
write_json(LIVE_FILE, store);

function on_term() {
	if (timer)
		timer.cancel();
	flush(true);
	uloop.end();
}

uloop.signal('SIGTERM', on_term);
uloop.signal('SIGINT', on_term);

timer = uloop.timer(1000, function() {
	poll_once();
	timer.set(POLL_MS);
});

uloop.run();
