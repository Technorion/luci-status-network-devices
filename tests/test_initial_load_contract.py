from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
SDK = ROOT / "sdk" / "luci-status-network-devices"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    status_path = SRC / "network_devices_status.sh"
    asic_path = SRC / "network_devices_asic_discovery.sh"
    frontend_path = SRC / "network_devices.js"
    status = status_path.read_text(encoding="utf-8")
    asic = asic_path.read_text(encoding="utf-8")
    frontend = frontend_path.read_text(encoding="utf-8")

    require(
        'LUCI_CANDIDATES_CACHE="$DISCOVERY_CACHE_DIR/luci_candidates.tsv"' in status,
        "LuCI candidate discovery must use an atomic cache",
    )
    require(
        'LUCI_CANDIDATES_TIMESTAMP="$DISCOVERY_CACHE_DIR/luci_candidates.generated_at"'
        in status
        and 'CACHE_TIMESTAMP="$CACHE_DIR/discovery.generated_at"' in asic,
        "cache freshness must use portable timestamp marker files",
    )
    require(
        "stat -c" not in status and "stat -c" not in asic,
        "cache freshness must not depend on stat, which is absent on some OpenWrt images",
    )
    require(
        "cached_luci_candidates" in status
        and 'start-stop-daemon -S -b -x "$0" -- luci-candidates-refresh "$owner"'
        in status,
        "LuCI candidate discovery must refresh in the background",
    )
    require(
        'LUCI_CANDIDATES_PARALLELISM="${NETWORK_DEVICES_LUCI_CANDIDATES_PARALLELISM:-8}"'
        in status
        and '"$parallelism" -le 16' in status,
        "LuCI candidate discovery must have bounded parallelism",
    )
    require(
        'LUCI_CANDIDATES_TTL="${NETWORK_DEVICES_LUCI_CANDIDATES_TTL:-300}"'
        in status,
        "LuCI candidate cache must have a bounded TTL",
    )
    require(
        '"$ASIC_HELPER" cache' in status,
        "the browser-facing ASIC action must return cached data",
    )
    require(
        'CACHE_FILE="$CACHE_DIR/discovery.json"' in asic
        and 'start-stop-daemon -S -b -x "$0" -- cache-refresh "$owner"' in asic,
        "ASIC discovery must use an atomic background cache",
    )
    require(
        'CACHE_TTL="${NETWORK_DEVICES_ASIC_CACHE_TTL:-300}"' in asic,
        "ASIC cache must have a bounded TTL",
    )
    require(
        "L.resolveDefault(callStatus('luci-candidates')" in frontend,
        "light refresh must pick up the latest LuCI candidate cache",
    )
    require(
        "L.resolveDefault(callAsicDiscoveryScan()" in frontend,
        "light refresh must pick up the latest ASIC cache",
    )
    light_refresh_start = frontend.index("refreshDataLite: function() {")
    light_refresh_end = frontend.index(
        "\n\t},\n\n\tapplyLocalRenameState:", light_refresh_start
    )
    light_refresh = frontend[light_refresh_start:light_refresh_end]
    require(
        "var self = this;" in light_refresh,
        "refreshDataLite must bind self before asynchronous refresh callbacks use it",
    )

    pairs = {
        status_path: SDK / "root/usr/libexec/network-devices/status.sh",
        asic_path: SDK / "root/usr/libexec/network-devices/asic_discovery.sh",
        frontend_path:
            SDK
            / "htdocs/luci-static/resources/view/status/network_devices.js",
    }
    for source, exported in pairs.items():
        require(exported.exists(), f"SDK file is missing: {exported}")
        require(
            source.read_bytes() == exported.read_bytes(),
            f"SDK file differs from canonical source: {exported}",
        )

    print("initial load contract: OK")


if __name__ == "__main__":
    main()
