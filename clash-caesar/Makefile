include $(TOPDIR)/rules.mk

PKG_NAME:=clash-caesar
PKG_VERSION:=0.2.1
PKG_RELEASE:=2

PKG_MAINTAINER:=RomanovCaesar
PKG_LICENSE:=GPL-3.0-or-later

include $(INCLUDE_DIR)/package.mk

define Package/clash-caesar
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Clash Caesar - controller for the Concord proxy core
  URL:=https://github.com/RomanovCaesar
  PKGARCH:=all
  DEPENDS:=+firewall4 +kmod-nft-tproxy +ip-tiny +ca-bundle +uclient-fetch +jsonfilter +ucode +ucode-mod-fs +ucode-mod-uclient +ucode-mod-uloop
endef

define Package/clash-caesar/description
  Runs the Concord core (a Rust rewrite of mihomo) on the router with nftables
  TPROXY, dnsmasq hand-off, subscriptions and Clash Caesar templates.
  The core binary is downloaded separately from the LuCI page.
endef

define Package/clash-caesar/conffiles
/etc/config/clash-caesar
endef

define Build/Compile
endef

define Package/clash-caesar/install
	$(INSTALL_DIR) $(1)/etc/config $(1)/etc/init.d $(1)/etc/uci-defaults $(1)/etc/hotplug.d/iface
	$(INSTALL_CONF) ./files/clash-caesar.config $(1)/etc/config/clash-caesar
	$(INSTALL_BIN) ./files/clash-caesar.init $(1)/etc/init.d/clash-caesar
	$(INSTALL_BIN) ./files/clash-caesar.uci-defaults $(1)/etc/uci-defaults/99-clash-caesar
	$(INSTALL_DATA) ./files/clash-caesar.hotplug $(1)/etc/hotplug.d/iface/80-clash-caesar
	$(INSTALL_DIR) $(1)/usr/share/nftables.d/chain-pre/forward
	$(INSTALL_DATA) ./files/clash-caesar.fw4.nft $(1)/usr/share/nftables.d/chain-pre/forward/30-clash-caesar.nft
	$(INSTALL_DIR) $(1)/usr/share/clash-caesar/templates
	$(INSTALL_BIN) ./files/caesar.sh $(1)/usr/share/clash-caesar/caesar.sh
	$(INSTALL_DATA) ./files/yaml.awk $(1)/usr/share/clash-caesar/yaml.awk
	$(INSTALL_DATA) ./files/probe.uc $(1)/usr/share/clash-caesar/probe.uc
	$(INSTALL_DATA) ./files/traffic.uc $(1)/usr/share/clash-caesar/traffic.uc
	$(INSTALL_DATA) ./files/templates/*.yaml $(1)/usr/share/clash-caesar/templates/
	echo "$(PKG_VERSION)" > $(1)/usr/share/clash-caesar/version
endef

define Package/clash-caesar/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/clash-caesar stop >/dev/null 2>&1
/etc/init.d/clash-caesar disable >/dev/null 2>&1
exit 0
endef

$(eval $(call BuildPackage,clash-caesar))
