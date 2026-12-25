'use strict';
'require baseclass';
'require tools.clash_caesar as cc';

// Exit-location regions, flag sprite lookup, IP masking and pre-projected world map loader.
// Kept free of regex literals and template strings for the OpenWrt SDK's jsmin.

const FLAG_CODES =
	'ADAEAFAGAIALAMAOAQARASATAUAWAXAZBABBBDBEBFBGBHBIBJBLBMBNBOBRBSBTBWBYBZCA' +
	'CDCFCGCHCICKCLCMCNCOCRCUCVCWCYCZDEDJDKDMDODZECEEEGEHERESETFIFJFKFMFOFRGA' +
	'GBGDGEGGGHGLGMGNGQGRGSGTGUGWGYHKHMHNHRHTHUIDIEILIMINIOIQIRISITJEJMJOJPKE' +
	'KGKHKIKMKNKPKRKWKYKZLALBLCLILKLRLSLTLULVLYMAMCMDMEMFMGMHMKMLMMMNMOMPMRMS' +
	'MTMUMVMWMXMYMZNANCNENFNGNINLNONPNRNUNZOMPAPEPFPGPHPKPLPMPNPRPSPTPWPYQARO' +
	'RSRURWSASBSCSDSESGSHSISKSLSMSNSOSRSSSTSVSXSYSZTCTDTFTGTHTJTLTMTNTOTRTTTW' +
	'TZUAUGUSUYUZVAVCVEVGVIVNVUWFWSYEZAZMZW';

const FLAG_COLS = 20;
const FLAG_ROWS = 12;
const FLAG_INDEX = {};
for (let i = 0; i < FLAG_CODES.length; i += 2)
	FLAG_INDEX[FLAG_CODES.slice(i, i + 2)] = i / 2;

const NON_NODE_TYPES = [
	'Direct', 'Reject', 'RejectDrop', 'Compatible', 'Pass', 'PassRule', 'Dns',
	'Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay'
];

const PROBE_PREFIX = '__caesar_probe_';
const LIVE_GEO = '/var/run/clash-caesar/node-geo.json';
const PERSIST_GEO = '/etc/clash-caesar/node-geo.json';

let worldPromise = null;
let displayNames = null;
let displayLang = '';

function uiLangTag() {
	let raw = (typeof L !== 'undefined' && L.env && L.env.lang && L.env.lang !== 'auto')
		? L.env.lang
		: (document.documentElement.lang || navigator.language || 'en');
	raw = String(raw).split('_').join('-');
	if (raw.toLowerCase() === 'zh-cn' || raw.toLowerCase() === 'zh-hans')
		return 'zh-CN';
	return raw;
}

function countryDisplayName(code) {
	const lang = uiLangTag();
	if (!displayNames || displayLang !== lang) {
		displayLang = lang;
		try {
			displayNames = new Intl.DisplayNames([lang], { type: 'region', style: 'short' });
		}
		catch (e) {
			try {
				displayNames = new Intl.DisplayNames(['en'], { type: 'region', style: 'short' });
			}
			catch (e2) {
				displayNames = null;
			}
		}
	}
	if (!displayNames)
		return code;
	try {
		return displayNames.of(code) || code;
	}
	catch (e) {
		return code;
	}
}

function parseGeoPayload(raw) {
	if (!raw)
		return null;
	try {
		const d = JSON.parse(raw);
		if (d && typeof d === 'object' && d.nodes && typeof d.nodes === 'object')
			return {
				running: Boolean(d.running),
				done: +d.done || 0,
				total: +d.total || 0,
				nodes: d.nodes
			};
	}
	catch (e) {}
	return null;
}

return baseclass.extend({
	UNKNOWN_REGION: '',

	isProbeGroup(name) {
		return String(name || '').indexOf(PROBE_PREFIX) === 0;
	},

	isNodeMember(proxy) {
		if (!proxy || Array.isArray(proxy.all))
			return false;
		return NON_NODE_TYPES.indexOf(proxy.type) === -1;
	},

	isNodeDown(proxy) {
		const h = proxy && proxy.history;
		return Boolean(Array.isArray(h) && h.length > 0 && h[h.length - 1].delay === 0);
	},

	regionKeyOf(entry) {
		if (!entry || !entry.country)
			return '';
		if (entry.country === 'CN' && entry.region)
			return 'CN-' + entry.region;
		return entry.country;
	},

	regionKeyOfNode(geoMap, proxy) {
		if (this.isNodeDown(proxy))
			return '';
		return this.regionKeyOf(geoMap && proxy ? geoMap[proxy.name] : null);
	},

	countryOfRegion(key) {
		return String(key || '').split('-')[0];
	},

	regionLabel(key, unknownLabel) {
		if (!key)
			return unknownLabel || _('Other');
		const parts = String(key).split('-');
		const name = countryDisplayName(parts[0]);
		return parts[1] ? name + ' · ' + parts[1] : name;
	},

	flagEl(code, extraClass) {
		const idx = FLAG_INDEX[String(code || '').toUpperCase()];
		if (idx === undefined)
			return null;
		const col = idx % FLAG_COLS;
		const row = Math.floor(idx / FLAG_COLS);
		const x = (col / (FLAG_COLS - 1)) * 100;
		const y = (row / (FLAG_ROWS - 1)) * 100;
		return E('span', {
			'class': 'cc-flag' + (extraClass ? ' ' + extraClass : ''),
			'style': 'background-image:url(' + L.resource('clash-caesar/flags.png') + ');background-position:' + x.toFixed(3) + '% ' + y.toFixed(3) + '%'
		});
	},

	// Replaces Unicode Regional Indicator flag pairs with sprite spans so flags render on Windows & Linux too.
	textWithFlags(text) {
		const str = String(text == null ? '' : text);
		const cps = Array.from(str);
		const out = [];
		let buf = '';
		for (let i = 0; i < cps.length; i++) {
			const c1 = cps[i].codePointAt(0);
			const c2 = i + 1 < cps.length ? cps[i + 1].codePointAt(0) : 0;
			if (c1 >= 0x1F1E6 && c1 <= 0x1F1FF && c2 >= 0x1F1E6 && c2 <= 0x1F1FF) {
				const code = String.fromCharCode(65 + c1 - 0x1F1E6, 65 + c2 - 0x1F1E6);
				const el = this.flagEl(code, 'cc-flag-inline');
				if (el) {
					if (buf) {
						out.push(buf);
						buf = '';
					}
					el.title = cps[i] + cps[i + 1];
					out.push(el);
					i++;
					continue;
				}
			}
			buf += cps[i];
		}
		if (buf || out.length === 0)
			out.push(buf);
		return out;
	},

	maskIp(ip) {
		const s = String(ip || '');
		if (!s)
			return '';
		if (s.indexOf(':') > -1) {
			const groups = s.split(':').filter((p) => p !== '');
			return groups.slice(0, 2).join(':') + ':*:*';
		}
		const parts = s.split('.');
		if (parts.length !== 4)
			return s;
		return parts[0] + '.' + parts[1] + '.*.*';
	},

	loadWorld() {
		if (worldPromise)
			return worldPromise;
		const url = L.resource('clash-caesar/world.json');
		// The number makes browsers fetch the file again after its format changed.
		worldPromise = fetch(url + (url.indexOf('?') > -1 ? '&' : '?') + 'cc=2').then((res) => {
			if (!res.ok)
				throw new Error('world.json HTTP ' + res.status);
			return res.json();
		}).catch((err) => {
			worldPromise = null;
			throw err;
		});
		return worldPromise;
	},

	loadNodeGeo() {
		return cc.readFile(LIVE_GEO).catch(() => '').then((raw) => {
			const live = parseGeoPayload(raw);
			if (live)
				return live;
			return cc.readFile(PERSIST_GEO).catch(() => '').then((p) =>
				parseGeoPayload(p) || { running: false, done: 0, total: 0, nodes: {} });
		});
	}
});
