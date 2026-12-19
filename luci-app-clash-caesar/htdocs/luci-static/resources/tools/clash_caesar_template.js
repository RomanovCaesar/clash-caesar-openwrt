'use strict';
'require baseclass';

// Subscription templates, the same rules as the Clash Caesar desktop app (subTemplate.ts) and
// m-ui (sub_template.go): a template is a Mihomo config without nodes; groups that receive the
// subscription's nodes carry include-all-proxies.
//
// Written for the SDK's jsmin: no regex literals and no template strings.

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_NAME = 64;
const BUILTIN_TARGETS = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL'];

let yamlLib = null;

function isMapping(v) {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isBuiltinTarget(name) {
	return BUILTIN_TARGETS.indexOf(String(name).toUpperCase()) > -1;
}

function fail(msg) {
	throw new Error(msg);
}

// Split on commas outside parentheses.
function splitTop(text) {
	const parts = [];
	let depth = 0, start = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '(')
			depth++;
		else if (c === ')')
			depth--;
		else if (c === ',' && depth === 0) {
			parts.push(text.slice(start, i).trim());
			start = i + 1;
		}
	}
	parts.push(text.slice(start).trim());
	return parts;
}

function isLogical(type) {
	return type === 'AND' || type === 'OR' || type === 'NOT';
}

// "((TYPE,value),(TYPE,value))"
function parseLogical(payload) {
	if (payload[0] !== '(' || payload[payload.length - 1] !== ')')
		fail('bad logical payload');
	return splitTop(payload.slice(1, -1)).map((item) => {
		if (item[0] !== '(' || item[item.length - 1] !== ')')
			fail('bad logical item');
		const parts = splitTop(item.slice(1, -1));
		if (parts.length < 2 || parts[1] === '')
			fail('bad logical item');
		const sub = { type: parts[0].toUpperCase(), value: parts[1], target: '', options: parts.slice(2) };
		if (isLogical(sub.type)) {
			sub.sub = parseLogical(sub.value);
			sub.value = '';
		}
		return sub;
	});
}

function parseRule(text) {
	const parts = splitTop(String(text).trim());
	const type = parts[0].toUpperCase();
	const bad = () => fail(_('Invalid rule: %s').format(text));
	if (type === 'MATCH' || type === 'FINAL') {
		if (parts.length < 2 || parts[1] === '')
			bad();
		return { type: 'MATCH', value: '', target: parts[1], options: [] };
	}
	if (parts.length < 3 || parts[1] === '' || parts[2] === '')
		bad();
	const rule = { type: type, value: parts[1], target: parts[2], options: parts.slice(3) };
	if (isLogical(type)) {
		try {
			rule.sub = parseLogical(rule.value);
		}
		catch (e) {
			bad();
		}
		rule.value = '';
	}
	return rule;
}

function payload(rule) {
	if (!rule.sub)
		return rule.value;
	return '(' + rule.sub.map((s) => '(' + [s.type, payload(s)].concat(s.options).join(',') + ')').join(',') + ')';
}

function formatRule(rule) {
	if (rule.type === 'MATCH')
		return 'MATCH,' + rule.target;
	return [rule.type, payload(rule), rule.target].concat(rule.options).join(',');
}

function isNodeGroup(g) {
	return g['include-all-proxies'] === true || g['include-all'] === true;
}

return baseclass.extend({
	MAX_NAME: MAX_NAME,

	// js-yaml is loaded on demand: only importing and editing templates need it.
	// Shipped as .lib so the SDK's jsmin leaves the minified library alone.
	lib() {
		if (yamlLib)
			return Promise.resolve(yamlLib);
		return fetch(L.resource('clash-caesar/js-yaml.lib')).then((res) => {
			if (!res.ok)
				fail(_('Cannot load the YAML parser'));
			return res.text();
		}).then((src) => {
			const m = { exports: {} };
			new Function('module', 'exports', src)(m, m.exports);
			yamlLib = m.exports;
			return yamlLib;
		});
	},

	decode(content) {
		if (String(content).trim() === '')
			fail(_('The template is empty'));
		if (new Blob([content]).size > MAX_BYTES)
			fail(_('The template is larger than 2 MB'));
		let doc;
		try {
			doc = yamlLib.load(content);
		}
		catch (e) {
			fail(_('YAML parse error: %s').format(e.message));
		}
		if (!isMapping(doc))
			fail(_('Not a Mihomo config: the top level must be a mapping'));
		return doc;
	},

	// Check a cleaned template: groups complete, every reference and rule target exists.
	validate(doc) {
		if (doc.proxies !== undefined || doc['proxy-providers'] !== undefined)
			fail(_('A template cannot contain nodes (proxies, proxy-providers)'));
		const groups = doc['proxy-groups'];
		if (!Array.isArray(groups) || groups.length === 0)
			fail(_('No proxy-groups'));
		const names = {};
		groups.forEach((g) => {
			const name = isMapping(g) && typeof g.name === 'string' ? g.name.trim() : '';
			if (!name || names[name])
				fail(_('Group name missing or repeated: %s').format(name));
			if (typeof g.type !== 'string' || g.type === '')
				fail(_('Group without type: %s').format(name));
			names[name] = true;
		});
		const known = (n) => names[n] === true || isBuiltinTarget(n);
		groups.forEach((g) => {
			const members = g.proxies;
			if (members !== undefined && !Array.isArray(members))
				fail(_('The proxies of a group must be a list: %s').format(g.name));
			(members || []).forEach((m) => {
				if (typeof m !== 'string' || !known(m))
					fail(_('Group refers to a group or node that does not exist: %s → %s').format(g.name, String(m)));
			});
			if ((!Array.isArray(members) || members.length === 0) && !isNodeGroup(g))
				fail(_('Empty group: %s').format(g.name));
		});
		const rules = doc.rules;
		if (!Array.isArray(rules) || rules.length === 0)
			fail(_('No rules'));
		rules.forEach((item) => {
			if (typeof item !== 'string')
				fail(_('A rule is not a string'));
			const rule = parseRule(item);
			if (rule.type !== 'SUB-RULE' && !known(rule.target))
				fail(_('Rule points to a group that does not exist: %s → %s').format(item, rule.target));
		});
	},

	// Parse and check a template as written (editing keeps the text as it is).
	check(content) {
		return this.lib().then(() => {
			this.validate(this.decode(content));
			return content;
		});
	},

	// Turn a full subscription or a node-free template into a template: drop proxies,
	// proxy-providers and every comment; groups that listed nodes (or took them from providers)
	// get include-all-proxies; rules that point at a node point at the first such group instead.
	clean(content) {
		return this.lib().then((y) => {
			const stats = { removedProxies: 0, removedProviders: 0, nodeGroups: 0, groups: 0, rules: 0, retargetedRules: 0 };
			// Parsing and dumping again drops the comments: every subscriber gets the template, and
			// comments in exported configs often name the source or the nodes.
			const doc = this.decode(content);
			const nodes = {};
			if (Array.isArray(doc.proxies)) {
				doc.proxies.forEach((p) => { if (isMapping(p) && typeof p.name === 'string') nodes[p.name] = true; });
				stats.removedProxies = doc.proxies.length;
			}
			if (isMapping(doc['proxy-providers']))
				stats.removedProviders = Object.keys(doc['proxy-providers']).length;
			delete doc.proxies;
			delete doc['proxy-providers'];

			const groups = doc['proxy-groups'];
			if (!Array.isArray(groups) || groups.length === 0)
				fail(_('No proxy-groups'));
			const names = {};
			groups.forEach((g) => {
				const name = isMapping(g) && typeof g.name === 'string' ? g.name.trim() : '';
				if (!name)
					fail(_('A group in proxy-groups has no name'));
				if (names[name])
					fail(_('Repeated group name: %s').format(name));
				names[name] = true;
			});
			const keep = (m) => typeof m === 'string' && (names[m] === true || isBuiltinTarget(m));
			let firstNodeGroup = '';
			groups.forEach((g) => {
				let receives = g['include-all'] === true || g['include-all-proxies'] === true ||
					g['include-all-providers'] === true || g.use !== undefined;
				if (Array.isArray(g.proxies)) {
					const kept = g.proxies.filter(keep);
					if (kept.length !== g.proxies.length)
						receives = true;
					if (kept.length > 0)
						g.proxies = kept;
					else
						delete g.proxies;
				}
				// An empty group can only be there to hold nodes.
				if (g.proxies === undefined)
					receives = true;
				delete g.use;
				delete g['include-all'];
				delete g['include-all-providers'];
				if (receives) {
					g['include-all-proxies'] = true;
					stats.nodeGroups++;
					if (!firstNodeGroup)
						firstNodeGroup = g.name;
				}
				else
					delete g['include-all-proxies'];
			});
			stats.groups = groups.length;

			const rules = doc.rules;
			if (!Array.isArray(rules) || rules.length === 0)
				fail(_('No rules'));
			doc.rules = rules.map((item) => {
				if (typeof item !== 'string')
					fail(_('A rule is not a string'));
				const rule = parseRule(item);
				if (rule.target !== '' && nodes[rule.target] && !names[rule.target]) {
					if (!firstNodeGroup)
						fail(_('A rule points at a node, but no group can hold nodes: %s').format(item));
					rule.target = firstNodeGroup;
					stats.retargetedRules++;
					return formatRule(rule);
				}
				return item;
			});
			stats.rules = rules.length;

			const out = y.dump(doc, { lineWidth: -1, noRefs: true });
			this.validate(this.decode(out));
			return { content: out, stats: stats };
		});
	},

	cleanName(name) {
		const n = String(name || '').trim();
		if (!n)
			fail(_('The template needs a name'));
		if (Array.from(n).length > MAX_NAME)
			fail(_('The name is longer than 64 characters'));
		return n;
	},

	statsText(s) {
		return _('Removed %d nodes, %d node providers and all comments. %d groups (%d hold nodes), %d rules; %d rules that pointed at a node now point at a group that holds nodes.')
			.format(s.removedProxies, s.removedProviders, s.groups, s.nodeGroups, s.rules, s.retargetedRules);
	}
});
