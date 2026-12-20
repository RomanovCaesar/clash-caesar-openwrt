# Top-level block operations on a Clash YAML profile, for busybox awk.
#   awk -v op=keys   -f yaml.awk file              print the top-level keys, one per line
#   awk -v op=strip  -v list=a,b -f yaml.awk f     drop the blocks of the listed keys
#   awk -v op=pick   -v list=a,b -f yaml.awk f     keep only the blocks of the listed keys
#   awk -v op=probes -v ports="p0 ..." -f yaml.awk append hidden exit-probe groups & listeners
# -v rename=1 turns include-all-proxies into include-all (templates).
# A block is a key at column 0 plus every following line that is indented, blank,
# a comment, or a block-sequence item written at column 0 ("- x" under "rules:").

function emit_probe_groups(ind,    j) {
	for (j = 1; j <= nports; j++) {
		printf "%s- name: __caesar_probe_%d\n", ind, j - 1
		printf "%s  type: select\n", ind
		printf "%s  proxies:\n", ind
		printf "%s    - DIRECT\n", ind
		printf "%s  include-all: true\n", ind
		printf "%s  hidden: true\n", ind
	}
	done_pg = 1
}

function emit_probe_listeners(ind,    j) {
	for (j = 1; j <= nports; j++) {
		printf "%s- name: __caesar_probe_%d\n", ind, j - 1
		printf "%s  type: mixed\n", ind
		printf "%s  listen: 127.0.0.1\n", ind
		printf "%s  port: %s\n", ind, port_arr[j]
		printf "%s  udp: false\n", ind
		printf "%s  proxy: __caesar_probe_%d\n", ind, j - 1
	}
	done_ls = 1
}

function flush_probes() {
	if (cur == "proxy-groups" && !done_pg)
		emit_probe_groups(pg_ind_set ? pg_ind : "  ")
	else if (cur == "listeners" && !done_ls)
		emit_probe_listeners(ls_ind_set ? ls_ind : "  ")
}

BEGIN {
	n = split(list, a, ",")
	for (i = 1; i <= n; i++) if (a[i] != "") want[a[i]] = 1
	nports = split(ports, port_arr, " ")
	cur = ""
}
NR == 1 { sub(/^\357\273\277/, "") }
{ sub(/\r$/, "") }
/^(---|\.\.\.)([ \t]|$)/ { next }
/^[^ \t#]/ && !/^-([ \t]|$)/ {
	if (op == "probes") flush_probes()
	k = $0
	if (k ~ /^"/) { k = substr(k, 2); k = substr(k, 1, index(k, "\"") - 1) }
	else if (k ~ /^'/) { k = substr(k, 2); k = substr(k, 1, index(k, "'") - 1) }
	else {
		i = index(k, ":")
		if (i == 0) { bad = 1; k = "" }
		else { k = substr(k, 1, i - 1); sub(/[ \t]+$/, "", k) }
	}
	cur = k
	if (op == "keys" && k != "" && !(k in seen)) { seen[k] = 1; print k }
	if (op == "probes" && (k == "proxy-groups" || k == "listeners")) {
		rest = substr($0, index($0, ":") + 1)
		sub(/[ \t]*#.*$/, "", rest)
		gsub(/[ \t]/, "", rest)
		if (rest == "[]") $0 = k ":"
	}
	hdr = 1
}
op == "keys" { next }
op == "probes" {
	if (!hdr && cur == "proxy-groups" && !pg_ind_set && /^[ ]*-([ \t]|$)/) {
		match($0, /^[ ]*/)
		pg_ind = substr($0, 1, RLENGTH)
		pg_ind_set = 1
	} else if (!hdr && cur == "listeners" && !ls_ind_set && /^[ ]*-([ \t]|$)/) {
		match($0, /^[ ]*/)
		ls_ind = substr($0, 1, RLENGTH)
		ls_ind_set = 1
	}
	hdr = 0
	print
	next
}
{
	keep = (cur in want)
	if (op == "strip") keep = !keep
	if (op == "pick" && cur == "") keep = 0
	if (!keep) next
	if (rename) sub(/include-all-proxies:/, "include-all:")
	print
}
END {
	if (op == "probes" && nports > 0) {
		flush_probes()
		if (!done_pg) {
			print "proxy-groups:"
			emit_probe_groups("  ")
		}
		if (!done_ls) {
			print "listeners:"
			emit_probe_listeners("  ")
		}
	}
	if (bad) exit 2
}
