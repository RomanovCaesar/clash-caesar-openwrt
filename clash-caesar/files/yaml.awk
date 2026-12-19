# Top-level block operations on a Clash YAML profile, for busybox awk.
#   awk -v op=keys  -f yaml.awk file            print the top-level keys, one per line
#   awk -v op=strip -v list=a,b -f yaml.awk f   drop the blocks of the listed keys
#   awk -v op=pick  -v list=a,b -f yaml.awk f   keep only the blocks of the listed keys
# -v rename=1 turns include-all-proxies into include-all (templates).
# A block is a key at column 0 plus every following line that is indented, blank,
# a comment, or a block-sequence item written at column 0 ("- x" under "rules:").
BEGIN {
	n = split(list, a, ",")
	for (i = 1; i <= n; i++) if (a[i] != "") want[a[i]] = 1
	cur = ""
}
NR == 1 { sub(/^\357\273\277/, "") }
{ sub(/\r$/, "") }
/^(---|\.\.\.)([ \t]|$)/ { next }
/^[^ \t#]/ && !/^-([ \t]|$)/ {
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
}
op == "keys" { next }
{
	keep = (cur in want)
	if (op == "strip") keep = !keep
	if (op == "pick" && cur == "") keep = 0
	if (!keep) next
	if (rename) sub(/include-all-proxies:/, "include-all:")
	print
}
END { if (bad) exit 2 }
