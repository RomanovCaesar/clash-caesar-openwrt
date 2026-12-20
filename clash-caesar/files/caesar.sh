#!/bin/sh
# Clash Caesar for OpenWrt: builds the Concord profile, manages the firewall,
# dnsmasq hand-off, subscriptions, templates and the core binary.
# The init script sources this file; LuCI runs it through rpcd.

. /lib/functions.sh
. /usr/share/libubox/jshn.sh

SHARE=/usr/share/clash-caesar
ETC=/etc/clash-caesar
RUN=/var/run/clash-caesar
SELF=$SHARE/caesar.sh
VERSION=$(cat "$SHARE/version" 2>/dev/null || echo dev)
NFT_TABLE=clash_caesar
# Fixed name: the fw4 include (/usr/share/nftables.d/chain-pre/forward) lets LAN traffic into it.
TUN_DEV=caesar-tun
DNSMASQ_FILE=clash-caesar.conf

# Top-level keys the plugin always owns: the profile's own values are dropped.
MANAGED=port,socks-port,mixed-port,redir-port,tproxy-port,allow-lan,bind-address,lan-allowed-ips,lan-disallowed-ips,authentication,skip-auth-prefixes,external-controller,external-controller-tls,external-controller-unix,external-controller-pipe,external-controller-cors,external-ui,external-ui-url,external-ui-name,external-doh-server,secret,mode,log-level,ipv6,routing-mark,interface-name,find-process-mode,dns,tun,iptables,profile,ebpf,auto-redir
# Keys a template takes over (same set as the desktop app and m-ui).
ROUTING=proxy-groups,rules,rule-providers,sub-rules
NODES=proxies,proxy-providers

log() { logger -t clash-caesar "$*"; echo "$*" >&2; }
die() { log "$*"; exit 1; }
yaml_awk() { awk -f "$SHARE/yaml.awk" "$@"; }
# Single-quoted YAML scalar.
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"; }

load() {
	config_load clash-caesar
	config_get_bool ENABLED main enabled 0
	config_get CORE main core_path /usr/bin/concord
	config_get REPO main core_repo mocchen/concord
	config_get HOMEDIR main home_dir "$ETC/data"
	config_get PROFILE main profile ''
	config_get_bool TEMPLATES main template_enabled 0
	config_get VARIANT main template_variant cn
	case "$VARIANT" in cn|ru|ir) ;; *) VARIANT=cn ;; esac
	config_get_bool OVERRIDE main template_override 0
	config_get MODE main mode rule
	config_get LOG_LEVEL main log_level warning
	config_get_bool IPV6 main ipv6 0
	config_get MIXED_PORT main mixed_port 7890
	config_get TPROXY_PORT main tproxy_port 7894
	config_get DNS_PORT main dns_port 7874
	config_get CTL_PORT main controller_port 9090
	config_get SECRET main secret ''
	config_get MEMORY_LIMIT main memory_limit ''
	config_get_bool SNIFFER main sniffer 0
	if [ -n "$(uci -q get clash-caesar.sniffer)" ]; then
		config_get_bool SNIFFER sniffer enable 0
	fi
	config_get_bool SNIFFER_OVERRIDE sniffer override_destination 1
	config_get_bool SNIFFER_FORCE_DNS sniffer force_dns_mapping 1
	config_get_bool SNIFFER_PURE_IP sniffer parse_pure_ip 1
	config_get SNIFFER_HTTP_PORTS sniffer http_ports '80, 8080-8880'
	config_get SNIFFER_TLS_PORTS sniffer tls_ports '443, 8443'
	config_get SNIFFER_QUIC_PORTS sniffer quic_ports '443, 8443'
	config_get DL_PROXY main download_proxy ''
	config_get GEO_DAYS main geo_update 7
	config_get_bool NODE_GEO main node_geo 1
	config_get IPINFO_TOKEN main ipinfo_token ''
	config_get_bool TRAFFIC_STATS main traffic_stats 1
	config_get_bool TRANSPARENT proxy transparent 1
	config_get_bool UDP proxy udp 1
	config_get_bool ROUTER_PROXY proxy router_proxy 0
	config_get_bool HIJACK proxy dns_hijack 1
	config_get FWMARK proxy fwmark 0x162
	config_get TABLE proxy route_table 162
	config_get ROUTING_MARK proxy routing_mark 0x163
	config_get METHOD proxy method tproxy
	config_get TUN_MARK proxy tun_fwmark 0x164
	config_get TUN_TABLE proxy tun_table 164
	# What the transparent proxy needs: TPROXY for TCP (tproxy, mixed) and/or the TUN device.
	TP_ON=0
	TUN_ON=0
	if [ "$TRANSPARENT" = 1 ]; then
		case "$METHOD" in
			tun) TUN_ON=1 ;;
			mixed) TP_ON=1; [ "$UDP" = 1 ] && TUN_ON=1 ;;
			*) METHOD=tproxy; TP_ON=1 ;;
		esac
	fi
	config_get DNS_MODE dns mode fake-ip
	config_get FAKE_RANGE dns fake_ip_range 198.18.0.1/16
	config_get_bool RESPECT dns respect_rules 0
}

ensure_secret() {
	[ -n "$SECRET" ] && return 0
	SECRET=$(tr -d '-' < /proc/sys/kernel/random/uuid)
	uci -q set clash-caesar.main.secret="$SECRET" && uci -q commit clash-caesar
}

# ---- profile generation ----

# First meaningful line of a file, to spot JSON or share-link lists.
first_line() { sed -n -e '/^[[:space:]]*$/d' -e '/^[[:space:]]*#/d' -e 'p;q' "$1"; }

# check_yaml <file> <required keys regex> <message when missing>
check_yaml() {
	local keys
	case "$(first_line "$1")" in
		'{'*|'['*) echo "JSON / flow-style YAML is not supported"; return 1 ;;
	esac
	keys=$(yaml_awk -v op=keys "$1") || { echo "Not a Clash YAML profile"; return 1; }
	echo "$keys" | grep -qxE "$2" || { echo "$3"; return 1; }
}
check_profile() { check_yaml "$1" 'proxies|proxy-providers' 'Not a Clash profile: no proxies or proxy-providers (share-link and base64 lists are not supported)'; }
check_template() {
	local keys
	check_yaml "$1" 'proxy-groups|rules' 'Not a template: no proxy-groups or rules' || return 1
	# Saved templates hold no nodes: those always come from the subscription.
	keys=$(yaml_awk -v op=keys "$1")
	! echo "$keys" | grep -qxE 'proxies|proxy-providers' || { echo "A template cannot contain nodes (proxies, proxy-providers)"; return 1; }
}

# Template file for a profile section, empty for none. As in the desktop app and m-ui:
# - templates off: none, the profile runs exactly as the subscription wrote it;
# - a profile follows the default template unless it names its own (or none);
# - a template that was deleted counts as "follow the default"; a deleted default is the built-in one.
template_file() {
	local t
	[ "$TEMPLATES" = 1 ] || return 0
	config_get t "$1" template ''
	if [ -n "$t" ] && _template_path "$t"; then return 0; fi
	config_get t main template builtin
	_template_path "$t" || _template_path builtin
}
_template_path() {
	case "$1" in
		none) ;;
		builtin) echo "$SHARE/templates/$VARIANT.yaml" ;;
		cn|ru|ir) echo "$SHARE/templates/$1.yaml" ;;  # 0.1.0 configs
		*) [ "$(uci -q get "clash-caesar.$1")" = template ] || return 1
		   echo "$ETC/templates/$1.yaml" ;;
	esac
}

# Drop files of profiles and templates whose section was deleted.
tidy_files() {
	local f s
	for f in "$ETC"/profiles/*.yaml "$ETC"/templates/*.yaml; do
		[ -e "$f" ] || continue
		s=${f##*/}
		s=${s%.yaml}
		[ -n "$(uci -q get "clash-caesar.$s")" ] || rm -f "$f" "${f%.yaml}.info"
	done
}

LIST_N=0
_count() { LIST_N=$((LIST_N + 1)); }
_item() { printf '%s- %s\n' "$2" "$(q "$1")"; }
# emit_list <section> <option> <yaml key> <indent>
emit_list() {
	LIST_N=0
	config_list_foreach "$1" "$2" _count
	[ "$LIST_N" -gt 0 ] || return 0
	printf '%s%s:\n' "$4" "$3"
	config_list_foreach "$1" "$2" _item "$4  "
}

overrides() {
	local v6=false
	[ "$IPV6" = 1 ] && v6=true
	echo "# ---- managed by Clash Caesar for OpenWrt ----"
	echo "mixed-port: $MIXED_PORT"
	[ "$TP_ON" = 1 ] && echo "tproxy-port: $TPROXY_PORT"
	echo "allow-lan: true"
	echo "bind-address: '*'"
	echo "mode: $MODE"
	echo "log-level: $LOG_LEVEL"
	echo "ipv6: $v6"
	echo "external-controller: '0.0.0.0:$CTL_PORT'"
	echo "secret: $(q "$SECRET")"
	echo "external-controller-cors:"
	echo "  allow-origins:"
	echo "    - '*'"
	echo "  allow-private-network: true"
	echo "routing-mark: $((ROUTING_MARK))"
	if [ "$TUN_ON" = 1 ]; then
		# The plugin routes marked traffic into the device itself (route_up), so the core's
		# auto-route stays off; routing-mark keeps the core's own traffic out of it.
		# DNS is not hijacked here: dnsmasq already hands LAN queries to the core.
		echo "tun:"
		echo "  enable: true"
		echo "  device: $TUN_DEV"
		echo "  auto-route: false"
		echo "  auto-detect-interface: false"
		echo "  dns-hijack: []"
	fi
	echo "find-process-mode: off"
	echo "profile:"
	echo "  store-selected: true"
	echo "  store-fake-ip: true"
	echo "dns:"
	echo "  enable: true"
	echo "  listen: '0.0.0.0:$DNS_PORT'"
	echo "  ipv6: $v6"
	echo "  enhanced-mode: $DNS_MODE"
	if [ "$DNS_MODE" = fake-ip ]; then
		echo "  fake-ip-range: $FAKE_RANGE"
		emit_list dns fake_ip_filter fake-ip-filter '  '
	fi
	[ "$RESPECT" = 1 ] && echo "  respect-rules: true"
	emit_list dns default_nameserver default-nameserver '  '
	emit_list dns nameserver nameserver '  '
	emit_list dns fallback fallback '  '
	emit_list dns proxy_server_nameserver proxy-server-nameserver '  '
	emit_list dns direct_nameserver direct-nameserver '  '
	if [ "$SNIFFER" = 1 ]; then
		local b_ov=false b_fd=false b_pi=false hp tp qp
		[ "$SNIFFER_OVERRIDE" = 1 ] && b_ov=true
		[ "$SNIFFER_FORCE_DNS" = 1 ] && b_fd=true
		[ "$SNIFFER_PURE_IP" = 1 ] && b_pi=true
		hp=$(printf '%s' "$SNIFFER_HTTP_PORTS" | tr ',' '\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' | awk '{ printf "%s%s", (NR > 1 ? ", " : ""), $0 }')
		tp=$(printf '%s' "$SNIFFER_TLS_PORTS" | tr ',' '\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' | awk '{ printf "%s%s", (NR > 1 ? ", " : ""), $0 }')
		qp=$(printf '%s' "$SNIFFER_QUIC_PORTS" | tr ',' '\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' | awk '{ printf "%s%s", (NR > 1 ? ", " : ""), $0 }')
		echo "sniffer:"
		echo "  enable: true"
		echo "  force-dns-mapping: $b_fd"
		echo "  parse-pure-ip: $b_pi"
		echo "  override-destination: $b_ov"
		if [ -n "$hp" ] || [ -n "$tp" ] || [ -n "$qp" ]; then
			echo "  sniff:"
			[ -n "$hp" ] && echo "    HTTP: { ports: [$hp], override-destination: $b_ov }"
			[ -n "$tp" ] && echo "    TLS: { ports: [$tp] }"
			[ -n "$qp" ] && echo "    QUIC: { ports: [$qp] }"
		fi
		emit_list sniffer force_domain force-domain '  '
		emit_list sniffer skip_domain skip-domain '  '
		emit_list sniffer skip_src_address skip-src-address '  '
		emit_list sniffer skip_dst_address skip-dst-address '  '
	fi
}

probe_ports() {
	[ "$NODE_GEO" = 1 ] || { rm -f "$RUN/probe.ports"; return 0; }
	if [ -s "$RUN/probe.ports" ] && [ -n "$(core_pid)" ]; then
		cat "$RUN/probe.ports"
		return 0
	fi
	local p=17890 out= n=0
	while [ $n -lt 4 ] && [ $p -lt 28000 ]; do
		if [ "$p" != "$MIXED_PORT" ] && [ "$p" != "$TPROXY_PORT" ] && [ "$p" != "$DNS_PORT" ] && [ "$p" != "$CTL_PORT" ] && ! listening tcp "$p"; then
			out="${out:+$out }$p"
			n=$((n + 1))
		fi
		p=$((p + 1))
	done
	[ $n -eq 4 ] || return 0
	echo "$out" > "$RUN/probe.ports"
	echo "$out"
}

generate() {
	local src tpl ports managed=$MANAGED out=$RUN/config.yaml tmp=$RUN/config.yaml.tmp raw=$RUN/config.yaml.raw
	[ -n "$PROFILE" ] || die "No active profile: add one on the Profiles page"
	src=$ETC/profiles/$PROFILE.yaml
	[ -s "$src" ] || die "The active profile has not been downloaded yet"
	[ "$TUN_ON" = 0 ] || tun_ready || die "TUN needs the kmod-tun package: install it on the Settings page"
	tpl=$(template_file "$PROFILE")
	[ -z "$tpl" ] || [ -s "$tpl" ] || die "Template file missing: $tpl (update the template)"
	[ "$SNIFFER" = 1 ] && managed="$managed,sniffer"
	tidy_files
	ensure_secret
	mkdir -p "$RUN" && chmod 700 "$RUN"
	ports=$(probe_ports)
	{
		if [ -z "$tpl" ]; then
			yaml_awk -v op=strip -v list="$managed" "$src"
		elif [ "$OVERRIDE" = 1 ]; then
			yaml_awk -v op=pick -v list="$NODES" "$src"
			yaml_awk -v op=strip -v list="$managed,$NODES" -v rename=1 "$tpl"
		else
			yaml_awk -v op=strip -v list="$managed,$ROUTING" "$src"
			yaml_awk -v op=pick -v list="$ROUTING" -v rename=1 "$tpl"
		fi
		overrides
	} > "$raw" || { rm -f "$raw"; die "Failed to build the profile"; }
	if [ -n "$ports" ]; then
		yaml_awk -v op=probes -v ports="$ports" "$raw" > "$tmp" || { rm -f "$raw" "$tmp"; die "Failed to build the profile"; }
		rm -f "$raw"
	else
		mv "$raw" "$tmp"
	fi
	chmod 600 "$tmp"
	mv "$tmp" "$out"
}

# ---- firewall (nftables: TPROXY and/or a TUN device) ----

# nft element list from a UCI list: elems <section> <option> <filter: v4|v6|mac>
ELEMS=
_elem() {
	case "$2" in
		v4) case "$1" in *:*) return ;; esac ;;
		v6) case "$1" in *:*) ;; *) return ;; esac ;;
	esac
	ELEMS="${ELEMS:+$ELEMS, }$1"
}
elems() {
	ELEMS=
	config_list_foreach "$1" "$2" _elem "$3"
	[ -n "$ELEMS" ] && printf 'elements = { %s }' "$ELEMS"
}
_iface() { ELEMS="${ELEMS:+$ELEMS, }\"$1\""; }
lan_ifaces() {
	ELEMS=
	config_list_foreach proxy lan_iface _iface
	[ -n "$ELEMS" ] || ELEMS='"br-lan"'
	echo "$ELEMS"
}

fake_net() {
	local IP NETMASK BROADCAST NETWORK PREFIX
	eval "$(/bin/ipcalc.sh "$FAKE_RANGE")"
	echo "$NETWORK/$PREFIX"
}

# TPROXY: marked packets are delivered locally (the core's tproxy socket picks them up).
# TUN: marked packets are routed out of the core's TUN device.
route_up() {
	if [ "$TP_ON" = 1 ]; then
		ip rule del fwmark "$FWMARK" lookup "$TABLE" 2>/dev/null
		ip rule add fwmark "$FWMARK" lookup "$TABLE"
		ip route replace local default dev lo table "$TABLE"
		if [ "$IPV6" = 1 ]; then
			ip -6 rule del fwmark "$FWMARK" lookup "$TABLE" 2>/dev/null
			ip -6 rule add fwmark "$FWMARK" lookup "$TABLE"
			ip -6 route replace local default dev lo table "$TABLE"
		fi
	fi
	if [ "$TUN_ON" = 1 ]; then
		[ -d "/sys/class/net/$TUN_DEV" ] || { log "TUN device $TUN_DEV is missing"; return 1; }
		# Replies come back on the device from addresses routed elsewhere.
		echo 0 > "/proc/sys/net/ipv4/conf/$TUN_DEV/rp_filter" 2>/dev/null
		ip rule del fwmark "$TUN_MARK" lookup "$TUN_TABLE" 2>/dev/null
		ip rule add fwmark "$TUN_MARK" lookup "$TUN_TABLE"
		ip route replace default dev "$TUN_DEV" table "$TUN_TABLE"
		if [ "$IPV6" = 1 ]; then
			ip -6 rule del fwmark "$TUN_MARK" lookup "$TUN_TABLE" 2>/dev/null
			ip -6 rule add fwmark "$TUN_MARK" lookup "$TUN_TABLE"
			ip -6 route replace default dev "$TUN_DEV" table "$TUN_TABLE"
		fi
	fi
	return 0
}

route_down() {
	local m t
	for m in "$FWMARK:$TABLE" "$TUN_MARK:$TUN_TABLE"; do
		t=${m#*:}
		m=${m%%:*}
		while ip rule del fwmark "$m" lookup "$t" 2>/dev/null; do :; done
		ip route flush table "$t" 2>/dev/null
		while ip -6 rule del fwmark "$m" lookup "$t" 2>/dev/null; do :; done
		ip -6 route flush table "$t" 2>/dev/null
	done
}

# The verdicts for traffic that goes to the core, per method: proxy_verdicts <prerouting|output> [match]
proxy_verdicts() {
	local m=${2:+$2 }
	if [ "$1" = prerouting ]; then
		[ "$TP_ON" = 1 ] && echo "		${m}meta l4proto tcp tproxy to :$TPROXY_PORT meta mark set $FWMARK accept"
		if [ "$METHOD" = tproxy ]; then
			[ "$UDP" = 1 ] && echo "		${m}meta l4proto udp tproxy to :$TPROXY_PORT meta mark set $FWMARK accept"
		elif [ "$TUN_ON" = 1 ]; then
			[ "$TP_ON" = 1 ] || echo "		${m}meta l4proto tcp meta mark set $TUN_MARK accept"
			[ "$UDP" = 1 ] && echo "		${m}meta l4proto udp meta mark set $TUN_MARK accept"
		fi
	else
		# Output: a changed mark reroutes the packet (to lo for TPROXY, to the device for TUN).
		[ "$TP_ON" = 1 ] && echo "		${m}meta l4proto tcp meta mark set $FWMARK"
		if [ "$METHOD" = tproxy ]; then
			[ "$UDP" = 1 ] && echo "		${m}meta l4proto udp meta mark set $FWMARK"
		elif [ "$TUN_ON" = 1 ]; then
			[ "$TP_ON" = 1 ] || echo "		${m}meta l4proto tcp meta mark set $TUN_MARK"
			[ "$UDP" = 1 ] && echo "		${m}meta l4proto udp meta mark set $TUN_MARK"
		fi
	fi
	return 0
}

fw_rules() {
	local lan skip6
	lan=$(lan_ifaces)
	[ "$IPV6" = 1 ] || skip6='meta nfproto ipv6 return'
	cat <<EOF
table inet $NFT_TABLE
delete table inet $NFT_TABLE
table inet $NFT_TABLE {
	set local4 {
		type ipv4_addr; flags interval; auto-merge
		elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 224.0.0.0/4, 240.0.0.0/4 }
	}
	set local6 {
		type ipv6_addr; flags interval; auto-merge
		elements = { ::/127, ::ffff:0:0/96, 64:ff9b::/96, 100::/64, fc00::/7, fe80::/10, ff00::/8 }
	}
	set skip_src4 { type ipv4_addr; flags interval; auto-merge; $(elems proxy bypass_src v4) }
	set skip_src6 { type ipv6_addr; flags interval; auto-merge; $(elems proxy bypass_src v6) }
	set skip_mac { type ether_addr; $(elems proxy bypass_mac mac) }

	chain prerouting {
		type filter hook prerouting priority mangle; policy accept;
		iifname "$TUN_DEV" return
		iifname "lo" meta mark $FWMARK goto proxy
$([ "$DNS_MODE" = fake-ip ] && printf "\t\tip daddr %s goto proxy\n" "$(fake_net)")
		iifname { $lan } goto lan
	}
	chain lan {
		ct direction reply return
		ether saddr @skip_mac return
		ip saddr @skip_src4 return
		ip6 saddr @skip_src6 return
		fib daddr type local return
		$([ "$HIJACK" = 1 ] && echo 'meta l4proto { tcp, udp } th dport 53 return')
		goto proxy
	}
	chain proxy {
		$skip6
		ip daddr @local4 return
		ip6 daddr @local6 return
$(proxy_verdicts prerouting)
	}
	chain output {
		type route hook output priority mangle; policy accept;
		meta mark $ROUTING_MARK return
		ct direction reply return
EOF
	if [ "$ROUTER_PROXY" = 1 ]; then
		cat <<EOF
		$skip6
		ip daddr @local4 return
		ip6 daddr @local6 return
EOF
		proxy_verdicts output
	elif [ "$DNS_MODE" = fake-ip ]; then
		# The router resolves through dnsmasq too, so its own fake-ip traffic must reach the core.
		proxy_verdicts output "ip daddr $(fake_net)"
	fi
	echo "	}"
	if [ "$HIJACK" = 1 ]; then
		cat <<EOF
	chain dns_hijack {
		type nat hook prerouting priority dstnat; policy accept;
		iifname { $lan } meta l4proto { tcp, udp } th dport 53 fib daddr type != local redirect to :53
	}
EOF
	fi
	echo "}"
}

fw_start() {
	[ "$TRANSPARENT" = 1 ] || return 0
	mkdir -p "$RUN"
	fw_rules > "$RUN/fw.nft"
	nft -f "$RUN/fw.nft" || { log "Failed to load nftables rules ($RUN/fw.nft)"; return 1; }
	[ "$TUN_ON" = 1 ] && fw4_allow_tun
	route_up
}

# fw4 drops forwarding to interfaces outside its zones. The package's include file adds the
# accept rules whenever fw4 loads; until fw4 is next reloaded after install, add them here.
fw4_allow_tun() {
	nft list chain inet fw4 forward >/dev/null 2>&1 || return 0
	nft list chain inet fw4 forward | grep -q "oifname \"$TUN_DEV\"" && return 0
	nft insert rule inet fw4 forward iifname "$TUN_DEV" accept
	nft insert rule inet fw4 forward oifname "$TUN_DEV" accept
}

# TUN needs /dev/net/tun (package kmod-tun).
tun_ready() {
	[ -c /dev/net/tun ] && return 0
	modprobe tun 2>/dev/null || insmod tun 2>/dev/null
	[ -c /dev/net/tun ] && return 0
	grep -q '^tun ' /proc/modules 2>/dev/null || return 1
	mkdir -p /dev/net && mknod /dev/net/tun c 10 200 2>/dev/null
	[ -c /dev/net/tun ]
}

install_tun() {
	tun_ready && { echo "kmod-tun is already installed"; return 0; }
	if command -v apk >/dev/null 2>&1; then
		apk add kmod-tun || { apk update && apk add kmod-tun; } || die "Installing kmod-tun failed"
	elif command -v opkg >/dev/null 2>&1; then
		opkg install kmod-tun || { opkg update && opkg install kmod-tun; } || die "Installing kmod-tun failed"
	else
		die "No package manager found: install kmod-tun yourself"
	fi
	tun_ready || die "kmod-tun is installed but /dev/net/tun is missing: reboot the router"
	log "kmod-tun installed"
}

fw_stop() {
	nft delete table inet "$NFT_TABLE" 2>/dev/null
	route_down
}

# ---- dnsmasq hand-off ----

dnsmasq_dirs() {
	{
		ls -d /tmp/dnsmasq.d /tmp/dnsmasq.*.d 2>/dev/null
		uci -q show dhcp | sed -n "s/^dhcp\.[^.]*\.confdir='\(.*\)'$/\1/p"
	} | sort -u | while read -r d; do [ -d "$d" ] && echo "$d"; done
}

dns_start() {
	[ "$TRANSPARENT" = 1 ] || return 0
	local d n=0
	for d in $(dnsmasq_dirs); do
		printf 'no-resolv\nserver=127.0.0.1#%s\n' "$DNS_PORT" > "$d/$DNSMASQ_FILE"
		n=$((n + 1))
	done
	[ "$n" -gt 0 ] || { log "No dnsmasq conf-dir found; point DNS at port $DNS_PORT yourself"; return 0; }
	/etc/init.d/dnsmasq restart >/dev/null 2>&1
}

dns_stop() {
	local d found=0
	for d in $(dnsmasq_dirs); do
		[ -f "$d/$DNSMASQ_FILE" ] && rm -f "$d/$DNSMASQ_FILE" && found=1
	done
	[ "$found" = 1 ] && /etc/init.d/dnsmasq restart >/dev/null 2>&1
	return 0
}

# ---- service hooks (called by the init script) ----

core_pid() {
	ubus call service list '{"name":"clash-caesar"}' 2>/dev/null |
		jsonfilter -e '@["clash-caesar"].instances.core.pid' 2>/dev/null
}

# listening <tcp|udp> <port>: checks /proc so nothing extra is needed.
listening() {
	local hex files
	hex=$(printf ':%04X' "$2")
	if [ "$1" = tcp ]; then files="/proc/net/tcp /proc/net/tcp6"; else files="/proc/net/udp /proc/net/udp6"; fi
	# shellcheck disable=SC2086
	awk -v p="$hex" -v t="$1" 'substr($2, length($2) - 4) == p && (t == "udp" || $4 == "0A") { f = 1 } END { exit !f }' $files 2>/dev/null
}

post_start() {
	echo $$ > "$RUN/post_start.pid"
	local i=0 pid
	# Loading rule providers can take a while; geodata downloads (launch) do not count.
	while [ $i -lt 300 ]; do
		if [ -f "$RUN/geo.busy" ] && kill -0 "$(cat "$RUN/geo.busy")" 2>/dev/null; then
			sleep 2
			continue
		fi
		pid=$(core_pid)
		[ -n "$pid" ] || { sleep 1; i=$((i + 1)); continue; }
		if listening tcp "$CTL_PORT" && { [ "$TRANSPARENT" = 0 ] || { { [ "$TP_ON" = 0 ] || listening tcp "$TPROXY_PORT"; } &&
			{ [ "$TUN_ON" = 0 ] || [ -d "/sys/class/net/$TUN_DEV" ]; } && listening udp "$DNS_PORT"; }; }; then
			fw_start && dns_start
			cron_set 1
			log "Core is up (pid $pid)"
			probe_bg 3 0
			traffic_start
			rm -f "$RUN/post_start.pid"
			return 0
		fi
		sleep 1
		i=$((i + 1))
	done
	rm -f "$RUN/post_start.pid"
	log "Core did not open its ports within 300s; transparent proxy not applied"
	return 1
}

pre_stop() {
	[ -f "$RUN/post_start.pid" ] && kill "$(cat "$RUN/post_start.pid")" 2>/dev/null
	[ -f "$RUN/probe.pid" ] && kill "$(cat "$RUN/probe.pid")" 2>/dev/null
	traffic_stop
	rm -f "$RUN/post_start.pid" "$RUN/launch.at" "$RUN/probe.pid" "$RUN/probe.ports" "$RUN/probe.again" "$RUN/probe.force" "$RUN/node-geo.json"
	fw_stop
	dns_stop
	cron_set 0
}

cron_set() {
	local tab=/etc/crontabs/root line="17 * * * * $SELF auto_update"
	if [ "$1" = 1 ]; then
		grep -qF "$line" "$tab" 2>/dev/null && return 0
		mkdir -p /etc/crontabs
		sed -i "\|$SELF|d" "$tab" 2>/dev/null
		echo "$line" >> "$tab"
	else
		grep -qF "$SELF" "$tab" 2>/dev/null || return 0
		sed -i "\|$SELF|d" "$tab"
	fi
	/etc/init.d/cron restart >/dev/null 2>&1
}

# Settings that only take effect on a full restart: the process, its listeners, firewall and dnsmasq.
restart_key() {
	uci -q show clash-caesar.proxy
	for o in enabled core_path home_dir memory_limit ipv6 mixed_port tproxy_port dns_port controller_port secret node_geo; do
		echo "$o=$(uci -q get clash-caesar.main.$o)"
	done
	echo "dns=$(uci -q get clash-caesar.dns.mode) $(uci -q get clash-caesar.dns.fake_ip_range)"
}

# Re-read the profile without restarting (subscription or template change).
hup() {
	[ -n "$(core_pid)" ] || return 0
	generate
	# A new template may use geodata the core has never needed.
	geo_ensure 2>/dev/null || true
	ubus call service signal '{"name":"clash-caesar","instance":"core","signal":1}' >/dev/null 2>&1
	log "Profile reloaded"
	probe_bg 3 0
	if [ "$TRAFFIC_STATS" = 1 ]; then traffic_start; else traffic_stop; fi
}

traffic_start() {
	[ "$TRAFFIC_STATS" = 1 ] || return 0
	command -v ucode >/dev/null 2>&1 || return 0
	if [ -f "$RUN/traffic.pid" ] && kill -0 "$(cat "$RUN/traffic.pid")" 2>/dev/null; then
		return 0
	fi
	"$SELF" _traffic_worker < /dev/null > /dev/null 2>&1 1000>&- &
}

traffic_stop() {
	local pid i=0
	if [ -f "$RUN/traffic.pid" ]; then
		pid=$(cat "$RUN/traffic.pid")
		if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
			kill "$pid" 2>/dev/null
			while [ $i -lt 10 ] && kill -0 "$pid" 2>/dev/null; do
				sleep 1
				i=$((i + 1))
			done
		fi
		rm -f "$RUN/traffic.pid"
	fi
}

_traffic_worker() {
	[ "$TRAFFIC_STATS" = 1 ] && [ -n "$(core_pid)" ] || return 0
	mkdir -p "$RUN" "$ETC"
	if [ -f "$RUN/traffic.pid" ] && kill -0 "$(cat "$RUN/traffic.pid")" 2>/dev/null; then
		return 0
	fi
	echo $$ > "$RUN/traffic.pid"
	exec ucode "$SHARE/traffic.uc" "$CTL_PORT" "$SECRET"
}

traffic_clear() {
	traffic_stop
	rm -f "$RUN/traffic.json" "$ETC/traffic.json"
	[ -n "$(core_pid)" ] && [ "$TRAFFIC_STATS" = 1 ] && traffic_start
}

probe_bg() {
	[ "$NODE_GEO" = 1 ] || return 0
	command -v ucode >/dev/null 2>&1 || return 0
	"$SELF" _probe_worker "${1:-0}" "${2:-0}" < /dev/null > /dev/null 2>&1 1000>&- &
}

_probe_worker() {
	local delay=${1:-0} force=${2:-0}
	[ "$delay" -gt 0 ] 2>/dev/null && sleep "$delay"
	[ "$NODE_GEO" = 1 ] && [ -n "$(core_pid)" ] && [ -s "$RUN/probe.ports" ] || return 0
	mkdir -p "$RUN" "$ETC"
	if [ -f "$RUN/probe.pid" ] && kill -0 "$(cat "$RUN/probe.pid")" 2>/dev/null; then
		if [ "$force" = 1 ]; then touch "$RUN/probe.force"; else touch "$RUN/probe.again"; fi
		return 0
	fi
	echo $$ > "$RUN/probe.pid"
	rm -f "$RUN/probe.force" "$RUN/probe.again"
	while [ -n "$(core_pid)" ] && [ -s "$RUN/probe.ports" ]; do
		ucode "$SHARE/probe.uc" "$CTL_PORT" "$SECRET" "$(cat "$RUN/probe.ports" 2>/dev/null)" "$force" "$IPINFO_TOKEN" 2>/dev/null || true
		if [ -f "$RUN/probe.force" ]; then
			rm -f "$RUN/probe.force" "$RUN/probe.again"
			force=1
			load
			continue
		fi
		if [ -f "$RUN/probe.again" ]; then
			rm -f "$RUN/probe.again"
			force=0
			load
			continue
		fi
		break
	done
	rm -f "$RUN/probe.pid"
}

# procd runs this: fill in missing geodata, then become the core (same pid, so signals reach it).
launch() {
	local crashed=0
	# procd starting us again within a minute of the last exec means the core quit at once:
	# geodata the plugin cannot checksum gets downloaded again. pre_stop clears the stamp,
	# so a restart by hand does not count.
	[ -f "$RUN/launch.at" ] && [ $(($(date +%s) - $(cat "$RUN/launch.at"))) -lt 60 ] && crashed=1
	# post_start does not count download time against its port timeout.
	echo $$ > "$RUN/geo.busy"
	if ! geo_ensure "$crashed" 2>/dev/null; then
		rm -f "$RUN/geo.busy"
		# Without it the core would run its empty fallback profile. Quit; procd retries,
		# and the next interface ifup starts it again once procd gives up.
		logger -t clash-caesar "Geodata missing: GitHub and jsDelivr both failed, retrying in 30s"
		sleep 30
		exit 1
	fi
	rm -f "$RUN/geo.busy"
	date +%s > "$RUN/launch.at"
	set -- "$CORE" run -c "$RUN/config.yaml" -d "$HOMEDIR"
	[ -n "$MEMORY_LIMIT" ] && set -- "$@" --memory-limit "$((MEMORY_LIMIT * 1048576))"
	exec "$@"
}

# ---- geodata ----
# The core only downloads geodata from GitHub, and quits when that fails. The plugin fetches
# it first: GitHub, then jsDelivr hosts serving the same release branch. Mirror speed swings
# widely, so each try is capped and a crawling host hands over to the next one.
GEO_GITHUB=https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest
GEO_JSDELIVR="cdn fastly testingcf"
GEO_CAP=120

# "<file> <release asset>" for each database the generated profile uses.
geo_needed() {
	local c=$RUN/config.yaml
	[ -f "$c" ] || return 0
	grep -qiE 'geosite[,:]' "$c" && echo "GeoSite.dat geosite.dat"
	grep -qiE 'geoip[,:]' "$c" && echo "geoip.metadb geoip.metadb"
	grep -qiE 'ip-asn,' "$c" && echo "ASN.mmdb GeoLite2-ASN.mmdb"
}

# The file the core will read: an existing one under any name it accepts, else the default.
geo_file() {
	local f
	case "$1" in
		GeoSite.dat) set -- GeoSite.dat GeoSite.dat GEOSITE.dat ;;
		geoip.metadb) set -- geoip.metadb Country.mmdb geoip.db geoip.metadb GEOIP.metadb ;;
		*) set -- "$1" "$1" ;;
	esac
	local def=$1
	shift
	for f; do [ -s "$HOMEDIR/$f" ] && { echo "$f"; return 0; }; done
	echo "$def"
	return 1
}

# geo_fetch <url> <out> [via proxy]: fetch, but given up after GEO_CAP seconds.
geo_fetch() {
	local proxy= p w rc
	if [ "$3" = 1 ]; then
		if [ -n "$(core_pid)" ]; then proxy="http://127.0.0.1:$MIXED_PORT"; else proxy=$DL_PROXY; fi
	fi
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 15 --max-time "$GEO_CAP" ${proxy:+-x "$proxy"} -A "clash.caesar/v$VERSION" -o "$2" "$1"
		return
	fi
	uclient-fetch -q -T 20 --user-agent "clash.caesar/v$VERSION" -O "$2" "$1" &
	p=$!
	( sleep "$GEO_CAP"; kill $p 2>/dev/null ) &
	w=$!
	wait $p
	rc=$?
	kill $w 2>/dev/null
	return $rc
}

# geo_get <file> <asset> [via proxy]
geo_get() {
	local tmp=$HOMEDIR/.$1.part sum=$RUN/geo.sha256 src host want
	mkdir -p "$HOMEDIR"
	for host in github $GEO_JSDELIVR; do
		case "$host" in
			github) src=$GEO_GITHUB ;;
			*) src=https://$host.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release ;;
		esac
		rm -f "$tmp" "$sum"
		# The release publishes <asset>.sha256sum; a cut-off transfer must never be installed,
		# the core would crash on it.
		if geo_fetch "$src/$2.sha256sum" "$sum" "$3" && want=$(cut -d ' ' -f 1 "$sum") && [ ${#want} = 64 ] &&
			geo_fetch "$src/$2" "$tmp" "$3" && [ "$(sha256sum "$tmp" | cut -d ' ' -f 1)" = "$want" ]; then
			mv "$tmp" "$HOMEDIR/$1"
			echo "$want" > "$HOMEDIR/.$1.sha256"
			rm -f "$sum"
			host=${src#https://}; log "Geodata $1 downloaded from ${host%%/*}"
			return 0
		fi
		host=${src#https://}; log "Geodata $1: ${host%%/*} failed"
	done
	rm -f "$tmp" "$sum"
	return 1
}

# geo_ensure [crashed]: download what is missing or damaged. A file the plugin fetched is
# checked against the checksum saved with it (a damaged database crash-loops the core);
# after a crash, one without a saved checksum is fetched again as well.
geo_ensure() {
	local f a sum rc=0
	geo_needed > "$RUN/geo.list"
	while read -r f a; do
		if f=$(geo_file "$f"); then
			sum=$HOMEDIR/.$f.sha256
			if [ -f "$sum" ]; then
				[ "$(sha256sum "$HOMEDIR/$f" | cut -d ' ' -f 1)" = "$(cat "$sum")" ] && continue
				log "Geodata $f is damaged (checksum mismatch), downloading it again"
				rm -f "$HOMEDIR/$f" "$sum"
			else
				[ "$1" = 1 ] || continue
				log "Geodata $f: the core quit right after starting, downloading it again"
			fi
		fi
		geo_get "$f" "$a" 0 || rc=1
	done < "$RUN/geo.list"
	return $rc
}

# geo_update [days]: refresh databases older than <days> (all of them without it), then reload.
geo_update() {
	local f a age n=0 rc=0
	[ -f "$RUN/config.yaml" ] || ( generate ) > /dev/null || exit 1
	geo_needed > "$RUN/geo.list"
	[ -s "$RUN/geo.list" ] || { echo "The profile uses no geodata"; return 0; }
	while read -r f a; do
		f=$(geo_file "$f")
		if [ -n "$1" ] && [ -f "$HOMEDIR/$f" ]; then
			age=$(( $(date +%s) - $(date -r "$HOMEDIR/$f" +%s) ))
			[ "$age" -ge $(($1 * 86400)) ] || continue
		fi
		if geo_get "$f" "$a" 1; then n=$((n + 1)); else rc=1; fi
	done < "$RUN/geo.list"
	[ $n -gt 0 ] && hup
	[ $rc = 0 ] || die "Geodata download failed from GitHub and jsDelivr"
}

# ---- downloads ----

# fetch <url> <out> [ua] [header file] [via proxy 0|1]
# "Via proxy" uses the running core's mixed port, else the download proxy setting.
fetch() {
	local proxy=
	if [ "$5" = 1 ]; then
		if [ -n "$(core_pid)" ]; then proxy="http://127.0.0.1:$MIXED_PORT"; else proxy=$DL_PROXY; fi
	fi
	set -- "$1" "$2" "${3:-clash.caesar/v$VERSION}" "${4:-/dev/null}"
	if command -v curl >/dev/null 2>&1; then
		if [ -n "$proxy" ]; then
			curl -fsSL --connect-timeout 15 --max-time 600 --retry 2 -x "$proxy" -A "$3" -D "$4" -o "$2" "$1"
		else
			curl -fsSL --connect-timeout 15 --max-time 600 --retry 2 -A "$3" -D "$4" -o "$2" "$1"
		fi
	else
		# uclient-fetch cannot tunnel HTTPS through a proxy: go direct (install curl for proxy support).
		case "$1" in http:*) [ -n "$proxy" ] && export http_proxy="$proxy" ;; esac
		uclient-fetch -q -T 30 --user-agent "$3" -O "$2" "$1"
	fi
}

profile_ua() { echo "clash.caesar/v$VERSION (clash.meta)"; }

update_profile() {
	local sid=$1 url via type tmp hdr msg info
	config_get type "$sid" type url
	[ "$type" = url ] || die "This profile is a local file"
	config_get url "$sid" url
	[ -n "$url" ] || die "The profile has no URL"
	config_get_bool via "$sid" via_proxy 0
	mkdir -p "$RUN" "$ETC/profiles"
	tmp=$RUN/dl.$sid
	hdr=$tmp.hdr
	rm -f "$tmp" "$hdr"
	fetch "$url" "$tmp" "$(profile_ua)" "$hdr" "$via" || { rm -f "$tmp" "$hdr"; die "Download failed"; }
	msg=$(check_profile "$tmp") || { rm -f "$tmp" "$hdr"; die "Rejected: $msg"; }
	chmod 600 "$tmp"
	mv "$tmp" "$ETC/profiles/$sid.yaml"
	info=$(sed -n 's/^[Ss]ubscription-[Uu]serinfo:[[:space:]]*//p' "$hdr" 2>/dev/null | tr -d '\r' | head -n 1)
	[ -n "$info" ] && echo "$info" > "$ETC/profiles/$sid.info"
	rm -f "$hdr"
	log "Profile $sid updated"
	[ "$sid" = "$PROFILE" ] && hup
	return 0
}

import_profile() {
	local sid=$1 file=$2 msg
	[ -s "$file" ] || die "Nothing was uploaded"
	msg=$(check_profile "$file") || { rm -f "$file"; die "Rejected: $msg"; }
	mkdir -p "$ETC/profiles"
	mv "$file" "$ETC/profiles/$sid.yaml" && chmod 600 "$ETC/profiles/$sid.yaml"
	rm -f "$ETC/profiles/$sid.info"
	log "Profile $sid imported"
	[ "$sid" = "$PROFILE" ] && hup
	return 0
}

save_profile() {
	local sid=$1 file=$2 msg
	[ -s "$file" ] || die "Nothing was uploaded"
	[ "$(uci -q get "clash-caesar.$sid")" = profile ] || { rm -f "$file"; die "No such profile"; }
	msg=$(check_profile "$file") || { rm -f "$file"; die "Rejected: $msg"; }
	mkdir -p "$ETC/profiles"
	mv "$file" "$ETC/profiles/$sid.yaml" && chmod 600 "$ETC/profiles/$sid.yaml"
	log "Profile $sid saved"
	[ "$sid" = "$PROFILE" ] && hup
	return 0
}

# Templates are cleaned in the browser (LuCI loads a YAML parser, as the desktop app and m-ui
# clean with theirs): the router only downloads the raw file and stores what the page sends back.
TEMPLATE_RAW=/var/run/clash-caesar/template.raw
TEMPLATE_UPLOAD=/tmp/clash-caesar-template.yaml

fetch_template() {
	case "$1" in http://*|https://*) ;; *) die "Must start with http:// or https://" ;; esac
	mkdir -p "$RUN"
	rm -f "$TEMPLATE_RAW"
	fetch "$1" "$TEMPLATE_RAW.tmp" "$(profile_ua)" || { rm -f "$TEMPLATE_RAW.tmp"; die "Download failed"; }
	[ "$(wc -c < "$TEMPLATE_RAW.tmp")" -le 2097152 ] || { rm -f "$TEMPLATE_RAW.tmp"; die "The template is larger than 2 MB"; }
	mv "$TEMPLATE_RAW.tmp" "$TEMPLATE_RAW"
	echo "Downloaded $(wc -c < "$TEMPLATE_RAW") bytes"
}

# save_template <sid|new> [name] [url]: store the uploaded template; "new" adds the section too.
# Committed at once, like importing in the desktop app.
save_template() {
	local sid=$1 msg
	[ -s "$TEMPLATE_UPLOAD" ] || die "Nothing was uploaded"
	msg=$(check_template "$TEMPLATE_UPLOAD") || { rm -f "$TEMPLATE_UPLOAD"; die "Rejected: $msg"; }
	if [ "$sid" = new ]; then
		[ -n "$2" ] || { rm -f "$TEMPLATE_UPLOAD"; die "The template needs a name"; }
		sid=$(uci add clash-caesar template) || die "Cannot add the template"
		uci set "clash-caesar.$sid.name=$2"
		[ -z "$3" ] || uci set "clash-caesar.$sid.url=$3"
		uci commit clash-caesar
	else
		[ "$(uci -q get "clash-caesar.$sid")" = template ] || { rm -f "$TEMPLATE_UPLOAD"; die "No such template"; }
	fi
	mkdir -p "$ETC/templates"
	mv "$TEMPLATE_UPLOAD" "$ETC/templates/$sid.yaml"
	rm -f "$TEMPLATE_RAW"
	log "Template $sid saved"
	echo "$sid"
	# Reload only when the running profile uses it.
	load
	[ "$(template_file "$PROFILE")" = "$ETC/templates/$sid.yaml" ] && hup >&2
	return 0
}

_auto() {
	local sid=$1 type hours file age
	config_get type "$sid" type url
	config_get hours "$sid" auto_update 0
	[ "$type" = url ] && [ "${hours:-0}" -gt 0 ] 2>/dev/null || return 0
	file=$ETC/profiles/$sid.yaml
	if [ -f "$file" ]; then
		age=$(( $(date +%s) - $(date -r "$file" +%s) ))
		[ "$age" -ge $((hours * 3600)) ] || return 0
	fi
	( update_profile "$sid" ) || true
}
auto_update() {
	config_foreach _auto profile
	[ "${GEO_DAYS:-0}" -gt 0 ] 2>/dev/null && [ -n "$(core_pid)" ] && ( geo_update "$GEO_DAYS" ) > /dev/null 2>&1
	[ -n "$(core_pid)" ] && probe_bg 0 0
	return 0
}

# ---- core binary ----

asset_label() {
	case "$(uname -m)" in
		aarch64|arm64) echo arm64 ;;
		x86_64|amd64) echo x86_64 ;;
	esac
}

# Prints "<tag> <binary url>" of the newest (or given) release that has a build for this machine.
core_release() {
	local label api json url
	label=$(asset_label)
	[ -n "$label" ] || die "No Concord build is published for $(uname -m); build it yourself and set the core path"
	if [ -n "$1" ]; then api="https://api.github.com/repos/$REPO/releases/tags/$1"; else api="https://api.github.com/repos/$REPO/releases/latest"; fi
	mkdir -p "$RUN"
	fetch "$api" "$RUN/release.json" "" "" 1 || die "Cannot reach GitHub ($REPO)"
	json=$(cat "$RUN/release.json")
	rm -f "$RUN/release.json"
	url=$(jsonfilter -s "$json" -e '@.assets[*].browser_download_url' | grep -E "linux-$label-musl$" | head -n 1)
	[ -n "$url" ] || die "Release has no linux-$label-musl build"
	echo "$(jsonfilter -s "$json" -e '@.tag_name') $url"
}

core_latest() {
	local rel
	rel=$(core_release) || exit 1
	json_init
	json_add_string tag "${rel%% *}"
	json_add_string url "${rel#* }"
	json_add_string current "$(cat "$ETC/core.version" 2>/dev/null)"
	json_dump
}

# install_core <file> <version label>: checks the binary runs, then swaps it in.
install_core() {
	local tmp=$1 tag=$2 dir need free
	chmod 755 "$tmp"
	"$tmp" run -h >/dev/null 2>&1 || { rm -f "$tmp"; die "This core does not run on this router ($(uname -m))"; }
	dir=$(dirname "$CORE")
	mkdir -p "$dir"
	need=$(( $(wc -c < "$tmp") / 1024 + 1024 ))
	free=$(df -k "$dir" | awk 'NR == 2 { print $4 }')
	if [ "${free:-0}" -lt "$need" ] && [ -f "$CORE" ]; then
		# No room for two copies: the old core goes first.
		[ -n "$(core_pid)" ] && /etc/init.d/clash-caesar stop
		rm -f "$CORE"
		free=$(df -k "$dir" | awk 'NR == 2 { print $4 }')
	fi
	[ "${free:-0}" -ge "$need" ] || { rm -f "$tmp"; die "Not enough space in $dir (${need} KiB needed, ${free} KiB free)"; }
	# Copy beside the target first so the swap is a rename, even across filesystems.
	cp "$tmp" "$CORE.new" && rm -f "$tmp" && mv "$CORE.new" "$CORE" || { rm -f "$tmp" "$CORE.new"; die "Install failed"; }
	mkdir -p "$ETC"
	echo "$tag" > "$ETC/core.version"
	log "Concord $tag installed at $CORE"
	[ "$ENABLED" = 1 ] && /etc/init.d/clash-caesar restart
	return 0
}

core_update() {
	local rel tag url tmp want got
	rel=$(core_release "$1") || exit 1
	tag=${rel%% *}
	url=${rel#* }
	tmp=/tmp/concord.$$
	log "Downloading Concord $tag"
	fetch "$url" "$tmp" "" "" 1 || { rm -f "$tmp"; die "Download failed: GitHub may be blocked here. Set a download proxy (needs curl) or upload the core file"; }
	fetch "$url.sha256" "$tmp.sha256" "" "" 1 || { rm -f "$tmp" "$tmp.sha256"; die "Checksum download failed"; }
	want=$(awk '{ print $1; exit }' "$tmp.sha256")
	got=$(sha256sum "$tmp" | awk '{ print $1 }')
	rm -f "$tmp.sha256"
	[ -n "$want" ] && [ "$want" = "$got" ] || { rm -f "$tmp"; die "Checksum mismatch, nothing installed"; }
	install_core "$tmp" "$tag"
}

core_install() {
	[ -s "$1" ] || die "Nothing was uploaded"
	install_core "$1" "uploaded $(date +%Y-%m-%d)"
}

# ---- LuCI helpers ----

_file_info() {
	local f=$2/$1.yaml
	[ -f "$f" ] || return 0
	json_add_object "$1"
	json_add_int mtime "$(date -r "$f" +%s)"
	json_add_int size "$(wc -c < "$f")"
	[ -f "$2/$1.info" ] && json_add_string userinfo "$(cat "$2/$1.info")"
	json_close_object
}

status() {
	local pid rss=0 f
	pid=$(core_pid)
	[ -n "$pid" ] && rss=$(awk '/^VmRSS:/ { print $2 }' "/proc/$pid/status" 2>/dev/null)
	json_init
	json_add_string version "$VERSION"
	json_add_boolean enabled "$ENABLED"
	json_add_boolean running "$([ -n "$pid" ] && echo 1 || echo 0)"
	json_add_int pid "${pid:-0}"
	json_add_int rss_kb "${rss:-0}"
	json_add_string core_path "$CORE"
	json_add_boolean core_exists "$([ -x "$CORE" ] && echo 1 || echo 0)"
	json_add_string core_version "$(cat "$ETC/core.version" 2>/dev/null)"
	json_add_string arch "$(uname -m)"
	json_add_string asset "$(asset_label)"
	json_add_boolean firewall "$(nft list table inet "$NFT_TABLE" >/dev/null 2>&1 && echo 1 || echo 0)"
	json_add_boolean dnsmasq "$(ls /tmp/dnsmasq*.d/$DNSMASQ_FILE >/dev/null 2>&1 && echo 1 || echo 0)"
	json_add_string method "$METHOD"
	json_add_boolean tun "$([ -d "/sys/class/net/$TUN_DEV" ] && echo 1 || echo 0)"
	json_add_boolean tun_ready "$({ [ -c /dev/net/tun ] || grep -q '^tun ' /proc/modules 2>/dev/null; } && echo 1 || echo 0)"
	json_add_object profiles
	config_foreach _file_info profile "$ETC/profiles"
	json_close_object
	json_add_object templates
	config_foreach _file_info template "$ETC/templates"
	json_close_object
	json_add_object geo
	for f in GeoSite.dat GEOSITE.dat Country.mmdb geoip.db geoip.metadb GEOIP.metadb ASN.mmdb; do
		[ -s "$HOMEDIR/$f" ] || continue
		json_add_object "$f"
		json_add_int mtime "$(date -r "$HOMEDIR/$f" +%s)"
		json_add_int size "$(wc -c < "$HOMEDIR/$f")"
		json_close_object
	done
	json_close_object
	json_dump
}

check() {
	generate >/dev/null
	[ -x "$CORE" ] || die "Core not installed: $CORE"
	"$CORE" -t -c "$RUN/config.yaml"
}

set_mode() {
	case "$1" in rule|global|direct) ;; *) die "Unknown mode: $1" ;; esac
	# The CLI commit does not trigger a procd reload; the core is switched live through its API.
	uci -q set clash-caesar.main.mode="$1" && uci -q commit clash-caesar
}

service_ctl() {
	case "$1" in
		start|restart)
			uci -q set clash-caesar.main.enabled=1 && uci -q commit clash-caesar
			/etc/init.d/clash-caesar enable
			if [ -z "$(core_pid)" ]; then
				/etc/init.d/clash-caesar start
			elif [ "$1" = restart ]; then
				/etc/init.d/clash-caesar restart
			fi ;;  # start on a running core changes nothing: no outage
		stop)
			uci -q set clash-caesar.main.enabled=0 && uci -q commit clash-caesar
			/etc/init.d/clash-caesar stop ;;
		*) die "Unknown action: $1" ;;
	esac
}

show_log() {
	logread 2>/dev/null | grep -E 'clash-caesar|concord' | tail -n "${1:-300}"
}

# Long work runs in the background so the LuCI request (20 s timeout) returns at once.
job() {
	local name=$1
	shift
	case "$name" in *[!a-z0-9_]*|'') die "Bad job name" ;; esac
	mkdir -p "$RUN"
	if [ -f "$RUN/job.$name.pid" ] && kill -0 "$(cat "$RUN/job.$name.pid")" 2>/dev/null; then
		echo running
		return 0
	fi
	rm -f "$RUN/job.$name.rc"
	( "$SELF" "$@" > "$RUN/job.$name.log" 2>&1; echo $? > "$RUN/job.$name.rc" ) < /dev/null > /dev/null 2>&1 &
	echo $! > "$RUN/job.$name.pid"
	echo started
}

job_status() {
	local name=$1 rc
	case "$name" in *[!a-z0-9_]*|'') die "Bad job name" ;; esac
	json_init
	if [ -f "$RUN/job.$name.rc" ]; then
		rc=$(cat "$RUN/job.$name.rc")
		json_add_boolean running 0
		json_add_int rc "${rc:-1}"
	else
		json_add_boolean running "$(kill -0 "$(cat "$RUN/job.$name.pid" 2>/dev/null)" 2>/dev/null && echo 1 || echo 0)"
	fi
	json_add_string log "$(tail -n 20 "$RUN/job.$name.log" 2>/dev/null)"
	json_dump
}

valid_sid() { case "$1" in *[!A-Za-z0-9_]*|'') die "Bad section name" ;; esac; }

main() {
	local cmd=$1
	shift
	load
	case "$cmd" in
		generate) generate ;;
		check) check ;;
		status) status ;;
		update_profile) valid_sid "$1"; update_profile "$1" ;;
		import_profile) valid_sid "$1"; import_profile "$1" /tmp/clash-caesar-upload.yaml ;;
		save_profile) valid_sid "$1"; save_profile "$1" /tmp/clash-caesar-upload.yaml ;;
		fetch_template) fetch_template "$1" ;;
		save_template) [ "$1" = new ] || valid_sid "$1"; save_template "$1" "$2" "$3" ;;
		auto_update) auto_update ;;
		core_latest) core_latest ;;
		core_update) core_update "$1" ;;
		core_install) core_install /tmp/clash-caesar-core ;;
		set_mode) set_mode "$1" ;;
		service) service_ctl "$1" ;;
		log) show_log "$1" ;;
		job) job "$@" ;;
		job_status) job_status "$1" ;;
		route) [ -n "$(core_pid)" ] && [ "$TRANSPARENT" = 1 ] && route_up ;;
		# An interface came up: start a core that gave up (no network at boot, geodata failed).
		wake) [ "$ENABLED" = 1 ] && [ -x "$CORE" ] && [ -z "$(core_pid)" ] && /etc/init.d/clash-caesar start ;;
		post_start) post_start ;;
		launch) launch ;;
		geo_update) geo_update ;;
		probe) probe_bg 0 0 ;;
		probe_force) probe_bg 0 1 ;;
		_probe_worker) _probe_worker "$1" "$2" ;;
		traffic_clear) traffic_clear ;;
		install_tun) install_tun ;;
		_traffic_worker) _traffic_worker ;;
		*)
			echo "Usage: $0 {status|check|generate|update_profile <sid>|import_profile <sid>|save_profile <sid>|fetch_template <url>|save_template <sid|new> [name] [url]|core_latest|core_update [tag]|geo_update|probe|probe_force|traffic_clear|install_tun|set_mode <mode>|service <start|stop|restart>|log [n]}" >&2
			exit 1 ;;
	esac
}

# Run as a command (also through the "concord" link procd starts, so the log keeps that name).
case "${0##*/}" in caesar.sh|concord) main "$@" ;; esac
