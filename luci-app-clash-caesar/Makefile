include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for Clash Caesar
LUCI_DEPENDS:=+clash-caesar
LUCI_PKGARCH:=all

PKG_VERSION:=0.2.2
PKG_RELEASE:=1
# Translation package follows the app version instead of the git date.
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_MAINTAINER:=RomanovCaesar
PKG_LICENSE:=GPL-3.0-or-later

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
