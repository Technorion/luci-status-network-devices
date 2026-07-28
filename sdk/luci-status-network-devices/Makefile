include $(TOPDIR)/rules.mk
include $(CURDIR)/release.mk

PKG_NAME:=luci-status-network-devices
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
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/preinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0

mkdir -p /etc/config
CONFIG_FILE="/etc/config/network_devices"
VAULT_FILE="/etc/config/network_devices_credentials"
UPGRADE_STATE_DIR="/tmp/network-devices-opkg-upgrade"

preserve_file() {
	local source="$$1"
	local target="$$2"
	local tmp

	[ -s "$$source" ] || return 0
	mkdir -p "$$UPGRADE_STATE_DIR" || return 1
	chmod 700 "$$UPGRADE_STATE_DIR" || return 1
	tmp="$${target}.tmp.$$$$"
	cp "$$source" "$$tmp" || return 1
	chown root:root "$$tmp" 2>/dev/null || true
	chmod 600 "$$tmp" || return 1
	mv -f "$$tmp" "$$target" || return 1
}

umask 077
preserve_file "$$CONFIG_FILE" "$$UPGRADE_STATE_DIR/network_devices" || exit 1
preserve_file "$$VAULT_FILE" "$$UPGRADE_STATE_DIR/network_devices_credentials" || exit 1

if [ ! -f "$$CONFIG_FILE" ]; then
	printf '# network devices settings
' > "$$CONFIG_FILE"
fi
chown root:root "$$CONFIG_FILE" "$$VAULT_FILE" 2>/dev/null || true
chmod 600 "$$CONFIG_FILE" 2>/dev/null || exit 1
[ ! -f "$$VAULT_FILE" ] || chmod 600 "$$VAULT_FILE" 2>/dev/null || exit 1

exit 0
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0

OPTIONAL_DEPS_LOG="/tmp/network_devices_optional_deps.log"
CONFIG_FILE="/etc/config/network_devices"
VAULT_FILE="/etc/config/network_devices_credentials"
CONFIG_PRESERVE="/etc/config/network_devices-opkg.preserve"
UPGRADE_STATE_DIR="/tmp/network-devices-opkg-upgrade"

mkdir -p /usr/libexec/network-devices
mkdir -p /etc/config

restore_config() {
	local target="$$1"
	shift
	local candidate tmp

	grep -Eq '^[[:space:]]*config[[:space:]]+' "$$target" 2>/dev/null && return 0
	for candidate in "$$@"; do
		[ -f "$$candidate" ] || continue
		grep -Eq '^[[:space:]]*config[[:space:]]+' "$$candidate" 2>/dev/null || continue
		tmp="$${target}.restore.$$$$"
		cp "$$candidate" "$$tmp" || return 1
		chown root:root "$$tmp" 2>/dev/null || true
		chmod 600 "$$tmp" || return 1
		mv -f "$$tmp" "$$target" || return 1
		logger -t network-devices "restored $$(basename "$$target") from upgrade backup"
		return 0
	done
	return 0
}

restore_vault() {
	local target="$$1"
	local candidate="$$2"
	local tmp

	[ -s "$$target" ] && return 0
	[ -s "$$candidate" ] || return 0
	tmp="$${target}.restore.$$$$"
	cp "$$candidate" "$$tmp" || return 1
	chown root:root "$$tmp" 2>/dev/null || true
	chmod 600 "$$tmp" || return 1
	mv -f "$$tmp" "$$target" || return 1
	logger -t network-devices "restored repeater credential vault from upgrade backup"
}

umask 077
restore_config "$$CONFIG_FILE" 	"$$UPGRADE_STATE_DIR/network_devices" 	"$$CONFIG_PRESERVE" 	/etc/config/network_devices-opkg.backup 	/etc/config/network_devices.bak-* || {
	logger -t network-devices "failed to restore network_devices configuration"
	exit 1
}
restore_vault "$$VAULT_FILE" "$$UPGRADE_STATE_DIR/network_devices_credentials" || {
	logger -t network-devices "failed to restore repeater credential vault"
	exit 1
}

[ -f "$$CONFIG_FILE" ] || touch "$$CONFIG_FILE"
chown root:root "$$CONFIG_FILE" 2>/dev/null || true
chmod 600 "$$CONFIG_FILE" || exit 1
[ ! -f "$$VAULT_FILE" ] || {
	chown root:root "$$VAULT_FILE" 2>/dev/null || true
	chmod 600 "$$VAULT_FILE" || exit 1
}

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

	echo '* * * * * /usr/libexec/network-devices/traffic_history.sh sample >/dev/null 2>&1 # luci-status-network-devices traffic history' >> /etc/crontabs/root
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
chmod 755 /usr/libexec/network-devices/status.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/context.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/credentials.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/release.sh 2>/dev/null || true
chmod 755 /etc/init.d/network_devices_priority_sync 2>/dev/null || true
/usr/libexec/network-devices/credentials.sh migrate >/dev/null 2>&1 || {
	logger -t network-devices "repeater credential migration failed"
	exit 1
}
chown root:root "$$CONFIG_FILE" 2>/dev/null || true
chmod 600 "$$CONFIG_FILE" || {
	logger -t network-devices "failed to secure network_devices configuration"
	exit 1
}
[ ! -f "$$VAULT_FILE" ] || {
	chown root:root "$$VAULT_FILE" 2>/dev/null || true
	chmod 600 "$$VAULT_FILE" || {
		logger -t network-devices "failed to secure repeater credential vault"
		exit 1
	}
}
rm -rf "$$UPGRADE_STATE_DIR" 2>/dev/null || true
rm -f "$$CONFIG_PRESERVE" /etc/config/network_devices-opkg.backup 2>/dev/null || true

install_traffic_history_cron
mkdir -p /tmp/lib/network-devices-history/buckets
/usr/libexec/network-devices/traffic_history.sh sample >/dev/null 2>&1 || 	logger -t network-devices "initial traffic history sample deferred to cron"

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
logger -t network-devices "postinst completed without forced rpcd/uhttpd restart"

exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0

case "$${1:-}" in
	upgrade|failed-upgrade|abort-upgrade)
		exit 0
	;;
esac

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

case "$${1:-}" in
	upgrade|failed-upgrade|abort-upgrade)
		exit 0
	;;
esac

remove_traffic_history_cron() {
	local tmp

	[ -f /etc/crontabs/root ] || return 0
	tmp="/tmp/network_devices_cron_rm.$$$$"
	grep -v '/usr/libexec/network-devices/traffic_history.sh sample' /etc/crontabs/root > "$$tmp" 2>/dev/null || true
	cat "$$tmp" > /etc/crontabs/root 2>/dev/null || true
	rm -f "$$tmp"
}

set_or_delete_option() {
	local pkg="$$1"
	local section="$$2"
	local option="$$3"
	local value="$$4"

	if [ "$$value" = "__unset__" ] || [ -z "$$value" ]; then
		uci -q delete "$${pkg}.$${section}.$${option}" 2>/dev/null || true
	else
		uci -q set "$${pkg}.$${section}.$${option}=$${value}" 2>/dev/null || true
	fi
}

restore_priority_state_fallback() {
	local state_section qsection created section

	if [ "$$(uci -q get network_devices.state.firewall_saved 2>/dev/null || true)" = "1" ]; then
		set_or_delete_option firewall "@defaults[0]" flow_offloading "$$(uci -q get network_devices.state.firewall_flow_offloading 2>/dev/null || true)"
		set_or_delete_option firewall "@defaults[0]" flow_offloading_hw "$$(uci -q get network_devices.state.firewall_flow_offloading_hw 2>/dev/null || true)"
		uci -q commit firewall 2>/dev/null || true
	fi

	for state_section in $$(uci -q show network_devices 2>/dev/null | sed -n 's/^network_devices\.\([^.=]*\)=state_iface$$/\1/p'); do
		qsection="$$(uci -q get "network_devices.$${state_section}.qosify_section" 2>/dev/null || true)"
		created="$$(uci -q get "network_devices.$${state_section}.qosify_section_created" 2>/dev/null || true)"
		[ -n "$$qsection" ] || continue

		if [ "$$created" = "1" ]; then
			uci -q delete "qosify.$${qsection}" 2>/dev/null || true
		else
			set_or_delete_option qosify "$$qsection" disabled "$$(uci -q get "network_devices.$${state_section}.qosify_disabled" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" bandwidth_up "$$(uci -q get "network_devices.$${state_section}.qosify_bandwidth_up" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" bandwidth_down "$$(uci -q get "network_devices.$${state_section}.qosify_bandwidth_down" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" ingress "$$(uci -q get "network_devices.$${state_section}.qosify_ingress" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" egress "$$(uci -q get "network_devices.$${state_section}.qosify_egress" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" mode "$$(uci -q get "network_devices.$${state_section}.qosify_mode" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" nat "$$(uci -q get "network_devices.$${state_section}.qosify_nat" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" host_isolate "$$(uci -q get "network_devices.$${state_section}.qosify_host_isolate" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" autorate_ingress "$$(uci -q get "network_devices.$${state_section}.qosify_autorate_ingress" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" overhead_type "$$(uci -q get "network_devices.$${state_section}.qosify_overhead_type" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" ingress_options "$$(uci -q get "network_devices.$${state_section}.qosify_ingress_options" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" egress_options "$$(uci -q get "network_devices.$${state_section}.qosify_egress_options" 2>/dev/null || true)"
			set_or_delete_option qosify "$$qsection" options "$$(uci -q get "network_devices.$${state_section}.qosify_options" 2>/dev/null || true)"
		fi
	done

	rm -f /etc/qosify/99-network-devices-priority.conf 2>/dev/null || true
	uci -q delete qosify.network_devices_high 2>/dev/null || true
	uci -q delete qosify.network_devices_very_high 2>/dev/null || true
	for section in $$(uci -q show qosify 2>/dev/null | sed -n 's/^qosify\.\(network_devices_qos[^.=]*\)=interface$$/\1/p'); do
		uci -q delete "qosify.$${section}" 2>/dev/null || true
	done
	uci -q commit qosify 2>/dev/null || true
}

cleanup_zeroblock_priority_runtime() {
	local summary changed

	nft delete table inet network_devices_priority >/dev/null 2>&1 || true
	if [ -f /usr/libexec/network-devices/priority_zeroblock.lua ] && [ -f /tmp/zeroblock/sing-box.d/30-outbounds.json ] && [ -f /tmp/zeroblock/sing-box.d/40-route.json ]; then
		summary="$$(
			NDP_HIGH_IPS="" \
			NDP_VERY_HIGH_IPS="" \
			lua /usr/libexec/network-devices/priority_zeroblock.lua 2>/dev/null || true
		)"
		changed="$$(printf '%s' "$$summary" | jsonfilter -e '@.changed' 2>/dev/null || printf 'false')"
		if [ "$$changed" = "true" ]; then
			pid="$$(pidof sing-box 2>/dev/null || true)"
			[ -n "$$pid" ] && kill -HUP $$pid >/dev/null 2>&1 || true
		fi
	fi
}

cleanup_debug_log_storage() {
	local selected

	selected="$$(cat /tmp/network-devices-debug.path 2>/dev/null || true)"
	case "$$selected" in
		/mnt/*/router-logs/network-devices-debug|/media/*/router-logs/network-devices-debug|/mnt/ROUTER-LOGS/network-devices-debug|/tmp/network-devices-debug)
			rm -rf "$$selected" 2>/dev/null || true
		;;
	esac
	rm -f /tmp/network-devices-debug.path /tmp/network-devices-debug-migrate.lock 2>/dev/null || true
}

stop_runtime_workers() {
	local cmdline pid command

	for cmdline in /proc/[0-9]*/cmdline; do
		pid="$${cmdline#/proc/}"
		pid="$${pid%/cmdline}"
		[ "$$pid" != "$$$$" ] || continue
		command="$$(cat "$$cmdline" 2>/dev/null | tr '\000' ' ' || true)"
		case "$$command" in
			*"/usr/libexec/network-devices/"*)
				kill -TERM "$$pid" 2>/dev/null || true
			;;
		esac
	done

	sleep 1

	for cmdline in /proc/[0-9]*/cmdline; do
		pid="$${cmdline#/proc/}"
		pid="$${pid%/cmdline}"
		[ "$$pid" != "$$$$" ] || continue
		command="$$(cat "$$cmdline" 2>/dev/null | tr '\000' ' ' || true)"
		case "$$command" in
			*"/usr/libexec/network-devices/"*)
				kill -KILL "$$pid" 2>/dev/null || true
			;;
		esac
	done
}

cleanup_runtime_state() {
	rm -rf 		/tmp/network_devices_asic 		/tmp/network_devices_discovery 		/tmp/network_devices_mesh 		/tmp/lib/network-devices-history 		/tmp/lock/network-devices-traffic-history 		/tmp/network-devices-debug 		/tmp/network-devices-asic.* 		2>/dev/null || true
	rm -f 		/tmp/network_devices_optional_deps.log 		/tmp/network_devices_cron.* 		/tmp/network_devices_cron_rm.* 		/tmp/network-devices-debug.path 		/tmp/network-devices-debug-migrate.lock 		2>/dev/null || true
}

stop_runtime_workers
remove_traffic_history_cron
restore_priority_state_fallback
cleanup_zeroblock_priority_runtime
cleanup_debug_log_storage

rm -rf /usr/libexec/network-devices 2>/dev/null || true
rm -f /etc/init.d/network_devices_priority_sync /etc/rc.d/*network_devices_priority_sync 2>/dev/null || true
rm -f /www/luci-static/resources/view/status/network_devices.js 2>/dev/null || true
rm -f /www/luci-static/resources/icons/tailscale.svg 2>/dev/null || true
rm -f /usr/share/luci/menu.d/luci-status-network-devices.json 2>/dev/null || true
rm -f /usr/share/rpcd/acl.d/luci-status-network-devices.json /usr/share/rpcd/acl.d/luci-status-network-devices.acl.json 2>/dev/null || true
rm -rf /usr/share/network-devices 2>/dev/null || true
rm -f /usr/lib/lua/luci/i18n/network-devices.ru.lmo 2>/dev/null || true
rm -f /etc/config/network_devices /etc/config/network_devices_credentials /etc/config/network_devices-opkg.preserve /etc/config/network_devices-opkg.backup /etc/config/network_devices.bak-* 2>/dev/null || true
rm -rf /tmp/network-devices-opkg-upgrade 2>/dev/null || true

cleanup_runtime_state
rm -rf /mnt/ROUTER-LOGS/network-devices-history /mnt/ROUTER-LOGS/network-devices-debug 2>/dev/null || true
rm -rf /mnt/OPKG/network-devices-history /mnt/OPKG/network-devices-debug 2>/dev/null || true
rm -rf /mnt/OPKG/router-logs/network-devices-debug 2>/dev/null || true

rm -f /tmp/luci-indexcache 2>/dev/null || true
rm -rf /tmp/luci-modulecache 2>/dev/null || true

/etc/init.d/cron restart >/dev/null 2>&1 || true
/etc/init.d/qosify reload >/dev/null 2>&1 || /etc/init.d/qosify restart >/dev/null 2>&1 || true
/etc/init.d/firewall reload >/dev/null 2>&1 || true
logger -t network-devices "postrm cleanup completed"

exit 0
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(INSTALL_DIR) $(1)/www/luci-static/resources/icons
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/status
	$(INSTALL_DIR) $(1)/usr/libexec/network-devices
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DIR) $(1)/usr/share/network-devices

	$(INSTALL_DATA) ./root/usr/lib/lua/luci/i18n/*.lmo $(1)/usr/lib/lua/luci/i18n/
	$(INSTALL_DATA) ./htdocs/luci-static/resources/icons/*.svg $(1)/www/luci-static/resources/icons/
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/status/*.js $(1)/www/luci-static/resources/view/status/
	$(INSTALL_BIN) ./root/usr/libexec/network-devices/* $(1)/usr/libexec/network-devices/
	$(INSTALL_BIN) ./root/etc/init.d/* $(1)/etc/init.d/
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/*.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/*.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DATA) ./root/usr/share/network-devices/* $(1)/usr/share/network-devices/
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
