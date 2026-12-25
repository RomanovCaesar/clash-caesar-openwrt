'use strict';
'require baseclass';

// 3D globe for the node map: turns the flat outlines of world.json back into longitude and
// latitude, then draws the half of the sphere facing the viewer as SVG path data.
// Kept free of regex literals and template strings for the OpenWrt SDK's jsmin.

const RAD = Math.PI / 180;
const HALF_PI = Math.PI / 2;
const MAX_STEP = 3;

// Inverse of d3's geoNaturalEarth1, which tools/gen-geo.cjs draws the flat map with.
function unproject(proj, px, py) {
	const x = (px - proj[1]) / proj[0];
	const y = (proj[2] - py) / proj[0];
	let phi = y;
	for (let i = 0; i < 25; i++) {
		const a = phi * phi;
		const b = a * a;
		const d = (phi * (1.007226 + a * (0.015085 + b * (0.028874 * a - 0.044475 - 0.005916 * b))) - y) /
			(1.007226 + a * (0.045255 + b * (0.259866 * a - 0.311325 - 0.065076 * b)));
		phi -= d;
		if (Math.abs(d) < 1e-6)
			break;
	}
	const p = phi * phi;
	const lon = x / (0.8707 + p * (p * (p * p * p * (0.003971 - 0.001529 * p) - 0.013791) - 0.131979)) / RAD;
	// The flat map is cut at 180 degrees; put both sides of the cut on exactly the same line.
	return [Math.abs(lon) > 179.8 ? (lon > 0 ? 180 : -180) : lon, phi / RAD];
}

function toVec(lon, lat) {
	const c = Math.cos(lat * RAD);
	return [c * Math.cos(lon * RAD), c * Math.sin(lon * RAD), Math.sin(lat * RAD)];
}

function parseRings(d) {
	return d.split('M').filter((s) => s !== '').map((s) =>
		s.split('Z')[0].split('L').map((p) => {
			const c = p.split(',');
			return [+c[0], +c[1]];
		}));
}

// Unit vectors along a line, with long edges split so they follow the sphere. cut[i] marks
// the edge from point i to the next one as lying on the 180 degree cut, which gets no border.
function makeLine(id, lls, closed) {
	const vecs = [];
	const cut = [];
	const n = lls.length;
	for (let i = 0; i < n; i++) {
		const a = lls[i];
		const last = i === n - 1;
		if (last && !closed) {
			vecs.push(toVec(a[0], a[1]));
			cut.push(0);
			break;
		}
		const b = lls[last ? 0 : i + 1];
		const seam = Math.abs(a[0]) === 180 && a[0] === b[0] ? 1 : 0;
		const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / MAX_STEP));
		for (let s = 0; s < steps; s++) {
			vecs.push(toVec(a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps));
			cut.push(seam);
		}
	}

	// Bounding cap, to skip lines on the far side.
	const c = [0, 0, 0];
	vecs.forEach((v) => { c[0] += v[0]; c[1] += v[1]; c[2] += v[2]; });
	const len = Math.sqrt(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]) || 1;
	const centre = [c[0] / len, c[1] / len, c[2] / len];
	let dot = 1;
	vecs.forEach((v) => {
		dot = Math.min(dot, v[0] * centre[0] + v[1] * centre[1] + v[2] * centre[2]);
	});
	return { id: id, vecs: vecs, cut: cut, closed: closed, centre: centre, radius: Math.acos(Math.max(-1, dot)) };
}

function makeCamera(view, cx, cy, r) {
	const sl = Math.sin(view.lon * RAD);
	const cl = Math.cos(view.lon * RAD);
	const sp = Math.sin(view.lat * RAD);
	const cp = Math.cos(view.lat * RAD);
	return {
		cx: cx,
		cy: cy,
		r: r,
		east: [-sl, cl, 0],
		north: [-sp * cl, -sp * sl, cp],
		out: [cp * cl, cp * sl, sp]
	};
}

function dot3(a, b) {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function fmt(v) {
	return Math.round(v * 10) / 10;
}

function addLine(cam, line, fill, stroke) {
	const away = Math.acos(Math.min(1, Math.max(-1, dot3(line.centre, cam.out))));
	if (away - line.radius >= HALF_PI)
		return;
	const n = line.vecs.length;
	const pts = [];
	const front = [];
	let seen = false;
	for (let i = 0; i < n; i++) {
		const v = line.vecs[i];
		let x = dot3(v, cam.east);
		let y = dot3(v, cam.north);
		const on = dot3(v, cam.out) >= 0;
		if (on) {
			seen = true;
		}
		else {
			// Behind the horizon: slide the point out to the rim, so the fill ends there.
			const l = Math.sqrt(x * x + y * y) || 1;
			x /= l;
			y /= l;
		}
		front.push(on);
		pts.push(fmt(cam.cx + cam.r * x) + ',' + fmt(cam.cy - cam.r * y));
	}
	if (!seen)
		return;
	if (fill)
		fill.push('M' + pts.join('L') + 'Z');
	let pen = false;
	const edges = line.closed ? n : n - 1;
	for (let i = 0; i < edges; i++) {
		const j = i + 1 === n ? 0 : i + 1;
		if (front[i] && front[j] && !line.cut[i]) {
			stroke.push((pen ? 'L' : 'M' + pts[i] + 'L') + pts[j]);
			pen = true;
		}
		else {
			pen = false;
		}
	}
}

return baseclass.extend({
	supported(world) {
		return Boolean(world && Array.isArray(world.countries) && Array.isArray(world.proj));
	},

	lonLat(world, pt) {
		return unproject(world.proj, pt[0], pt[1]);
	},

	build(world) {
		const land = [];
		world.countries.forEach((pair) => {
			parseRings(pair[1]).forEach((ring) => {
				land.push(makeLine(String(pair[0]), ring.map((p) => unproject(world.proj, p[0], p[1])), true));
			});
		});
		const grid = [];
		for (let lon = -180; lon < 180; lon += 30)
			grid.push(makeLine('', [[lon, -80], [lon, 80]], false));
		for (let lat = -60; lat <= 60; lat += 30)
			grid.push(makeLine('', [[-180, lat], [180, lat]], false));
		return { land: land, grid: grid };
	},

	// Path data for the visible side; highlighted holds the numeric ids of active countries.
	paths(shape, view, cx, cy, r, highlighted) {
		const cam = makeCamera(view, cx, cy, r);
		const land = [];
		const active = [];
		const border = [];
		const grid = [];
		shape.land.forEach((l) => addLine(cam, l, highlighted[l.id] ? active : land, border));
		shape.grid.forEach((l) => addLine(cam, l, null, grid));
		return { land: land.join(''), active: active.join(''), border: border.join(''), grid: grid.join('') };
	},

	// Screen position of a [lon, lat]; the third value is above 0 on the visible side.
	locate(ll, view, cx, cy, r) {
		const cam = makeCamera(view, cx, cy, r);
		const v = toVec(ll[0], ll[1]);
		return [cx + r * dot3(v, cam.east), cy - r * dot3(v, cam.north), dot3(v, cam.out)];
	}
});
