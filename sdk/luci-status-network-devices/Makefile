include $(TOPDIR)/rules.mk

PKG_NAME:=luci-status-network-devices
PKG_VERSION:=1.0.4
PKG_RELEASE:=34
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
	SECTION:=luci
	CATEGORY:=LuCI
	TITLE:=LuCI device manager status page
	PKGARCH:=all
	DEPENDS:=+luci-base +rpcd +rpcd-mod-file +iwinfo +uclient-fetch +lua
endef

define Package/$(PKG_NAME)/description
	LuCI status page for device manager with routing, mesh and traffic helpers.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/i18n
	$(foreach po,$(wildcard $(CURDIR)/files/luci/i18n/*.po), \
		po2lmo $(po) $(PKG_BUILD_DIR)/i18n/$(patsubst %.po,%.lmo,$(notdir $(po)));)
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0

OPTIONAL_DEPS_LOG="/tmp/network_devices_optional_deps.log"

mkdir -p /usr/libexec/network-devices
mkdir -p /etc/config
if ! grep -q "config device_hint" /etc/config/network_devices 2>/dev/null; then
	for candidate in /etc/config/network_devices-opkg.preserve /etc/config/network_devices-opkg.backup /etc/config/network_devices.bak-*; do
		[ -f "$$candidate" ] || continue
		grep -q "config device_hint" "$$candidate" 2>/dev/null || continue
		cp "$$candidate" /etc/config/network_devices
		logger -t network-devices "restored network_devices config from $$candidate"
		break
	done
fi

[ -f /etc/config/network_devices ] || touch /etc/config/network_devices

cleanup_obsolete_via_labels() {
	local sid label label_key keep mesh_sid mesh_name removed

	removed=0
	for sid in $$(uci -q show network_devices | sed -n 's/^network_devices\.\([^.]*\)=device_hint$$/\1/p'); do
		label="$$(uci -q get "network_devices.$${sid}.via_label" 2>/dev/null || true)"
		[ -n "$$label" ] || continue

		label_key="$$(printf '%s' "$$label" | tr '[:upper:]' '[:lower:]')"
		case "$$label_key" in
			repeater|mesh|downstream)
				continue
			;;
		esac

		keep=0
		for mesh_sid in $$(uci -q show network_devices | sed -n 's/^network_devices\.\([^.]*\)=mesh_node$$/\1/p'); do
			mesh_name="$$(uci -q get "network_devices.$${mesh_sid}.name" 2>/dev/null || true)"
			[ -n "$$mesh_name" ] || continue
			[ "$$label" = "$$mesh_name" ] && {
				keep=1
				break
			}
		done

		[ "$$keep" = "1" ] && continue
		uci -q delete "network_devices.$${sid}.via_label" 2>/dev/null || true
		removed=$$((removed + 1))
	done

	if [ "$$removed" -gt 0 ]; then
		uci -q commit network_devices
		logger -t network-devices "removed obsolete saved via_label entries: $$removed"
	fi
}

install_traffic_history_cron() {
	local tmp

	mkdir -p /etc/crontabs
	[ -f /etc/crontabs/root ] || touch /etc/crontabs/root
	tmp="/tmp/network_devices_cron.$$$$"
	grep -v '/usr/libexec/network-devices/traffic_history.sh sample' /etc/crontabs/root > "$$tmp" 2>/dev/null || true
	cat "$$tmp" > /etc/crontabs/root 2>/dev/null || true
	rm -f "$$tmp"
	echo '*/10 * * * * /usr/libexec/network-devices/traffic_history.sh sample >/dev/null 2>&1 # luci-status-network-devices traffic history' >> /etc/crontabs/root
}

cleanup_obsolete_via_labels

chmod 755 /usr/libexec/network-devices/mesh_nodes.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/rename_host.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/route_device.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/priority_device.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/traffic_history.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/access_control.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/debug_log.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/asic_discovery.sh 2>/dev/null || true
chmod 755 /etc/init.d/network_devices_priority_sync 2>/dev/null || true

install_traffic_history_cron

mkdir -p /tmp/lib/network-devices-history/buckets
rm -f /tmp/luci-indexcache
rm -rf /tmp/luci-modulecache 2>/dev/null || true
rm -f /tmp/network_devices_mesh/probe_cache.json /tmp/network_devices_mesh/probe_cache.json.* 2>/dev/null || true

if [ ! -x /usr/sbin/qosify ]; then
	{
		echo "network-devices: optional runtime package qosify is not installed"
		echo "network-devices: traffic priority controls stay disabled until qosify is installed from a working feed"
		date
	} > "$$OPTIONAL_DEPS_LOG"
	logger -t network-devices "optional qosify package is missing; traffic priority disabled"
fi

/etc/init.d/cron restart >/dev/null 2>&1 || true
/etc/init.d/network_devices_priority_sync enable >/dev/null 2>&1 || true
/etc/init.d/network_devices_priority_sync reload >/dev/null 2>&1 || true
logger -t network-devices "SDK postinst completed without forced rpcd/uhttpd restart"

exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0

if [ -x /usr/libexec/network-devices/priority_device.sh ]; then
	/usr/libexec/network-devices/priority_device.sh cleanup >/dev/null 2>&1 || true
fi

if [ -x /etc/init.d/network_devices_priority_sync ]; then
	/etc/init.d/network_devices_priority_sync disable >/dev/null 2>&1 || true
	/etc/init.d/network_devices_priority_sync stop >/dev/null 2>&1 || true
fi

exit 0
endef

define Package/$(PKG_NAME)/postrm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0

if [ -f /etc/crontabs/root ]; then
	tmp="/tmp/network_devices_cron_rm.$$$$"
	grep -v '/usr/libexec/network-devices/traffic_history.sh sample' /etc/crontabs/root > "$$tmp" 2>/dev/null || true
	cat "$$tmp" > /etc/crontabs/root 2>/dev/null || true
	rm -f "$$tmp"
fi

rm -f /etc/qosify/99-network-devices-priority.conf 2>/dev/null || true
uci -q delete qosify.network_devices_high 2>/dev/null || true
uci -q delete qosify.network_devices_very_high 2>/dev/null || true
for section in $$(uci -q show qosify 2>/dev/null | sed -n 's/^qosify\.\(network_devices_qos[^.=]*\)=interface$$/\1/p'); do
	uci -q delete "qosify.$${section}" 2>/dev/null || true
done
uci -q commit qosify 2>/dev/null || true
nft delete table inet network_devices_priority >/dev/null 2>&1 || true

rm -rf /usr/libexec/network-devices 2>/dev/null || true
rm -f /etc/init.d/network_devices_priority_sync /etc/rc.d/*network_devices_priority_sync 2>/dev/null || true
rm -f /www/luci-static/resources/view/status/network_devices.js 2>/dev/null || true
rm -f /www/luci-static/resources/icons/tailscale.svg 2>/dev/null || true
rm -f /usr/share/luci/menu.d/luci-status-network-devices.json 2>/dev/null || true
rm -f /usr/share/rpcd/acl.d/luci-status-network-devices.json /usr/share/rpcd/acl.d/luci-status-network-devices.acl.json 2>/dev/null || true
rm -f /usr/lib/lua/luci/i18n/network-devices.ru.lmo 2>/dev/null || true
rm -f /etc/config/network_devices /etc/config/network_devices-opkg.preserve /etc/config/network_devices-opkg.backup /etc/config/network_devices.bak-* 2>/dev/null || true

rm -f /tmp/network_devices_optional_deps.log 2>/dev/null || true
rm -rf /tmp/network_devices_mesh /tmp/lib/network-devices-history /tmp/network-devices-debug 2>/dev/null || true
rm -rf /mnt/ROUTER-LOGS/network-devices-history /mnt/ROUTER-LOGS/network-devices-debug 2>/dev/null || true
rm -rf /mnt/OPKG/network-devices-history /mnt/OPKG/network-devices-debug 2>/dev/null || true
rm -f /tmp/luci-indexcache 2>/dev/null || true
rm -rf /tmp/luci-modulecache 2>/dev/null || true

/etc/init.d/cron restart >/dev/null 2>&1 || true
/etc/init.d/qosify reload >/dev/null 2>&1 || /etc/init.d/qosify restart >/dev/null 2>&1 || true
/etc/init.d/firewall reload >/dev/null 2>&1 || true
logger -t network-devices "SDK postrm cleanup completed"

exit 0
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(INSTALL_DIR) $(1)/www/luci-static/resources/icons
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/status
	$(INSTALL_DIR) $(1)/usr/libexec/network-devices
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d

	[ -d $(PKG_BUILD_DIR)/i18n ] && \
		$(CP) $(PKG_BUILD_DIR)/i18n/*.lmo $(1)/usr/lib/lua/luci/i18n/ || true
	$(INSTALL_DATA) ./htdocs/luci-static/resources/icons/*.svg $(1)/www/luci-static/resources/icons/
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/status/*.js $(1)/www/luci-static/resources/view/status/
	$(INSTALL_BIN) ./root/usr/libexec/network-devices/* $(1)/usr/libexec/network-devices/
	$(INSTALL_BIN) ./root/etc/init.d/* $(1)/etc/init.d/
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/*.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/*.json $(1)/usr/share/rpcd/acl.d/
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
